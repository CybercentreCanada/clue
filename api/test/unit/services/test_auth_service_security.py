import base64
import hashlib
import json
import time
import uuid
from types import SimpleNamespace
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlencode, urlsplit

import pytest
import redis
import requests
from authlib.jose import JsonWebKey, jwt
from flask import Flask
from pydantic import ValidationError

import clue.api.v1.auth as auth_api
import clue.helper.oauth_login as oauth_login
import clue.security.oidc as oidc_module
import clue.services.auth_service as auth_service
import clue.services.user_service as user_service
from clue.common.exceptions import AccessDeniedException, InvalidDataException, TooManyRequestsException
from clue.config import config
from clue.models.auth_user import APIKeyConf, AuthUser, UserRole
from clue.models.config import APIKeyLockout, ExternalSource, OAuth, OAuthProvider
from clue.remote.datatypes.lockout import Lockout
from clue.security import api_login

ISSUER = "https://provider.invalid/realms/local"
CLIENT_ID = "local-client"
JWKS_URI = "https://provider.invalid/keys"
BASE_URL = "https://clue.invalid"
LOGIN = "/api/v1/auth/login"
REFRESH = "/api/v1/auth/refresh"


def _provider_config(**overrides):
    values = {
        "client_id": CLIENT_ID,
        "client_secret": "local-test-only",
        "authorize_url": "https://provider.invalid/authorize",
        "access_token_url": "https://provider.invalid/token",
        "api_base_url": None,
        "audience": CLIENT_ID,
        "scope": "openid email profile",
        "iss": ISSUER,
        "jwks_uri": JWKS_URI,
    }
    values.update(overrides)
    return OAuthProvider(**values)


def _make_oidc(monkeypatch, **provider_overrides):
    """Real Flask session, real Clue provider registration and Authlib client; only the IdP endpoints are faked."""
    app = Flask("clue_010_oidc")
    app.config.update(TESTING=True, SECRET_KEY="local-test-only", SESSION_COOKIE_SECURE=True)
    app.register_blueprint(auth_api.auth_api)
    provider_config = _provider_config(**provider_overrides)
    oidc_module.build_oauth({"local": provider_config}).init_app(app)
    with app.app_context():
        provider = app.extensions["authlib.integrations.flask_client"].create_client("local")
    signing_key = JsonWebKey.generate_key("RSA", 2048, is_private=True, options={"kid": "local-key"})
    published = {"keys": [signing_key.as_dict(is_private=False)]}
    provider.server_metadata["jwks"] = published
    monkeypatch.setattr(
        config.auth,
        "oauth",
        OAuth(enabled=True, jwks_refresh_cooldown_seconds=60, providers={"local": provider_config}),
    )
    monkeypatch.setattr(config.api, "frontend_url", BASE_URL)

    jwks_fetches = []
    network = SimpleNamespace(jwks_failure=None, jwks_timeouts=[])

    def fake_network(_session, method, url, *args, **kwargs):
        if method == "GET" and url == JWKS_URI:
            jwks_fetches.append(url)
            network.jwks_timeouts.append(kwargs.get("timeout"))
            if network.jwks_failure is not None:
                raise network.jwks_failure
            return SimpleNamespace(json=lambda: published, raise_for_status=lambda: None)
        raise AssertionError("Network forbidden")

    monkeypatch.setattr("requests.sessions.Session.request", fake_network)
    exchange = Mock()
    monkeypatch.setattr(provider, "fetch_access_token", exchange)

    def token(nonce=None, key=None, kid="local-key", alg="RS256", drop=(), **claims_overrides):
        now = int(time.time())
        claims = {
            "iss": ISSUER,
            "sub": "local-user",
            "aud": CLIENT_ID,
            "exp": now + 300,
            "iat": now,
            "preferred_username": "local-user",
        }
        if nonce is not None:
            claims["nonce"] = nonce
        claims.update(claims_overrides)
        for claim in drop:
            claims.pop(claim, None)
        header = {"alg": alg}
        if kid is not None:
            header["kid"] = kid
        return {
            "access_token": "synthetic-access",
            "refresh_token": "synthetic-refresh",
            "id_token": jwt.encode(header, claims, key or signing_key).decode(),
        }

    return SimpleNamespace(
        app=app,
        client=app.test_client(),
        provider=provider,
        exchange=exchange,
        token=token,
        published=published,
        jwks_fetches=jwks_fetches,
        network=network,
    )


@pytest.fixture
def oidc(monkeypatch):
    return _make_oidc(monkeypatch)


def begin_login(oidc, client=None, query="provider=local"):
    response = (client or oidc.client).get(f"{LOGIN}?{query}", base_url=BASE_URL)
    assert response.status_code == 302
    return {key: values[0] for key, values in parse_qs(urlsplit(response.location).query).items()}


def callback(oidc, params):
    return oidc.client.get(f"{LOGIN}?{urlencode(params, doseq=True)}", base_url=BASE_URL)


def refresh(oidc, body):
    return oidc.client.post(REFRESH, json=body, base_url=BASE_URL)


def assert_no_secrets(response, *secrets):
    body = response.get_data(as_text=True)
    for secret in ("synthetic-access", "synthetic-refresh", "Traceback", *secrets):
        assert secret not in body


# --- Provider registration ---------------------------------------------------------------------------------------


def test_registration_maps_configured_iss_to_trusted_issuer_metadata():
    kwargs = oidc_module.provider_client_kwargs("local", _provider_config())

    assert kwargs["issuer"] == ISSUER
    assert "iss" not in kwargs
    assert "auto_create" not in kwargs
    assert kwargs["client_id"] == CLIENT_ID
    assert kwargs["client_kwargs"] == {"code_challenge_method": "S256", "default_timeout": 10}


def test_registration_uses_the_configured_provider_timeout(monkeypatch):
    monkeypatch.setattr(config.auth.oauth, "provider_timeout_seconds", 3)

    assert oidc_module.provider_client_kwargs("local", _provider_config())["client_kwargs"]["default_timeout"] == 3


