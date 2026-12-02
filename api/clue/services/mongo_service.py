from dotenv import load_dotenv

load_dotenv()

import json
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any

from flask import Response
from pymongo import ASCENDING, DESCENDING, MongoClient
from pymongo.collection import Collection
from pymongo.errors import ConnectionFailure
from redis.client import PubSub

from clue.common.exceptions import ClueRuntimeError, ClueValueError
from clue.common.logging import get_logger
from clue.config import config, get_redis
from clue.models.config import ExternalSource
from clue.models.schema import get_bson_schema
from clue.models.selector import Selector
from clue.models.sync import ChangeRow, Checkpoint, PublishEvent, SelectorDocument, generate_updated_at

logger = get_logger(__file__)


def _to_mongo_doc(obj: Any) -> Any:
    """Prepare a Pydantic model_dump(mode='python') value for MongoDB storage.

    Keeps datetime objects intact so pymongo encodes them as BSON dates (required
    by the collection's $jsonSchema validator). Converts any remaining non-primitive
    types (e.g. pydantic Url objects) to their string representation.
    """
    if isinstance(obj, dict):
        return {k: _to_mongo_doc(v) for k, v in obj.items()}
    if isinstance(obj, list):
        return [_to_mongo_doc(v) for v in obj]
    if isinstance(obj, datetime):
        return obj
    if not isinstance(obj, (str, int, float, bool, type(None))):
        return str(obj)
    return obj


MONGO_CLIENT: MongoClient | None = None
ALLOWED_COLLECTIONS: frozenset[str] = frozenset(["selectors"])
INITIALIZED_COLLECTIONS: set[str] = set()

REDIS_EVENT_ID_KEY = "clue:event_id"
_CONNECT_BACKOFF_BASE = 0.5  # seconds; delay = base * 2^attempt
_EXPIRY_BATCH_SIZE = 250


def _get_event_id() -> int:
    """Return a monotonically increasing event ID backed by Redis INCR.

    Using Redis ensures the counter is shared across all Flask workers and pods.

    Returns:
        int: A unique, monotonically increasing event ID.
    """
    return int(get_redis().incr(REDIS_EVENT_ID_KEY))


def _connect() -> MongoClient:
    """Return a live MongoClient, creating or replacing it as needed.

    On the first call, or after a failed ping, creates a new MongoClient and
    retries up to _CONNECT_MAX_ATTEMPTS times with exponential backoff.

    Raises:
        ClueRuntimeError: If the connection cannot be established after all retries.
    """
    global MONGO_CLIENT

    max_retries = config.core.mongodb.max_retries

    last_exc: Exception | None = None
    for attempt in range(max_retries + 1):
        if MONGO_CLIENT is None or attempt > 0:
            MONGO_CLIENT = MongoClient(**config.core.mongodb.connection())  # type: ignore

        try:
            MONGO_CLIENT.admin.command("ping")
            return MONGO_CLIENT
        except ConnectionFailure as e:
            last_exc = e
            if attempt < max_retries:
                delay = _CONNECT_BACKOFF_BASE * (2**attempt)
                logger.warning(
                    "MongoDB connection failed (attempt %s/%s), retrying in %.1fs...",
                    attempt + 1,
                    max_retries + 1,
                    delay,
                )
                time.sleep(delay)

    raise ClueRuntimeError("Failed to connect to MongoDB after all retries.") from last_exc


