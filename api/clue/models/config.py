# ruff: noqa: D101
import os
import re
from email.utils import parseaddr
from enum import Enum
from pathlib import Path
from typing import Annotated, Any, Self
from urllib.parse import urlsplit
from uuid import uuid4

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    HttpUrl,
    IPvAnyNetwork,
    SecretStr,
    TypeAdapter,
    ValidationInfo,
    field_validator,
    model_validator,
)
from pydantic_core import PydanticCustomError, Url
from pydantic_settings import (
    BaseSettings,
    PydanticBaseSettingsSource,
    SettingsConfigDict,
    YamlConfigSettingsSource,
)

from clue.common import forge
from clue.common.exceptions import ClueValueError
from clue.common.logging import get_module_logger
from clue.common.str_utils import default_string_value
from clue.models.auth_user import APIKeyConf, UserRole

AUTO_PROPERTY_TYPE = ["access", "classification", "type", "role", "remove_role", "group"]
DEFAULT_EMAIL_FIELDS = ["email", "emails", "extension_selectedEmailAddress", "otherMails", "preferred_username", "upn"]
DEFAULT_USER_FIELDS = ["uname", "preferred_username", "upn"]
DEFAULT_USER_NAME_FIELDS = ["name", "displayName"]
APP_NAME = default_string_value(env_name="APP_NAME", default="clue").replace("-dev", "")  # type: ignore[union-attr]
CLASSIFICATION = forge.get_classification()
HEX64 = re.compile(r"^[0-9a-fA-F]{64}$")

logger = get_module_logger("clue.models.config")


class PasswordRequirement(BaseModel):
    lower: bool = Field(description="Password must contain lowercase letters", default=False)
    number: bool = Field(description="Password must contain numbers", default=False)
    special: bool = Field(description="Password must contain special characters", default=False)
    upper: bool = Field(description="Password must contain uppercase letters", default=False)
    min_length: int = Field(description="Minimum password length", default=12)


class OAuthProvider(BaseModel):
    auto_create: bool = Field(default=True, description="Auto-create users if they are missing")
    auto_sync: bool = Field(default=False, description="Should we automatically sync with OAuth provider?")
    uid_randomize: bool = Field(
        default=False,
        description="Should we generate a random username for the authenticated user?",
    )
    uid_randomize_digits: int = Field(
        default=0,
        description="How many digits should we add at the end of the username?",
    )
    uid_randomize_delimiter: str = Field(
        default="-",
        description="What is the delimiter used by the random name generator?",
    )
    uid_regex: str | None = Field(
        description="Regex used to parse an email address and capture parts to create a user ID out of it", default=None
    )
    uid_format: str | None = Field(
        description="Format of the user ID based on the captured parts from the regex", default=None
    )
    client_id: str | None = Field(description="ID of your application to authenticate to the OAuth provider")
    client_secret: str | None = Field(
        description="Password to your application to authenticate to the OAuth provider", default=None
    )
    required_groups: list[str] = Field(
        default=[], description="The groups the JWT must contain in order to allow access"
    )
    role_map: dict[UserRole, str] = Field(default={}, description="A mapping of Clue roles to OAuth groups")
    classification_map: dict[str, str] = Field(
        default={}, description="A mapping of OAuth groups to classification levels"
    )
    access_token_url: str = Field(description="URL to get access token")
    authorize_url: str | None = Field(description="URL used to authorize access to a resource")
    api_base_url: str | None = Field(description="Base URL for downloading the user's and groups info")
    audience: str | None = Field(
        description="The audience to validate against. Only must be set if audience is different than the client id."
    )
    scope: str = Field(description="The scope to validate against")
    iss: str | None = Field(
        description=(
            "Trusted issuer that ID tokens must exactly match. Required for OIDC login (scope containing openid); "
            "ID tokens are rejected when it is not set."
        ),
        default=None,
    )
    jwks_uri: str = Field(description="URL used to verify if a returned JWKS token is valid")

    @field_validator("role_map", mode="before")
    @classmethod
    def normalize_role_map(cls, role_map: Any) -> Any:  # noqa: ANN102
        """Accept legacy OAuth-group-to-role mappings and normalize their direction."""
        if not isinstance(role_map, dict) or not role_map:
            return role_map

        try:
            for role in role_map:
                UserRole(role)
        except ValueError:
            # Older configurations map OAuth group names to Clue roles. Only
            # roles supported by this version are retained; unsupported legacy
            # roles were previously ignored by role resolution.
            normalized: dict[UserRole, str] = {}
            for group, role in role_map.items():
                try:
                    normalized[UserRole(role)] = group
                except ValueError:
                    continue
            return normalized

        # If both sides look like role names, the old and new orientations are
        # indistinguishable (for example, {"admin": "user"}). Reject rather
        # than silently assigning a different role to an OAuth group.
        if all(value in {role.value for role in UserRole} for value in role_map.values()):
            raise ValueError("OAuth role_map is ambiguous when both keys and values are Clue roles")

        return role_map