@pytest.mark.parametrize(
    "overrides",
    [
        {"jwks_refresh_after_seconds": 7200, "jwks_max_age_seconds": 3600},
        {"jwks_max_age_seconds": 60},
        {"jwks_refresh_after_seconds": 3600, "jwks_max_age_seconds": 3600, "jwks_refresh_cooldown_seconds": 7200},
    ],
)
def test_jwks_refresh_interval_cannot_exceed_max_age(overrides):
    with pytest.raises(ValidationError):
        OAuth(**overrides)


def test_token_endpoint_requests_have_a_timeout(monkeypatch):
    app = Flask("clue_token_timeout")
    oidc_module.build_oauth({"local": _provider_config()}).init_app(app)
    with app.app_context():
        provider = app.extensions["authlib.integrations.flask_client"].create_client("local")
    requests_sent = []

    def fake_network(_session, method, url, *args, **kwargs):
        requests_sent.append((method, url, kwargs.get("timeout")))
        return SimpleNamespace(
            status_code=200,
            headers={},
            json=lambda: {"access_token": "synthetic-access", "token_type": "Bearer"},
            raise_for_status=lambda: None,
        )

    monkeypatch.setattr("requests.sessions.Session.request", fake_network)
    with app.test_request_context():
        provider.fetch_access_token(code="synthetic-code", redirect_uri=f"{BASE_URL}/login?provider=local")

    assert requests_sent == [("POST", "https://provider.invalid/token", 10)]


# --- Login initiation --------------------------------------------------------------------------------------------


def test_head_does_not_initiate_oauth(oidc):
    with patch.object(oidc.provider, "authorize_redirect") as authorize:
        response = oidc.client.head(f"{LOGIN}?provider=local", base_url=BASE_URL)

    assert response.status_code == 405
    authorize.assert_not_called()
    with oidc.client.session_transaction(base_url=BASE_URL) as session:
        assert not any(key.startswith("_state_local_") for key in session)


def test_head_does_not_redeem_oauth_or_consume_callback_state(oidc):
    params = begin_login(oidc)
    oidc.exchange.return_value = oidc.token(params["nonce"])
    query = {"provider": "local", "code": "synthetic-code", "state": params["state"]}

    response = oidc.client.head(f"{LOGIN}?{urlencode(query)}", base_url=BASE_URL)

    assert response.status_code == 405
    oidc.exchange.assert_not_called()
    with oidc.client.session_transaction(base_url=BASE_URL) as session:
        assert f"_state_local_{params['state']}" in session
    assert callback(oidc, query).status_code == 200


@pytest.mark.parametrize(
    "query",
    [
        # "state" turns the request into a callback; it is then rejected for lacking a code.
        "provider=local&state=attacker-chosen",
        "provider=local&refresh_token=attacker-chosen",
        "provider=local&redirect_uri=attacker-chosen",
        "provider=local&unexpected=attacker-chosen",
        "provider=local&oauth_provider=other",
        "provider=unknown",
        "oauth_provider=local&nonce=browser-nonce",
        "provider=local&code=synthetic-code&state=any&nonce=browser-nonce",
    ],
)
def test_oidc_initiation_rejects_invalid_queries(oidc, query):
    response = oidc.client.get(f"{LOGIN}?{query}", base_url=BASE_URL)

    assert response.status_code in (400, 401)
    with oidc.client.session_transaction(base_url=BASE_URL) as session:
        assert not [key for key in session.keys() if key.startswith("_state_")]
    assert not oidc.exchange.called


# --- Authorization-code callback ----------------------------------------------------------------------------------


@pytest.mark.parametrize("scope", ["openid email profile", "email profile"])
def test_login_succeeds_with_s256_pkce_bound_to_session(monkeypatch, scope):
    oidc = _make_oidc(monkeypatch, scope=scope)
    params = begin_login(oidc)
    with oidc.client.session_transaction(base_url=BASE_URL) as session:
        verifier = session[f"_state_local_{params['state']}"]["data"]["code_verifier"]
    expected_challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    oidc.exchange.return_value = (
        oidc.token(params["nonce"])
        if "openid" in scope
        else {"access_token": "synthetic-access", "userinfo": {"sub": "local-user", "preferred_username": "local-user"}}
    )

    # Informational parameters from the provider are accepted alongside the code.
    response = callback(
        oidc,
        {
            "provider": "local",
            "code": "synthetic-code",
            "state": params["state"],
            "session_state": "provider-session",
            "iss": ISSUER,
        },
    )

    assert params["code_challenge_method"] == "S256"
    assert params["code_challenge"] == expected_challenge
    assert len(verifier) >= 43
    assert response.status_code == 200
    assert response.json["api_response"]["user"]["uname"] == "local-user"
    oidc.exchange.assert_called_once()
    exchange_kwargs = oidc.exchange.call_args.kwargs
    assert exchange_kwargs["code"] == "synthetic-code"
    assert exchange_kwargs["code_verifier"] == verifier
    assert exchange_kwargs["redirect_uri"] == f"{BASE_URL}/login?provider=local"
    assert not {"grant_type", "refresh_token"} & exchange_kwargs.keys()


@pytest.mark.parametrize(
    "configured_iss, iss, status",
    [
        (ISSUER, "https://attacker.invalid", 401),
        (ISSUER, f"{ISSUER}/", 401),
        (ISSUER, "", 401),
        (None, "https://any.invalid", 200),
    ],
)
def test_oidc_callback_iss_must_name_the_configured_issuer(monkeypatch, configured_iss, iss, status):
    """RFC 9207 mix-up defence; ignored when the provider has no configured issuer."""
    oidc = _make_oidc(monkeypatch, scope="email profile", iss=configured_iss)
    params = begin_login(oidc)
    oidc.exchange.return_value = {
        "access_token": "synthetic-access",
        "userinfo": {"sub": "local-user", "preferred_username": "local-user"},
    }

    response = callback(oidc, {"provider": "local", "code": "synthetic-code", "state": params["state"], "iss": iss})

    assert response.status_code == status
    assert oidc.exchange.called == (status == 200)
    if status != 200:
        assert_no_secrets(response, "synthetic-code", params["state"])