def _get_collection(user: str, collection: str) -> Collection[dict[str, Any]]:
    """Get or create a MongoDB collection for the specified user.

    Args:
        user (str): The username to use as the first portion of the collection name.
        collection (str): The collection type name (e.g., "selectors") to use as the second portion of the
             collection name.

    Returns:
        Collection: The MongoDB collection for the user.

    Raises:
        ClueValueError: If the collection name is not in ALLOWED_COLLECTIONS.
        ClueRuntimeError: If no MongoDB host is specified in the configuration, or if
            reconnection after a lost connection fails.
    """
    if collection not in ALLOWED_COLLECTIONS:
        raise ClueValueError(f"Unknown collection: {collection}")

    if not config.ui.replication:
        logger.warning("Replication is not enabled - why is mongodb being initialized?")

    if not config.core.mongodb.host:
        raise ClueRuntimeError("No mongodb host specified.")

    client = _connect()

    collection_name = f"{user}-{collection}"

    database = client[config.core.mongodb.database]
    if collection_name not in INITIALIZED_COLLECTIONS:
        if collection_name not in database.list_collection_names():
            database.create_collection(collection_name, validator=get_bson_schema(SelectorDocument))

            # indexes to help speed up rxdb-related pulls.
            database[collection_name].create_index([("updated_at", DESCENDING)], name="rxdb::updated_at")
            database[collection_name].create_index(
                [("updated_at", DESCENDING), ("id", ASCENDING)], name="rxdb::updated_at+id"
            )

        database[collection_name].create_index([("_deleted", ASCENDING), ("expiry", ASCENDING)], name="expiry")
        database[collection_name].create_index(
            [("_expiry_notification_pending", ASCENDING)],
            name="expiry::pending",
            partialFilterExpression={"_expiry_notification_pending": True},
        )
        INITIALIZED_COLLECTIONS.add(collection_name)

    return database[collection_name]


def build_pubsub() -> PubSub:
    """Build and return a Redis PubSub client.

    Returns:
        PubSub: A Redis PubSub client instance.
    """
    client = get_redis()
    return client.pubsub()


def event_stream(user: str, collection: str) -> Response:
    """Stream selector events for a user via Server-Sent Events.

    Args:
        user (str): The username to stream events for.
        collection (str): The collection to stream events for.

    Returns:
        Response: A Flask response with text/event-stream mimetype for SSE.

    Raises:
        ClueValueError: If the collection name is not in ALLOWED_COLLECTIONS.
    """
    if collection not in ALLOWED_COLLECTIONS:
        raise ClueValueError(f"Unknown collection: {collection}")

    pubsub = build_pubsub()
    pubsub.subscribe(f"{user}-{collection}")

    def stream():
        try:
            for message in pubsub.listen():
                if message["type"] != "message":
                    continue

                event_id = _get_event_id()
                event = {"id": event_id, **json.loads(message["data"].decode())}

                logger.info("Writing event (id:%s)", event_id)
                yield json.dumps(event) + "\n"
        finally:
            pubsub.close()

    return Response(stream(), mimetype="text/event-stream")


def push(user: str, collection: str, change_rows: list[ChangeRow]) -> list[SelectorDocument]:
    """Push change rows to the MongoDB collection and return conflicts.

    Args:
        user (str): The username to use as the collection name.
        change_rows (list[ChangeRow]): List of change rows to push to the collection.

    Returns:
        list[SelectorDocument]: List of conflicting documents encountered during the push.
    """
    logger.debug(
        "Pushing records from mongodb for user %s to collection %s (%s records)",
        user,
        collection,
        len(change_rows),
    )
    conflicts: list[SelectorDocument] = []
    event = PublishEvent()

    user_collection = _get_collection(user, collection)

    with _collection_lock(user, collection, user_collection) as lock:
        with user_collection.database.client.start_session() as session:
            with session.start_transaction():
                try:
                    latest = user_collection.find_one({}, sort=[("updated_at", DESCENDING)], session=session)
                    latest_updated_at = (latest or {}).get("updated_at", 0)
                    for row in change_rows:
                        lock.extend(300, replace_ttl=True)
                        existing_record = user_collection.find_one({"id": row.new_document_state.id}, session=session)

                        existing_selector: SelectorDocument | None = None
                        if existing_record:
                            existing_selector = SelectorDocument.model_validate(existing_record)

                            if not row.assumed_master_state:
                                conflicts.append(existing_selector)
                                continue
                            elif (
                                row.assumed_master_state
                                and existing_selector.updated_at != row.assumed_master_state.updated_at
                            ):
                                conflicts.append(existing_selector)
                                continue

                        document = row.new_document_state
                        if config.ui.replication and document.updated_at <= latest_updated_at:
                            document = document.model_copy(update={"updated_at": latest_updated_at + 1})
                            # RxDB must learn the server-assigned state before its next push.
                            conflicts.append(document)
                        latest_updated_at = document.updated_at
                        data = _to_mongo_doc(document.model_dump(mode="python", by_alias=True))
                        user_collection.replace_one({"id": document.id}, data, upsert=True, session=session)
                        event.documents.append(document)
                        event.checkpoint = Checkpoint(id=document.id, updated_at=document.updated_at)
                except Exception:
                    logger.exception("Exception on push transaction to %s-%s", user, collection)
                    session.abort_transaction()
                    raise

        if len(event.documents) > 0:
            logger.info("Publishing event")
            get_redis().publish(f"{user}-{collection}", event.model_dump_json(by_alias=True, exclude_none=True))

    if len(conflicts) > 0:
        logger.info("Returning %s conflicts", len(conflicts))

    return conflicts