class OAuth(BaseModel):
    enabled: bool = Field(description="Enable use of OAuth?", default=False)
    gravatar_enabled: bool = Field(description="Enable gravatar?", default=False)
    jwks_refresh_cooldown_seconds: int = Field(
        default=60,
        ge=1,
        description="Minimum interval between outbound JWKS refresh attempts and bearer-key revalidation interval",
    )
    jwks_refresh_after_seconds: int = Field(
        default=3600,
        ge=1,
        description="Age after which cached ID-token signing keys are refetched, so withdrawn keys stop being trusted",
    )
    jwks_max_age_seconds: int = Field(
        default=43200,
        ge=1,
        description=(
            "Maximum time ID-token and bearer signing keys are trusted after their last successful fetch, even if the "
            "provider is unreachable. Must be at least jwks_refresh_after_seconds"
        ),
    )
    provider_timeout_seconds: float = Field(
        default=10,
        gt=0,
        description="Timeout for every request to the OAuth provider (token and JWKS endpoints)",
    )
    id_token_leeway_seconds: int = Field(
        default=120,
        ge=0,
        description="Clock skew tolerated when validating ID token time-based claims (exp, iat)",
    )
    providers: dict[str, OAuthProvider] = Field(default={}, description="OAuth provider configuration")
    other_audiences: list[str] | None = Field(
        default=None, description="What other audiences in JWT tokens should Clue accept?"
    )

    @model_validator(mode="before")
    @classmethod
    def prepare_model(
        cls,  # noqa: ANN102
        oauth_data: dict[str, dict[str, dict | OAuthProvider]],  # noqa: ANN102
    ) -> dict[str, dict[str, dict | OAuthProvider]]:
        """Validates the oauth data, and adds the client ID and secret from the environment if not already there.

        Resolving them here means login, bearer-token audience checks and service accounts share the same values.

        Args:
            oauth_data (dict[str, dict[str, dict | OAuthProvider]]): The data to validate.

        Returns:
            dict[str, dict[str, dict | OAuthProvider]]: The validated data with the client IDs and secrets.
        """
        if "providers" in oauth_data and isinstance(oauth_data["providers"], dict):
            for name, provider in oauth_data["providers"].items():
                for field in ("client_id", "client_secret"):
                    env_name = f"{name.upper()}_{field.upper()}"
                    if isinstance(provider, OAuthProvider):
                        setattr(provider, field, default_string_value(getattr(provider, field), env_name=env_name))
                    elif isinstance(provider, dict):
                        provider[field] = default_string_value(provider.get(field, None), env_name=env_name)

        return oauth_data

    @model_validator(mode="after")
    def validate_jwks_ages(self) -> "OAuth":
        """Cached keys must be refreshable before they expire, or authentication fails while the provider is healthy."""
        if self.jwks_refresh_after_seconds > self.jwks_max_age_seconds:
            raise ValueError("jwks_refresh_after_seconds must not exceed jwks_max_age_seconds")
        if self.jwks_refresh_cooldown_seconds > self.jwks_max_age_seconds:
            raise ValueError("jwks_refresh_cooldown_seconds must not exceed jwks_max_age_seconds")
        return self