@pytest.mark.parametrize("failure", [requests.Timeout(), requests.ConnectionError(), requests.HTTPError()])
def test_token_exchange_network_failure_is_a_controlled_502(oidc, failure):
    params = begin_login(oidc)
    oidc.exchange.side_effect = failure

    response = callback(oidc, {"provider": "local", "code": "synthetic-code", "state": params["state"]})

    assert response.status_code == 502
    assert_no_secrets(response, "synthetic-code", params["state"])


@pytest.mark.parametrize(
    "injected",
    [
        # The CLUE-010 bypass: a crafted callback link must not select the refresh-token grant.
        {"refresh_token": "attacker-refresh"},
        {"id_token": "attacker.id.token"},
        {"access_token": "attacker-access"},
        {"grant_type": "refresh_token"},
        {"redirect_uri": "https://evil.invalid/"},
        {"unexpected": "value"},
        # A list repeats the parameter after its legitimate value.
        {"code": ["second-value"]},
        {"state": ["second-value"]},
        {"provider": ["second-value"]},
    ],
)
def test_oidc_callback_rejects_injected_or_repeated_parameters_before_exchange(oidc, injected):
    params = begin_login(oidc)
    oidc.exchange.return_value = oidc.token(params["nonce"])
    request_params = {"provider": "local", "code": "synthetic-code", "state": params["state"]}
    for key, value in injected.items():
        request_params[key] = [request_params[key], *value] if isinstance(value, list) else value

    response = callback(oidc, request_params)

    assert response.status_code == 400
    assert not oidc.exchange.called
    assert_no_secrets(response, *[value for value in injected.values() if isinstance(value, str)])
    # The legitimate transaction is untouched and can still complete.
    assert callback(oidc, {"provider": "local", "code": "synthetic-code", "state": params["state"]}).status_code == 200


def test_browser_supplied_nonce_on_callback_is_rejected(oidc):
    """The nonce is generated and checked on the server only; a browser-supplied one is rejected before exchange."""
    params = begin_login(oidc)
    oidc.exchange.return_value = oidc.token(params["nonce"])

    response = callback(
        oidc, {"provider": "local", "code": "synthetic-code", "state": params["state"], "nonce": params["nonce"]}
    )

    assert response.status_code == 400
    assert not oidc.exchange.called


@pytest.mark.parametrize("case", ["forged", "missing", "reused", "other_provider"])
def test_oidc_state_validation_remains_strict(oidc, case):
    params = begin_login(oidc)
    oidc.exchange.return_value = oidc.token(params["nonce"])
    request_params = {"provider": "local", "code": "synthetic-code", "state": params["state"]}
    if case == "forged":
        request_params["state"] = "forged-state"
    elif case == "missing":
        request_params.pop("state")
    elif case == "reused":
        assert callback(oidc, request_params).status_code == 200
        oidc.exchange.reset_mock()
    elif case == "other_provider":
        request_params["provider"] = "unknown"

    response = callback(oidc, request_params)

    assert response.status_code in (400, 401)
    assert not oidc.exchange.called


def test_login_csrf_attacker_callback_is_rejected_in_the_victim_browser(oidc):
    """CWE-352: an attacker's own callback URL (code + state) opened by a victim must not log the victim in."""
    attacker = oidc.app.test_client()
    attacker_params = begin_login(oidc, client=attacker)
    victim_params = begin_login(oidc)
    oidc.exchange.return_value = oidc.token(attacker_params["nonce"])

    response = callback(oidc, {"provider": "local", "code": "attacker-code", "state": attacker_params["state"]})

    assert response.status_code == 401
    assert not oidc.exchange.called
    assert_no_secrets(response, "attacker-code", attacker_params["state"])
    # The victim's own pending login is unaffected and still completes with the victim's code.
    oidc.exchange.return_value = oidc.token(victim_params["nonce"])
    victim = callback(oidc, {"provider": "local", "code": "victim-code", "state": victim_params["state"]})
    assert victim.status_code == 200
    assert oidc.exchange.call_args.kwargs["code"] == "victim-code"


def test_oidc_provider_error_callback_is_controlled_and_does_not_exchange(oidc):
    params = begin_login(oidc)

    response = callback(
        oidc,
        {
            "provider": "local",
            "state": params["state"],
            "error": "access_denied",
            "error_description": "<script>reflected</script>",
        },
    )

    assert response.status_code == 401
    assert not oidc.exchange.called
    assert "reflected" not in response.get_data(as_text=True)


def test_oidc_provider_error_code_cannot_forge_log_lines(oidc, caplog):
    params = begin_login(oidc)

    response = callback(
        oidc, {"provider": "local", "state": params["state"], "error": "access_denied\r\nForged log line"}
    )

    assert response.status_code == 401
    assert "access_deniedForged log line" in caplog.text
    assert not any("\n" in record.getMessage() or "\r" in record.getMessage() for record in caplog.records)


@pytest.mark.parametrize("leeway, status", [(0, 401), (300, 200)])
def test_oidc_callback_uses_the_configured_id_token_leeway(oidc, monkeypatch, leeway, status):
    """Authlib passes leeway=120 to parse_id_token; the configured leeway must apply instead."""
    monkeypatch.setattr(config.auth.oauth, "id_token_leeway_seconds", leeway)
    params = begin_login(oidc)
    now = int(time.time())
    oidc.exchange.return_value = oidc.token(params["nonce"], exp=now - 60, iat=now - 600)

    response = callback(oidc, {"provider": "local", "code": "synthetic-code", "state": params["state"]})

    assert response.status_code == status


def _forge_unsigned(oidc, nonce):
    header = base64.urlsafe_b64encode(json.dumps({"alg": "none", "kid": "local-key"}).encode()).rstrip(b"=")
    good = oidc.token(nonce)
    payload = good["id_token"].split(".")[1]
    return {**good, "id_token": f"{header.decode()}.{payload}."}