@contextmanager
def _collection_lock(
    user: str,
    collection: str,
    user_collection: Collection[dict[str, Any]],
    *,
    flush_pending: bool = True,
):
    """Serialize collection mutations/sweeps and optionally retry pending expiry notifications first."""
    with get_redis().lock(f"clue:expiry:{user}-{collection}", timeout=300, blocking_timeout=30) as lock:
        if flush_pending:
            _flush_pending_expiry_notifications(user, collection, user_collection, lock, raise_on_error=True)
        yield lock


def _next_updated_at(user_collection: Collection[dict[str, Any]]) -> int:
    """Return a monotonic updated_at strictly greater than any existing document."""
    latest = user_collection.find_one({}, sort=[("updated_at", DESCENDING)])
    return max(generate_updated_at(), (latest or {}).get("updated_at", 0) + 1)


def _expire_collection(user: str, collection: str, user_collection: Collection[dict[str, Any]]) -> None:
    """Tombstone expired documents and publish pending resync notifications in checkpoint order."""
    with _collection_lock(user, collection, user_collection, flush_pending=False) as lock:
        updated_at = _next_updated_at(user_collection)
        now = datetime.now(timezone.utc)
        user_collection.update_many(
            {"_deleted": False, "expiry": {"$lte": now}},
            {"$set": {"_deleted": True, "updated_at": updated_at, "_expiry_notification_pending": True}},
        )
        _flush_pending_expiry_notifications(user, collection, user_collection, lock, raise_on_error=False)


def _flush_pending_expiry_notifications(
    user: str,
    collection: str,
    user_collection: Collection[dict[str, Any]],
    lock: Any,
    *,
    raise_on_error: bool,
) -> None:
    """Publish pending tombstone resync notifications in bounded checkpoint-ordered batches."""
    while records := (
        user_collection.find({"_expiry_notification_pending": True})
        .sort([("updated_at", ASCENDING), ("id", ASCENDING)])
        .limit(_EXPIRY_BATCH_SIZE)
        .to_list()
    ):
        lock.extend(300, replace_ttl=True)
        documents = [SelectorDocument.model_validate(record) for record in records]
        last_doc = documents[-1]
        event = PublishEvent(
            documents=documents,
            checkpoint=Checkpoint(id=last_doc.id, updated_at=last_doc.updated_at),
        )
        payload = {**event.model_dump(mode="json", by_alias=True, exclude_none=True), "resync": True}
        try:
            get_redis().publish(f"{user}-{collection}", json.dumps(payload))
        except Exception:
            if raise_on_error:
                raise
            logger.exception("Failed to publish expiry notification for %s-%s", user, collection)
            return

        user_collection.update_many(
            {
                "_id": {"$in": [record["_id"] for record in records]},
                "_expiry_notification_pending": True,
            },
            {"$unset": {"_expiry_notification_pending": ""}},
        )


def expire_documents() -> None:
    """Sweep replicated collections, including those without a connected client."""
    if not config.ui.replication:
        return

    database = _connect()[config.core.mongodb.database]
    for name in database.list_collection_names():
        for collection in ALLOWED_COLLECTIONS:
            suffix = f"-{collection}"
            if name.endswith(suffix) and len(name) > len(suffix):
                try:
                    user = name[: -len(suffix)]
                    _expire_collection(user, collection, _get_collection(user, collection))
                except Exception:
                    logger.exception("Failed to expire documents in %s", name)