class ServiceAccountCreds(BaseModel):
    username: str = Field(description="Username of the service account")
    password: str = Field(description="Password of the service account")
    provider: str = Field(description="What OAuth provider does this service account connect to?")

    @model_validator(mode="before")
    @classmethod
    def prepare_model(cls, data: dict[str, str]) -> dict[str, str]:  # noqa: ANN102
        """Adds the service account password to the data if missing.

        Args:
            data (dict[str, str]): The data to validate.

        Returns:
            dict[str, str]: The data including the password.
        """
        if "password" not in data and "provider" in data:
            if env_pass := os.getenv(f"SA_{data['provider'].upper()}_PASSWORD"):
                data["password"] = env_pass

        return data


class ServiceAccount(BaseModel):
    enabled: bool = Field(description="Enable use of a service account?", default=False)
    accounts: list[ServiceAccountCreds] = Field(
        description="A list of service accounts on a per-provider basis", default=[]
    )

    @model_validator(mode="after")
    def validate_model(self: Self) -> Self:
        """Validates the model.

        Raises:
            ClueValueError: Raised whenever there is more than one service account per provider.

        Returns:
            Self: The validated model.
        """
        providers = {account.provider for account in self.accounts}

        if len(providers) != len(self.accounts):
            raise ClueValueError("You may only have one service account per provider.")

        return self


class APIKeyLockout(BaseModel):
    enabled: bool = Field(default=True, description="Throttle repeated failed API key authentication attempts?")
    max_failures_per_ip: int = Field(
        default=10, ge=1, description="Failed API key attempts allowed per client IP before it is locked out"
    )
    window_seconds: int = Field(
        default=900, ge=1, description="Window in which failed attempts are counted, and the first lockout duration"
    )
    max_lockout_seconds: int = Field(
        default=86400,
        ge=1,
        description="Upper bound for the lockout duration, which doubles with each repeated lockout of the same IP. "
        "Repeated lockouts are forgotten after this long without a new one.",
    )
    trusted_proxies: list[IPvAnyNetwork] = Field(
        default=[],
        description="Networks of the reverse proxies in front of Clue. X-Forwarded-For entries are only trusted when "
        "appended by a peer in these networks; when empty, the client IP is the socket peer address.",
    )


class Auth(BaseModel):
    allow_apikeys: bool = Field(description="Allow API keys?", default=False)
    apikeys: dict[str, APIKeyConf] = Field(default={}, description="API keys available in the system")
    apikey_lockout: APIKeyLockout = APIKeyLockout()
    propagate_clue_key: bool = Field(
        default=True, description="Should clue include the root clue token in requests when OBO is used?"
    )
    oauth: OAuth = OAuth()
    service_account: ServiceAccount = ServiceAccount()

    @field_validator("apikeys", mode="before")
    @classmethod
    def normalize_legacy_apikeys(cls, apikeys: Any) -> Any:  # noqa: ANN102
        """Convert legacy key-name-to-secret values into structured policies."""
        if not isinstance(apikeys, dict):
            return apikeys

        legacy_names = [name for name, value in apikeys.items() if isinstance(value, str)]
        if legacy_names:
            logger.warning(
                "Legacy string API key configuration is deprecated; convert these keys to structured policies: %s",
                ", ".join(legacy_names),
            )
            return {
                name: APIKeyConf(secret=value) if isinstance(value, str) else value for name, value in apikeys.items()
            }

        return apikeys

    @field_validator("apikeys")
    @classmethod
    def validate_apikey_names(cls, apikeys: dict[str, APIKeyConf]) -> dict[str, APIKeyConf]:
        """Reject API key entries without a usable key name."""
        if any(not name.strip() for name in apikeys):
            raise ValueError("API key names must not be empty")
        return apikeys

    @model_validator(mode="after")
    def validate_model(self: Self) -> Self:
        """Validates the model.

        Raises:
            ClueValueError: Raised whenever there is an invalid value in the model.

        Returns:
            Self: The validated model.
        """
        if not self.service_account.enabled:
            return self

        if not self.oauth.enabled:
            raise ClueValueError("In order to use service accounts to connect to plugins, you must have oauth enabled.")

        for account in self.service_account.accounts:
            if account.provider not in self.oauth.providers:
                raise ClueValueError(
                    f"{account.username} is used to connect to non-existent provider {account.provider}."
                )

        return self