INVALID_ID_TOKENS = {
    "wrong_nonce": lambda oidc, nonce: oidc.token("other-nonce"),
    "missing_nonce": lambda oidc, nonce: oidc.token(None),
    "nonce_supported_false": lambda oidc, nonce: oidc.token("other-nonce", nonce_supported=False),
    "bad_signature": lambda oidc, nonce: oidc.token(nonce, key=JsonWebKey.generate_key("RSA", 2048, is_private=True)),
    "unknown_kid": lambda oidc, nonce: oidc.token(
        nonce, key=JsonWebKey.generate_key("RSA", 2048, is_private=True), kid="unknown-key"
    ),
    "expired": lambda oidc, nonce: oidc.token(nonce, exp=int(time.time()) - 3600, iat=int(time.time()) - 7200),
    "issued_in_future": lambda oidc, nonce: oidc.token(nonce, iat=int(time.time()) + 3600),
    "not_yet_valid": lambda oidc, nonce: oidc.token(nonce, nbf=int(time.time()) + 3600),
    "malformed": lambda oidc, nonce: {**oidc.token(nonce), "id_token": "not-a-jwt"},
    "unsigned_alg_none": _forge_unsigned,
    "wrong_issuer": lambda oidc, nonce: oidc.token(nonce, iss="https://attacker.invalid"),
    "missing_issuer": lambda oidc, nonce: oidc.token(nonce, drop=("iss",)),
    "wrong_audience": lambda oidc, nonce: oidc.token(nonce, aud="other-client"),
    "wrong_audience_with_matching_azp": lambda oidc, nonce: oidc.token(nonce, aud="other-client", azp=CLIENT_ID),
    "multiple_audiences_without_azp": lambda oidc, nonce: oidc.token(nonce, aud=[CLIENT_ID, "other-client"]),
    "foreign_azp": lambda oidc, nonce: oidc.token(nonce, azp="other-client"),
    "missing_sub": lambda oidc, nonce: oidc.token(nonce, drop=("sub",)),
    "missing_exp": lambda oidc, nonce: oidc.token(nonce, drop=("exp",)),
    "missing_iat": lambda oidc, nonce: oidc.token(nonce, drop=("iat",)),
    "bad_at_hash": lambda oidc, nonce: oidc.token(nonce, at_hash="AAAAAAAAAAAAAAAAAAAAAA"),
    "missing_id_token": lambda oidc, nonce: {"access_token": "synthetic-access", "refresh_token": "synthetic-refresh"},
    "missing_id_token_with_userinfo": lambda oidc, nonce: {
        "access_token": "synthetic-access",
        "refresh_token": "synthetic-refresh",
        "userinfo": {"sub": "forged", "preferred_username": "forged-user"},
    },
    "wrong_nonce_with_userinfo": lambda oidc, nonce: {
        **oidc.token("wrong-nonce"),
        "userinfo": {"sub": "forged", "preferred_username": "forged-user"},
    },
}


@pytest.mark.parametrize("case", sorted(INVALID_ID_TOKENS))
def test_oidc_invalid_identity_token_is_controlled_401(oidc, case):
    params = begin_login(oidc)
    oidc.exchange.return_value = INVALID_ID_TOKENS[case](oidc, params["nonce"])

    response = callback(oidc, {"provider": "local", "code": "synthetic-code", "state": params["state"]})

    assert response.status_code == 401
    assert "app_token" not in response.get_data(as_text=True)
    secrets = (params["nonce"], params["state"], "synthetic-code", "local-key", "unknown-key", "forged-user")
    assert_no_secrets(response, *secrets)


def test_oidc_previous_transaction_id_token_cannot_authenticate_a_new_transaction(oidc, caplog):
    """CWE-294: an ID token bound to an earlier transaction's nonce is not accepted by a later one."""
    first = begin_login(oidc)
    token = oidc.token(first["nonce"])
    oidc.exchange.return_value = token
    assert callback(oidc, {"provider": "local", "code": "first-code", "state": first["state"]}).status_code == 200

    second = begin_login(oidc)
    assert second["nonce"] != first["nonce"]
    caplog.clear()
    with patch.object(user_service, "parse_user_data") as parse_user:
        response = callback(oidc, {"provider": "local", "code": "second-code", "state": second["state"]})

    assert response.status_code == 401
    parse_user.assert_not_called()
    assert not {"app_token", "refresh_token", "user"} & response.json["api_response"].keys()
    assert all(not cookie.startswith("XSRF-TOKEN=") for cookie in response.headers.getlist("Set-Cookie"))
    secrets = (token["id_token"], first["nonce"], second["nonce"], second["state"], "second-code")
    assert_no_secrets(response, *secrets)
    assert not any(secret in caplog.text for secret in (*secrets, "synthetic-access", "synthetic-refresh"))


@pytest.mark.parametrize(
    "token_kwargs, extra",
    [
        ({}, {}),
        ({"aud": [CLIENT_ID, "other-client"], "azp": CLIENT_ID}, {}),
        # Validated ID-token claims take precedence over userinfo in the token response.
        ({}, {"userinfo": {"sub": "forged", "preferred_username": "forged-user"}}),
    ],
    ids=["default", "audience_list_with_azp", "userinfo_overridden"],
)
def test_oidc_valid_identity_token_variants_are_accepted(oidc, token_kwargs, extra):
    params = begin_login(oidc)
    oidc.exchange.return_value = {**oidc.token(params["nonce"], **token_kwargs), **extra}

    response = callback(oidc, {"provider": "local", "code": "synthetic-code", "state": params["state"]})

    assert response.status_code == 200
    assert response.json["api_response"]["user"]["uname"] == "local-user"


def test_oidc_unknown_kid_refreshes_jwks_once_then_fails_closed(oidc):
    params = begin_login(oidc)
    oidc.exchange.return_value = INVALID_ID_TOKENS["unknown_kid"](oidc, params["nonce"])

    response = callback(oidc, {"provider": "local", "code": "synthetic-code", "state": params["state"]})

    assert response.status_code == 401
    assert response.json["api_error_message"] == "The ID token signing key is not trusted."
    assert oidc.jwks_fetches == [JWKS_URI]
    assert oidc.network.jwks_timeouts == [10]