def pull(user: str, collection: str, id: str | None, updated_at: int, batch_size: int, omit_deleted: bool = False):
    """Pull records from MongoDB collection using checkpoint-based pagination.

    Retrieves a batch of records from a user's MongoDB collection, starting from
    a checkpoint defined by the last updated_at timestamp and id. Records are
    sorted by updated_at and id to ensure consistent pagination across requests.

    Args:
        user (str): The username to identify the MongoDB collection.
        collection (str): The collection name within the user's database.
        id (str | None): The record id portion of the checkpoint for pagination.
        updated_at (int): The last updated timestamp of the checkpoint.
        batch_size (int): The maximum number of records to return.
        omit_deleted (bool, optional): If True, exclude deleted records from results. Defaults to False.

    Returns:
        list[SelectorDocument]: A list of validated SelectorDocument models retrieved from MongoDB,
            ordered by updated_at and id, limited to batch_size records.
    """
    logger.info(
        "Pulling records from mongodb for user %s in collection %s (checkpoint: id=%s, updated_at=%s) limit %s",
        user,
        collection,
        id,
        updated_at,
        batch_size,
    )

    query: dict[str, list | bool] = {
        "$or": [
            {
                "updated_at": {"$gt": updated_at},
            },
            {"updated_at": updated_at, "id": {"$gt": id}},
        ]
    }

    if omit_deleted:
        query["_deleted"] = False

    user_collection = _get_collection(user, collection)
    if config.ui.replication:
        _expire_collection(user, collection, user_collection)

    query_result = (
        user_collection.find(query).sort([("updated_at", ASCENDING), ("id", ASCENDING)]).limit(batch_size).to_list()
    )

    models: list[SelectorDocument] = [SelectorDocument.model_validate(record) for record in query_result]

    logger.info("Returning %s documents", len(models))

    return models


def existing_results(
    user: str, collection: str, selectors: list[Selector], external_sources: list[ExternalSource]
) -> dict[str, list[dict[str, str]]]:
    """Check if documents matching the specified selectors and sources exist in the user's collection.

    Args:
        user (str): The username to use as the collection name.
        collection (str): The collection name within the user's database.
        selectors (list[Selector]): List of selectors (type/value pairs) to search for.
        external_sources (list[ExternalSource]): List of external sources to filter by.

    Returns:
        dict: A dictionary mapping source names to lists of matching records (type/value pairs).
    """
    if not config.ui.replication:
        return {}

    try:
        sources = [source.name for source in external_sources]
        selector_pairs = [{"type": selector.type, "value": selector.value} for selector in selectors]

        raw_result = (
            _get_collection(user, collection)
            .aggregate(
                [
                    {
                        "$match": {
                            "source": {"$in": sources},
                            "_deleted": False,
                            "error": None,
                            "$and": [
                                {"$or": selector_pairs},
                                # Only records with no expiry, or one that hasn't passed yet, count as "existing".
                                {"$or": [{"expiry": None}, {"expiry": {"$gt": datetime.now(timezone.utc)}}]},
                            ],
                        }
                    },
                    {"$group": {"_id": "$source", "records": {"$push": {"type": "$type", "value": "$value"}}}},
                ]
            )
            .to_list()
        )

        return {entry["_id"]: entry["records"] for entry in raw_result}
    except ClueRuntimeError:
        # ClueRuntimeError if mongodb isn't functional - we'll silently fail so enrichment can continue
        return {}


def invalidate_existing(
    user: str, collection: str, selectors: list[Selector], external_sources: list[ExternalSource]
) -> None:
    """Mark cached documents matching the given selectors/sources as deleted.

    Used when a caller requests `no_cache`, so the stale cached results don't stick around
    (as duplicates) once the freshly queried results are replicated back into the collection.

    Args:
        user (str): The username to use as the collection name.
        collection (str): The collection name within the user's database.
        selectors (list[Selector]): List of selectors (type/value pairs) to invalidate.
        external_sources (list[ExternalSource]): List of external sources to filter by.
    """
    if not config.ui.replication:
        return

    try:
        sources = [source.name for source in external_sources]
        selector_pairs = [{"type": selector.type, "value": selector.value} for selector in selectors]
        user_collection = _get_collection(user, collection)

        with _collection_lock(user, collection, user_collection, flush_pending=False):
            updated_at = _next_updated_at(user_collection)
            user_collection.update_many(
                {
                    "source": {"$in": sources},
                    "_deleted": False,
                    "$or": selector_pairs,
                },
                {"$set": {"_deleted": True, "updated_at": updated_at, "_expiry_notification_pending": True}},
            )
    except ClueRuntimeError:
        # ClueRuntimeError if mongodb isn't functional - we'll silently fail so enrichment can continue
        pass