class RedisServer(BaseModel):
    host: str = Field(description="Hostname of Redis instance", default="127.0.0.1")
    port: int = Field(description="Port of Redis instance", default=6379)
    password: str | None = Field(description="Password to connect to redis", default=None)


class APMServer(BaseModel):
    server_url: str | None = Field(description="URL to API server", default=None)
    token: str | None = Field(description="Authentication token for server", default=None)


class Metrics(BaseModel):
    apm_server: APMServer = APMServer()
    export_interval: int = Field(description="How often should we be exporting metrics?", default=5)


class MongoDB(BaseModel):
    host: str = Field(description="Hostname of the MongoDB instance", default="mongodb")
    port: int = Field(description="Port of the MongoDB instance", default=27017, ge=1, le=65535)
    user: str | None = Field(description="Username to use to connect to the MongoDB instance", default=None)
    password: str | None = Field(description="Password to use to connect to the MongoDB instance", default=None)
    database: str = Field(description="The database to use in the mongodb instance", default="clue")
    auth_source: str | None = Field(
        description="The database where your user credentials are stored and validated", default="admin"
    )
    max_retries: int = Field(
        description="Controls the maximum number of retries to use when an initial connection fails", default=2
    )
    connect_timeout: int = Field(
        description="Controls how long (in milliseconds) to wait when connecting a new socket", default=3000
    )
    server_selection_timeout: int = Field(
        description="Controls how long (in milliseconds) to wait for a suitable server to be found", default=3000
    )

    def __repr__(self):
        auth = ""
        if self.user and self.password:
            auth = f"{self.user}:***@"

        return f"mongodb://{auth}{self.host}:{self.port}"

    def connection(self) -> dict[str, Any]:
        """Generate MongoDB connection string and authentication parameters.

        Returns:
            dict[str, str | int]: A dictionary of connection parameters including host, port,
                connection timeouts, and optionally username and password if available.
        """
        params: dict[str, str | int] = {
            "host": self.host,
            "port": self.port,
            "connectTimeoutMS": self.connect_timeout,
            "serverSelectionTimeoutMS": self.server_selection_timeout,
        }

        if self.auth_source:
            params["authSource"] = self.auth_source

        if self.user and self.password:
            params["username"] = self.user
            params["password"] = self.password
        else:
            logger.warning("No authentication used for mongodb.")

        return params


class Core(BaseModel):
    extensions: set[str] = Field(description="A list of extensions to load", default=set())

    metrics: Metrics = Metrics()
    "Configuration for Metrics Collection"

    redis: RedisServer = RedisServer()
    "Configuration for Redis instances"

    mongodb: MongoDB = MongoDB()
    "Configuration for MongoDB instance"


class LogLevel(str, Enum):
    DEBUG = "DEBUG"
    INFO = "INFO"
    WARNING = "WARNING"
    ERROR = "ERROR"
    CRITICAL = "CRITICAL"
    DISABLED = "DISABLED"


class Logging(BaseModel):
    log_level: LogLevel = Field(  # type: ignore
        description="What level of logging should we have?", default=LogLevel.DEBUG
    )
    log_to_console: bool = Field(description="Should we log to console?", default=True)
    log_to_file: bool = Field(description="Should we log to files on the server?", default=False)
    log_directory: str = Field(
        description="If `log_to_file: true`, what is the directory to store logs?", default="/var/log/clue/"
    )
    log_to_syslog: bool = Field(description="Should logs be sent to a syslog server?", default=False)
    syslog_host: str = Field(
        description="If `log_to_syslog: true`, provide hostname/IP of the syslog server?", default="localhost"
    )
    syslog_port: int = Field(description="If `log_to_syslog: true`, provide port of the syslog server?", default=514)
    export_interval: int = Field(description="How often, in seconds, should counters log their values?", default=5)
    log_as_json: bool = Field(description="Log in JSON format?", default=False)
    heartbeat_file: str | None = Field(
        description=(
            "Add a health check to core components.<br>"
            "If `true`, core components will touch this path regularly to tell the container environment it is healthy"
        ),
        default=None,
    )