def test_oidc_rotated_signing_key_is_fetched_from_trusted_jwks(oidc):
    params = begin_login(oidc)
    rotated = JsonWebKey.generate_key("RSA", 2048, is_private=True, options={"kid": "rotated-key"})
    oidc.published["keys"] = [rotated.as_dict(is_private=False)]
    oidc.provider.server_metadata["jwks"] = {"keys": []}
    oidc.exchange.return_value = oidc.token(params["nonce"], key=rotated, kid="rotated-key")

    response = callback(oidc, {"provider": "local", "code": "synthetic-code", "state": params["state"]})

    assert response.status_code == 200
    assert oidc.jwks_fetches == [JWKS_URI]


def _clock(monkeypatch, start=1000.0):
    clock = SimpleNamespace(now=start)
    monkeypatch.setattr(oidc_module.time, "monotonic", lambda: clock.now)
    return clock


def _login_status(oidc, **token_kwargs):
    params = begin_login(oidc)
    oidc.exchange.return_value = oidc.token(params["nonce"], **token_kwargs)
    return callback(oidc, {"provider": "local", "code": "synthetic-code", "state": params["state"]})


def test_oidc_unknown_kids_cannot_trigger_a_jwks_fetch_per_login(oidc, monkeypatch):
    clock = _clock(monkeypatch)
    attacker_key = JsonWebKey.generate_key("RSA", 2048, is_private=True)

    statuses = [_login_status(oidc, key=attacker_key, kid=f"unknown-{i}").status_code for i in range(3)]
    clock.now += 61
    statuses.append(_login_status(oidc, key=attacker_key, kid="unknown-after-cooldown").status_code)

    assert statuses == [401, 401, 401, 401]
    assert oidc.jwks_fetches == [JWKS_URI, JWKS_URI]


def test_oidc_cached_jwks_are_refreshed_after_the_refresh_interval(oidc, monkeypatch):
    clock = _clock(monkeypatch)
    oidc.provider.server_metadata["jwks"] = {"keys": list(oidc.published["keys"])}
    assert _login_status(oidc).status_code == 200
    assert oidc.jwks_fetches == []

    # The provider withdrew the key: once the cache is refreshed it is no longer trusted.
    oidc.published["keys"] = []
    clock.now += config.auth.oauth.jwks_refresh_after_seconds + 1

    assert _login_status(oidc).status_code == 401
    assert oidc.jwks_fetches == [JWKS_URI]


@pytest.mark.parametrize(
    "failure", [requests.Timeout(), requests.ConnectionError(), requests.HTTPError(), ValueError("bad json")]
)
def test_oidc_failed_jwks_refresh_keeps_keys_within_max_age(oidc, monkeypatch, failure):
    clock = _clock(monkeypatch)
    assert _login_status(oidc).status_code == 200
    oidc.network.jwks_failure = failure
    clock.now += config.auth.oauth.jwks_refresh_after_seconds + 1

    assert _login_status(oidc).status_code == 200
    assert oidc.jwks_fetches == [JWKS_URI]


def test_oidc_jwks_older_than_max_age_are_never_used(oidc, monkeypatch):
    clock = _clock(monkeypatch)
    assert _login_status(oidc).status_code == 200
    oidc.network.jwks_failure = requests.ConnectionError()
    clock.now += config.auth.oauth.jwks_max_age_seconds

    response = _login_status(oidc)

    assert response.status_code == 502
    assert response.json["api_error_message"] == "The OAuth provider could not be reached. Try again later."
    assert_no_secrets(response)


def test_oidc_jwks_ages_are_configurable(oidc, monkeypatch):
    clock = _clock(monkeypatch)
    monkeypatch.setattr(config.auth.oauth, "jwks_refresh_after_seconds", 100)
    monkeypatch.setattr(config.auth.oauth, "jwks_max_age_seconds", 200)
    assert _login_status(oidc).status_code == 200
    oidc.network.jwks_failure = requests.ConnectionError()

    clock.now += 101
    assert _login_status(oidc).status_code == 200
    clock.now += 100
    assert _login_status(oidc).status_code == 502


@pytest.mark.parametrize("failure", [requests.Timeout(), requests.ConnectionError(), requests.HTTPError()])
def test_oidc_jwks_fetch_failure_without_cache_is_a_controlled_502(oidc, failure):
    oidc.provider.server_metadata.pop("jwks")
    oidc.network.jwks_failure = failure

    first = _login_status(oidc)
    second = _login_status(oidc)

    assert first.status_code == second.status_code == 502
    # The cooldown prevents a JWKS fetch per login attempt.
    assert oidc.jwks_fetches == [JWKS_URI]
    assert_no_secrets(first)


@pytest.mark.parametrize(
    "payload",
    [None, "text", [], {}, {"keys": "x"}, {"keys": [None, {"kty": "RSA"}]}],
    ids=["null", "text", "list", "empty", "keys_not_list", "only_invalid_keys"],
)
def test_oidc_malformed_jwks_payload_fails_closed(oidc, monkeypatch, payload):
    oidc.provider.server_metadata.pop("jwks")
    monkeypatch.setattr(
        "requests.sessions.Session.request",
        lambda *_args, **_kwargs: SimpleNamespace(json=lambda: payload, raise_for_status=lambda: None),
    )

    response = _login_status(oidc)

    assert response.status_code == 502
    assert response.json["api_error_message"] == "The OAuth provider could not be reached. Try again later."
    assert_no_secrets(response)


def test_oidc_malformed_jwks_entries_are_ignored(oidc):
    oidc.published["keys"] = [None, "text", {"kty": "RSA"}, *oidc.published["keys"]]
    oidc.provider.server_metadata.pop("jwks")

    assert _login_status(oidc).status_code == 200
    assert oidc.provider.server_metadata["jwks"]["keys"] == oidc.published["keys"][3:]


@pytest.mark.parametrize(
    "provider_overrides, response_kind, message",
    [
        ({"scope": "email profile"}, "id_token", "The OAuth provider did not return a verified identity token."),
        (
            {"scope": "email profile"},
            "id_token_with_userinfo",
            "The OAuth provider did not return a verified identity token.",
        ),
        ({}, "no_access_token", "The OAuth provider did not return an access token."),
    ],
)
def test_oidc_rejects_unverifiable_provider_responses(monkeypatch, provider_overrides, response_kind, message):
    oidc = _make_oidc(monkeypatch, **provider_overrides)
    params = begin_login(oidc)
    token = oidc.token(params.get("nonce"))
    if response_kind == "id_token_with_userinfo":
        token["userinfo"] = {"sub": "forged", "preferred_username": "forged-user"}
    elif response_kind == "no_access_token":
        token.pop("access_token")
    oidc.exchange.return_value = token

    response = callback(oidc, {"provider": "local", "code": "synthetic-code", "state": params["state"]})

    assert response.status_code == 401
    assert response.json["api_error_message"] == message
    assert_no_secrets(response, "forged-user")


@pytest.mark.parametrize("missing", ["iss", "jwks_uri", "client_id"])
def test_oidc_missing_provider_configuration_is_a_server_error(monkeypatch, missing):
    oidc = _make_oidc(monkeypatch, **({"iss": None} if missing == "iss" else {}))
    params = begin_login(oidc)
    oidc.exchange.return_value = oidc.token(params["nonce"])
    if missing == "jwks_uri":
        oidc.provider.server_metadata.pop("jwks", None)
        oidc.provider.server_metadata.pop("jwks_uri", None)
    elif missing == "client_id":
        monkeypatch.setattr(oidc.provider, "client_id", None)

    response = callback(oidc, {"provider": "local", "code": "synthetic-code", "state": params["state"]})

    assert response.status_code == 500


def test_login_rejects_invalid_normalized_user_data(oidc):
    params = begin_login(oidc)
    oidc.exchange.return_value = oidc.token(params["nonce"])
    with pytest.raises(ValidationError) as validation_error:
        AuthUser.model_validate({})

    with patch.object(oauth_login.user_service, "parse_user_data", side_effect=validation_error.value):
        response = callback(oidc, {"provider": "local", "code": "synthetic-code", "state": params["state"]})

    assert response.status_code == 401
    assert response.json["api_error_message"] == "The OAuth provider returned invalid user information."


# --- Refresh-token grant -----------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "request_kwargs",
    [
        {"json": {"provider": "local", "refresh_token": "legacy-refresh"}},
        {"json": {"provider": "local", "code": "synthetic-code", "state": "forged"}},
        {"data": {"provider": "local", "refresh_token": "legacy-refresh"}},
        {"query_string": {"provider": "local"}},
    ],
)
def test_login_endpoint_rejects_post(oidc, request_kwargs):
    oidc.exchange.return_value = oidc.token()

    response = oidc.client.post(LOGIN, base_url=BASE_URL, **request_kwargs)

    assert response.status_code == 405
    assert not oidc.exchange.called
    assert_no_secrets(response, "legacy-refresh")


def test_refresh_endpoint_exchanges_refresh_token_and_validates_identity(oidc):
    oidc.exchange.return_value = oidc.token()

    response = refresh(oidc, {"provider": "local", "refresh_token": "refresh-credential"})

    assert response.status_code == 200
    assert response.json["api_response"]["user"]["uname"] == "local-user"
    oidc.exchange.assert_called_once()
    assert oidc.exchange.call_args.kwargs["grant_type"] == "refresh_token"
    assert oidc.exchange.call_args.kwargs["refresh_token"] == "refresh-credential"


@pytest.mark.parametrize("groups, status", [(["allowed"], 200), ([], 403)])
def test_non_openid_refresh_parses_userinfo(monkeypatch, groups, status):
    oidc = _make_oidc(monkeypatch, scope="email profile", required_groups=["allowed"])
    oidc.exchange.return_value = {
        "access_token": "synthetic-access",
        "userinfo": {"sub": "local-user", "preferred_username": "local-user", "groups": groups},
    }

    response = refresh(oidc, {"provider": "local", "refresh_token": "refresh-credential"})

    assert response.status_code == status
    if status == 200:
        assert response.json["api_response"]["user"]["uname"] == "local-user"
        assert response.json["api_response"]["user"]["groups"] == groups


@pytest.mark.parametrize(
    "case",
    [
        "bad_signature",
        "unknown_kid",
        "expired",
        "malformed",
        "wrong_issuer",
        "wrong_audience_with_matching_azp",
        "missing_id_token",
        "missing_id_token_with_userinfo",
    ],
)
def test_refresh_endpoint_rejects_invalid_identity_token(oidc, case):
    oidc.exchange.return_value = INVALID_ID_TOKENS[case](oidc, None)

    response = refresh(oidc, {"provider": "local", "refresh_token": "refresh-credential"})

    assert response.status_code == 401
    assert_no_secrets(response, "refresh-credential")


@pytest.mark.parametrize(
    "method, query, request_kwargs, status",
    [
        ("POST", "?provider=local&refresh_token=attacker-refresh", {}, 400),
        ("POST", "?nonce=untrusted", {"json": {"provider": "local", "refresh_token": "refresh-credential"}}, 400),
        ("POST", "", {"json": {"provider": "local"}}, 400),
        ("POST", "", {"json": {"provider": "local", "refresh_token": ""}}, 400),
        ("POST", "", {"json": {"provider": "local", "refresh_token": 123}}, 400),
        ("POST", "", {"json": {"provider": "local", "refresh_token": "x", "nonce": "n"}}, 400),
        ("POST", "", {"json": {"provider": "unknown", "refresh_token": "refresh-credential"}}, 400),
        ("POST", "", {"json": ["provider", "local"]}, 400),
        ("POST", "", {"data": {"provider": "local", "refresh_token": "attacker-refresh"}}, 400),
        ("GET", "?provider=local&refresh_token=attacker-refresh", {}, 405),
    ],
)
def test_refresh_endpoint_strictly_validates_input(oidc, method, query, request_kwargs, status):
    oidc.exchange.return_value = oidc.token()

    response = oidc.client.open(f"{REFRESH}{query}", method=method, base_url=BASE_URL, **request_kwargs)

    assert response.status_code == status
    assert not oidc.exchange.called