class ExternalSource(BaseModel):
    name: str = Field(description="Name of the source.")
    classification: str | None = Field(
        description="Minimum classification applied to information from the source and required to know the "
        "existence of the source.",
        default=CLASSIFICATION.UNRESTRICTED,
    )
    max_classification: str | None = Field(
        description="Maximum classification of data that may be handled by the source", default=None
    )
    url: str = Field(description="URL of the upstream source's lookup service.")
    obo_target: str | None = Field(
        description="The name of a target clue should OBO to before forwarding the token", default=None
    )
    maintainer: str | None = Field(
        description="Email contact in the RFC-5322 format 'Full Name <email_address>'.", default=None
    )
    datahub_link: Url | None = Field(description="Link to datahub entry on this enrichment", default=None)
    documentation_link: Url | None = Field(description="Link to documentation on this enrichment", default=None)
    production: bool = Field(
        description=(
            "Is this source ready for production? Skips entry validation for increased speed. "
            "Bulk responses also bypass result schema validation. "
            "Classification validation and user-clearance filtering always apply."
        ),
        default=False,
    )
    include_default: bool = Field(
        description="Should this source be included by default, or only when specifically requested?", default=True
    )
    built_in: bool = Field(default=True, description="Is this a source included in the clue configuration files?")
    default_timeout: float = Field(
        default=30.0, description="How long should clue wait by default for action execution?"
    )

    model_config = ConfigDict(validate_assignment=True)

    @field_validator("url")
    @classmethod
    def validate_url(cls, url: str) -> str:  # noqa: ANN102
        """Normalize and restrict external source URLs to HTTP or HTTPS."""
        return str(TypeAdapter(HttpUrl).validate_python(url))

    @staticmethod
    def _url_origin(url: str) -> tuple[str, str, int] | None:
        """Return a normalized HTTP origin, rejecting ambiguous or credentialed URLs."""
        try:
            parsed = urlsplit(url)
            if (
                parsed.scheme not in {"http", "https"}
                or not parsed.hostname
                or parsed.username is not None
                or parsed.password is not None
            ):
                return None

            return parsed.scheme, parsed.hostname.lower(), parsed.port or (443 if parsed.scheme == "https" else 80)
        except ValueError:
            return None

    @model_validator(mode="after")
    def validate_runtime_registration(self: Self, info: ValidationInfo) -> Self:
        """Apply administrator-controlled origin and name checks to runtime sources only."""
        if self.built_in:
            return self

        context = info.context or {}
        origin = self._url_origin(self.url)
        allowed_origins = context.get("registration_allowed_origins", ())
        if origin is None or not any(origin == self._url_origin(url) for url in allowed_origins):
            raise PydanticCustomError(
                "external_source_origin", "External source URL origin is not permitted for runtime registration"
            )

        if self.name in context.get("existing_source_names", ()):
            logger.warning("Duplicate name %s", self.name)
            raise PydanticCustomError("external_source_name", "An external source with that name already exists")

        return self

    @field_validator("maintainer")
    @classmethod
    def validate_maintainer(cls, maintainer: str | None) -> str | None:  # noqa: ANN102
        """Validates the maintainer field.

        Args:
            maintainer (str | None): The maintainer field to validate. If None, it will be passed through.

        Raises:
            AssertionError: Raised whenever the field is in an invalid format.

        Returns:
            str | None: The validated maintainer field.
        """
        if maintainer:
            parsed_addr = parseaddr(maintainer)
            if not (all(parsed_addr) and "@" in parsed_addr[1]):
                raise AssertionError("Maintainer string must be in RFC-5322 format.")

        return maintainer

    @field_validator("classification", "max_classification")
    @classmethod
    def validate_classification(cls, cls_str: str) -> str:  # noqa: ANN102
        """Validates the classification and max_classification fields.

        Args:
            cls_str (str): The classification value to validate.

        Raises:
            AssertionError: Raised whenever the provided classification is not valid.

        Returns:
            str: The validated classification value.
        """
        cls_str = cls_str.upper()

        if not CLASSIFICATION.is_valid(cls_str):
            raise AssertionError(f"{cls_str} is not a valid classification")

        return cls_str


EXAMPLE_EXTERNAL_SOURCE_VT = {
    # This is an example on how this would work with VirusTotal
    "name": "VirusTotal",
    "url": "http://vt-lookup.namespace.svc.cluster.local",
    "classification": "TLP:CLEAR",
    "max_classification": "TLP:CLEAR",
}

EXAMPLE_EXTERNAL_SOURCE_MB = {
    # This is an example on how this would work with Malware Bazaar
    "name": "Malware Bazaar",
    "url": "http://mb-lookup.namespace.svc.cluster.local",
    "classification": "TLP:CLEAR",
    "max_classification": "TLP:CLEAR",
}


class OBOService(BaseModel):
    enabled: bool = Field(default=False, description="Is this service available?")
    scope: str = Field(description="The scope to OBO to.")
    quota: int | None = Field(
        default=None, description="Optional quota for the number of concurrent requests per user to this service"
    )


class UI(BaseModel):
    cors_origins: list[str] = Field(default=[], description="List of valid deployments")
    replication: bool = Field(default=False, description="Should server-side replication be enabled?")


class API(BaseModel):
    model_config = ConfigDict(hide_input_in_errors=True)

    audit: bool = Field(description="Should API calls be audited and saved to a separate log file?", default=True)
    debug: bool = Field(description="Enable debugging?", default=False)
    discover_url: str | None = Field(description="Discover URL", default=None)
    frontend_url: str | None = Field(
        description="Trusted Clue UI origin used to build the OAuth redirect URI. Required when OAuth is enabled.",
        default=None,
    )
    external_sources: list[ExternalSource] = Field(description="List of external sources to query", default=[])
    maximum_timeout_request: float = Field(
        description="Maximum requested timeout in seconds for upstream requests",
        default=60.0,
        gt=0,
        allow_inf_nan=False,
    )
    registration_allowed_origins: list[str] = Field(
        description="Exact URL origins permitted for runtime external source registration", default=[]
    )
    obo_targets: dict[str, OBOService] = Field(description="List of targets clue can OBO to", default={})
    secret_key: str = Field(description="Flask secret key to store cookies, etc.", default_factory=lambda: uuid4().hex)
    session_duration: int = Field(
        description="Duration of the user session before the user has to login again", default=3600
    )
    validate_session_ip: bool = Field(
        description="Validate if the session IP matches the IP the session was created from", default=True
    )
    validate_session_useragent: bool = Field(
        description="Validate if the session useragent matches the useragent the session was created with", default=True
    )
    validate_session_xsrf_token: bool = Field(
        description="Validate if the XSRF token matches the randomly generated token for the session", default=True
    )
    type_cache_hmac_secret: SecretStr | None = Field(
        description="Optional 32-byte hex secret for HMAC-based plugin type cache keys.", default=None
    )

    @field_validator("type_cache_hmac_secret")
    @classmethod
    def validate_type_cache_hmac_secret(cls, secret: SecretStr | None) -> SecretStr | None:
        """Validate the optional HMAC key without exposing it in errors."""
        if secret is not None and not HEX64.fullmatch(secret.get_secret_value()):
            raise ValueError("type_cache_hmac_secret must be exactly 32 bytes encoded as hexadecimal")
        return secret

    @field_validator("frontend_url")
    @classmethod
    def validate_frontend_url(cls, frontend_url: str | None) -> str | None:  # noqa: ANN102
        """Validates that frontend_url is a plain http(s) origin, and normalizes it to ``scheme://host[:port]``.

        The UI is served from the root of its origin (no router basename, absolute /api and /login paths), so a
        path other than an optional trailing slash is rejected.

        Args:
            frontend_url (str | None): The configured UI origin.

        Raises:
            ValueError: Raised whenever the URL is not a safe, unambiguous http(s) origin.

        Returns:
            str | None: The validated origin, without a trailing slash.
        """
        if frontend_url is None:
            return None

        error = (
            "frontend_url must be an http(s) origin such as https://clue.example[:port] (an optional trailing slash "
            "is allowed) with a valid ASCII host, and no credentials, path, query, fragment or percent-encoding"
        )

        # urlsplit silently drops tabs/newlines, so check the raw string first
        if any(not char.isprintable() or char.isspace() or ord(char) > 126 or char in "\\%" for char in frontend_url):
            raise ValueError(error)

        try:
            parsed = urlsplit(frontend_url)
            port = parsed.port
            host = parsed.hostname
        except ValueError as err:
            raise ValueError(error) from err

        if (
            parsed.scheme not in {"http", "https"}
            or not host
            or "@" in parsed.netloc
            or parsed.netloc.endswith(":")
            or (port is not None and port < 1)
            or parsed.path not in {"", "/"}
            or parsed.query
            or parsed.fragment
            or "?" in frontend_url
            or "#" in frontend_url
        ):
            raise ValueError(error)

        TypeAdapter(HttpUrl).validate_python(frontend_url)

        # Prevent Pydantic from accepting invalid domains such as clue..com
        if ":" not in host:
            if any(char not in "abcdefghijklmnopqrstuvwxyz0123456789_-." for char in host) or any(
                not label or label.startswith("-") or label.endswith("-") for label in host.split(".")
            ):
                raise ValueError(error)

        return f"{parsed.scheme}://{parsed.netloc}"