def test_parse_user_data_allows_identity_without_email():
    app = Flask(__name__)
    oauth = Mock()
    oauth.create_client.return_value = Mock()
    app.extensions["authlib.integrations.flask_client"] = oauth
    provider_config = SimpleNamespace(required_groups=[], classification_map={})
    normalized_user = {
        "access": True,
        "uname": "analyst",
        "name": "Analyst",
        "email": None,
        "classification": "TLP:CLEAR",
        "groups": [],
        "roles": {UserRole.USER},
        "avatar": None,
    }

    with (
        app.test_request_context("/"),
        patch.object(config.auth.oauth, "providers", {"keycloak": provider_config}),
        patch.object(user_service, "parse_profile", return_value=normalized_user),
    ):
        result = user_service.parse_user_data({"userinfo": {}}, "keycloak")

    assert result.uname == "analyst"
    assert result.email is None


@pytest.mark.parametrize("name", ["test-key", "missing-key"])
def test_validate_apikey_rejects_wrong_secret_and_unknown_name_identically(name):
    app = Flask(__name__)
    auth_config = SimpleNamespace(
        allow_apikeys=True,
        apikeys={"test-key": APIKeyConf(secret="expected-secret")},
        apikey_lockout=APIKeyLockout(enabled=False),
    )

    with (
        app.test_request_context(headers={"X-USERID": "analyst", "X-CLASSIFICATION": "TLP:CLEAR"}),
        patch.object(config, "auth", auth_config),
        patch("clue.services.auth_service.hmac.compare_digest", return_value=False) as compare_digest,
        pytest.raises(AccessDeniedException, match="^Invalid API key$"),
    ):
        auth_service.validate_apikey(name, "provided-secret")

    compare_digest.assert_called_once()
    assert compare_digest.call_args.args[1] == b"provided-secret"


@pytest.mark.parametrize(
    "trusted_proxies,forwarded_for,expected_ip",
    [
        ([], "203.0.113.9", "10.1.1.1"),
        (["10.0.0.0/8"], "203.0.113.9, 198.51.100.7", "198.51.100.7"),
        (["10.0.0.0/8", "198.51.100.0/24"], "203.0.113.9, 198.51.100.7", "203.0.113.9"),
        (["192.0.2.0/24"], "203.0.113.9", "10.1.1.1"),
        (["10.0.0.0/8"], "not-an-ip", "10.1.1.1"),
    ],
)
def test_get_client_ip_only_trusts_forwarded_entries_from_trusted_proxies(trusted_proxies, forwarded_for, expected_ip):
    auth_config = SimpleNamespace(apikey_lockout=APIKeyLockout(trusted_proxies=trusted_proxies))

    with (
        Flask(__name__).test_request_context(
            headers={"X-Forwarded-For": forwarded_for}, environ_base={"REMOTE_ADDR": "10.1.1.1"}
        ),
        patch.object(config, "auth", auth_config),
    ):
        assert auth_service._get_client_ip() == expected_ip


def test_validate_apikey_adds_user_role_to_admin_key():
    app = Flask(__name__)
    auth_config = SimpleNamespace(
        allow_apikeys=True,
        apikeys={"admin-key": APIKeyConf(secret="expected-secret", roles={UserRole.ADMIN})},
        apikey_lockout=APIKeyLockout(enabled=False),
    )

    with (
        app.test_request_context(
            headers={
                "X-USERID": "administrator",
                "X-CLASSIFICATION": "TLP:CLEAR",
            }
        ),
        patch.object(config, "auth", auth_config),
    ):
        result = auth_service.validate_apikey("admin-key", "expected-secret")

    assert result.user.roles == {UserRole.USER, UserRole.ADMIN}


@pytest.fixture
def apikey_lockout(redis_connection):
    key_name = f"test-key-{uuid.uuid4()}"
    auth_config = SimpleNamespace(
        allow_apikeys=True,
        apikeys={key_name: APIKeyConf(secret="expected-secret")},
        apikey_lockout=APIKeyLockout(
            max_failures_per_ip=3, window_seconds=60, max_lockout_seconds=300, trusted_proxies=["127.0.0.1/32"]
        ),
    )
    used_keys: set[str] = set()
    get_keys = auth_service._APIKEY_LOCKOUT.keys

    def _track_keys(identifier: str) -> list[str]:
        keys = get_keys(identifier)
        used_keys.update(keys)
        return keys

    with (
        patch.object(config, "auth", auth_config),
        patch.object(auth_service._APIKEY_LOCKOUT, "keys", side_effect=_track_keys),
    ):
        yield SimpleNamespace(redis=redis_connection, key_name=key_name)

    if used_keys:
        redis_connection.delete(*used_keys)


def _attempt_apikey(name: str, secret: str, forwarded_for: str):
    with Flask(__name__).test_request_context(
        headers={"X-USERID": "analyst", "X-CLASSIFICATION": "TLP:CLEAR", "X-Forwarded-For": forwarded_for},
        environ_base={"REMOTE_ADDR": "127.0.0.1"},
    ):
        return auth_service.validate_apikey(name, secret)


def _lockout_state(lockout, client_ip: str) -> SimpleNamespace:
    lockout_key, failures_key, history_key = auth_service._APIKEY_LOCKOUT.keys(client_ip)
    return SimpleNamespace(
        lockout_key=lockout_key,
        lockout_ttl=lockout.redis.ttl(lockout_key),
        failures=int(lockout.redis.get(failures_key) or 0),
        history_key=history_key,
        history_ttl=lockout.redis.ttl(history_key),
        lockouts=int(lockout.redis.get(history_key) or 0),
    )


def _unique_ip() -> str:
    return f"10.{uuid.uuid4().int % 250}.{uuid.uuid4().int % 250}.{uuid.uuid4().int % 250}"


def _guess() -> str:
    return f"guess-{uuid.uuid4()}"


def _fail_until_locked_out(client_ip: str, prefix: str = "") -> None:
    for _ in range(3):
        with pytest.raises(AccessDeniedException, match="^Invalid API key$"):
            _attempt_apikey(_guess(), "wrong", f"{prefix}{client_ip}")


def test_validate_apikey_locks_out_client_ip_even_with_spoofed_forwarded_for(apikey_lockout):
    client_ip = _unique_ip()
    _fail_until_locked_out(client_ip, prefix="203.0.113.1, ")

    with pytest.raises(TooManyRequestsException):
        _attempt_apikey(apikey_lockout.key_name, "expected-secret", f"198.51.100.1, {client_ip}")
    assert _attempt_apikey(apikey_lockout.key_name, "expected-secret", _unique_ip()).user.uname == "analyst"


def test_validate_apikey_attempts_while_locked_out_are_not_counted_whatever_the_secret(apikey_lockout):
    client_ip = _unique_ip()
    _fail_until_locked_out(client_ip)
    before = _lockout_state(apikey_lockout, client_ip)
    apikey_lockout.redis.expire(before.lockout_key, 5)

    for secret in ["wrong", "expected-secret"] * 5:
        with pytest.raises(TooManyRequestsException):
            _attempt_apikey(apikey_lockout.key_name, secret, client_ip)

    after = _lockout_state(apikey_lockout, client_ip)
    assert 58 <= before.lockout_ttl <= 60
    assert after.lockout_ttl <= 5
    assert after.failures == 0


def test_validate_apikey_repeated_lockouts_back_off_exponentially_up_to_cap(apikey_lockout):
    client_ip = _unique_ip()
    for expected_ttl in [60, 120, 240, 300, 300]:
        _fail_until_locked_out(client_ip)
        state = _lockout_state(apikey_lockout, client_ip)
        assert expected_ttl - 2 <= state.lockout_ttl <= expected_ttl
        apikey_lockout.redis.delete(state.lockout_key)


def test_validate_APIKEY_LOCKOUT_history_expires_and_resets_backoff(apikey_lockout):
    client_ip = _unique_ip()
    _fail_until_locked_out(client_ip)
    first = _lockout_state(apikey_lockout, client_ip)
    assert 58 <= first.lockout_ttl <= 60
    assert 358 <= first.history_ttl <= 360
    assert first.lockouts == 1

    apikey_lockout.redis.expireat(first.lockout_key, 0)
    assert apikey_lockout.redis.get(first.history_key) is not None
    _fail_until_locked_out(client_ip)
    second = _lockout_state(apikey_lockout, client_ip)
    assert 118 <= second.lockout_ttl <= 120
    assert 418 <= second.history_ttl <= 420
    assert second.lockouts == 2

    apikey_lockout.redis.expireat(second.lockout_key, 0)
    apikey_lockout.redis.expireat(second.history_key, 0)
    assert apikey_lockout.redis.get(second.history_key) is None
    _fail_until_locked_out(client_ip)
    reset = _lockout_state(apikey_lockout, client_ip)
    assert 58 <= reset.lockout_ttl <= 60
    assert 358 <= reset.history_ttl <= 360
    assert reset.lockouts == 1


def test_validate_apikey_failures_from_many_clients_cannot_lock_out_a_key_name(apikey_lockout):
    name = apikey_lockout.key_name
    for _ in range(10):
        client_ip = _unique_ip()
        for _ in range(2):
            with pytest.raises(AccessDeniedException):
                _attempt_apikey(name, "wrong", client_ip)

    assert _attempt_apikey(name, "expected-secret", _unique_ip()).user.uname == "analyst"


def test_api_login_returns_429_when_apikey_is_locked_out(apikey_lockout):
    @api_login(audit=False)
    def endpoint(**kwargs):
        return kwargs["user"]

    client_ip = _unique_ip()
    authorization = "Basic " + base64.b64encode(f"{apikey_lockout.key_name}:wrong".encode()).decode()
    statuses = []
    for _ in range(4):
        with Flask(__name__).test_request_context(
            headers={"Authorization": authorization, "X-Forwarded-For": client_ip},
            environ_base={"REMOTE_ADDR": "127.0.0.1"},
        ):
            statuses.append(endpoint().status_code)

    assert statuses == [403, 403, 403, 429]


def test_basic_auth_rejects_credentials_without_separator():
    with pytest.raises(InvalidDataException, match="key_name:key_secret"):
        auth_service.basic_auth("malformed", is_base64=False)


def test_check_obo_fails_closed_when_service_account_token_is_unavailable():
    source = ExternalSource(name="test", url="http://plugin/", obo_target="test-service")

    with patch.object(auth_service.jwt_service, "fetch_sa_token", return_value=None):
        access_token, error = auth_service.check_obo(source, "api-key-credentials", "analyst")

    assert access_token is None
    assert error == "Valid access token not provided."


def test_check_obo_accepts_token_already_scoped_for_target():
    source = ExternalSource(name="test", url="http://plugin/", obo_target="test-service")
    obo_targets = {"test-service": SimpleNamespace(scope="target-service/read")}

    with (
        patch.object(config.api, "obo_targets", obo_targets),
        patch.object(auth_service.jwt_service, "extract_audience", return_value=["target-service"]),
        patch.object(auth_service.jwt_service, "get_provider", return_value="provider"),
        patch.object(auth_service.jwt_service, "get_audience", return_value="clue-audience"),
    ):
        access_token, error = auth_service.check_obo(source, "header.payload.signature", "analyst")

    assert access_token is None
    assert error is None


@pytest.mark.parametrize("failed,expected_calls", [(True, 1), (False, 2)])
def test_lockout_only_retries_checks_that_do_not_count_a_failure(failed, expected_calls):
    client = Mock()
    script = client.register_script.return_value
    script.side_effect = [redis.ConnectionError(), 0]
    lockout = Lockout("test", redis=client)

    if failed:
        with pytest.raises(redis.ConnectionError):
            lockout.check("203.0.113.9", failed=True, max_failures=3, window_seconds=60, max_lockout_seconds=300)
    else:
        assert not lockout.check(
            "203.0.113.9", failed=False, max_failures=3, window_seconds=60, max_lockout_seconds=300
        )

    assert script.call_count == expected_calls