class Retention(BaseModel):
    enabled: Annotated[bool, Field(description="Should records be cached for users?")] = True
    default_ttl: Annotated[
        int, Field(description="The number of seconds a record with no set expiry should be cached")
    ] = 3600


root_path = Path("/etc") / APP_NAME

config_locations = [
    root_path / "conf" / "config.yml",
    Path(os.environ.get("CLUE_CONF_FOLDER", root_path)) / "config.yml",
]

if os.getenv("AZURE_TEST_CONFIG", None) is not None:
    import re

    logger.info("Azure build environment detected, adding additional config path")

    work_dir_parent = Path("/__w")
    work_dir: Path | None = None
    for sub_path in work_dir_parent.iterdir():
        if not sub_path.is_dir():
            continue

        logger.info("Testing sub path %s", sub_path)

        if re.match(r"\d+", str(sub_path.name)):
            work_dir = work_dir_parent / sub_path

        if work_dir is not None:
            logger.info("Subpath %s exists, checking for test path", work_dir)
            test_config_path = work_dir / "s" / "test" / "config" / "config.yml"

            if test_config_path.exists():
                config_locations.append(test_config_path)
                logger.info("Path %s added as config path", test_config_path)
                break

            logger.error("Config path not found at path %s", test_config_path)
            logger.info("Available files:\n%s", "\n".join(sorted(str(path) for path in (work_dir / "s").glob("**/*"))))
            work_dir = None


class Config(BaseSettings):
    api: API = API()
    ui: UI = UI()
    auth: Auth = Auth()
    core: Core = Core()
    logging: Logging = Logging()
    retention: Retention = Retention()

    model_config = SettingsConfigDict(
        yaml_file=config_locations,
        yaml_file_encoding="utf-8",
        strict=True,
        env_nested_delimiter="__",
        hide_input_in_errors=True,
    )

    @model_validator(mode="after")
    def validate_oauth_frontend_url(self: Self) -> Self:
        """The OAuth redirect URI is built from api.frontend_url, so it must be set when OAuth is enabled."""
        if self.auth.oauth.enabled and not self.api.frontend_url:
            raise ValueError("api.frontend_url must be set when auth.oauth.enabled is true")

        return self

    @classmethod
    def settings_customise_sources(
        cls,  # noqa: ANN102
        *args,  # noqa: ANN002
        **kwargs,  # noqa: ANN002, ANN102
    ) -> tuple[PydanticBaseSettingsSource, ...]:
        "Adds a YamlConfigSettingsSource object at the end of the settings_customize_sources response."
        return (*super().settings_customise_sources(*args, **kwargs), YamlConfigSettingsSource(cls))


if __name__ == "__main__":
    # When executed, the config model will print the default values of the configuration
    import json

    import yaml

    print("Schema: ")  # noqa: T201
    print(json.dumps(Config.model_json_schema(), indent=2))  # noqa: T201

    print("\n\nConfig:")  # noqa: T201
    print(yaml.safe_dump(Config().model_dump(mode="json")))  # noqa: T201
