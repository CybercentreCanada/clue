"""Integration tests for clue.services.mongo_service.

These tests run against real MongoDB and Redis instances (via the dev docker-compose
stack). Tests are automatically skipped when those services are unavailable.
"""

import json
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

import pytest
from pymongo import MongoClient
from pymongo.errors import ConnectionFailure

import clue.services.mongo_service as mongo_service
from clue.common.exceptions import ClueRuntimeError, ClueValueError
from clue.config import config, get_redis
from clue.models.config import ExternalSource
from clue.models.selector import Selector
from clue.models.sync import ChangeRow, SelectorDocument

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _make_doc(**kwargs) -> SelectorDocument:
    defaults: dict = {"type": "ipv4", "value": "1.2.3.4", "source": "test"}
    defaults.update(kwargs)
    return SelectorDocument(**defaults)


def _make_row(new_doc: SelectorDocument | None = None, assumed: SelectorDocument | None = None) -> ChangeRow:
    return ChangeRow.model_construct(
        new_document_state=new_doc or _make_doc(),
        assumed_master_state=assumed,
    )


# ---------------------------------------------------------------------------
# Session-scoped connectivity fixtures
# ---------------------------------------------------------------------------


@pytest.fixture(scope="session")
def mongo_client():
    """Real MongoClient. Skips the entire session if MongoDB is unavailable."""
    try:
        client = MongoClient(
            config.core.mongodb.host,
            config.core.mongodb.port,
            serverSelectionTimeoutMS=3000,
        )
        client.admin.command("ping")
        yield client
    except Exception:
        pytest.skip("MongoDB is not available for integration tests.")


@pytest.fixture(scope="session")
def live_redis():
    """Real Redis client. Skips if unavailable."""
    try:
        r = get_redis()
        r.ping()
        return r
    except Exception:
        pytest.skip("Redis is not available for integration tests.")


# ---------------------------------------------------------------------------
# Per-test fixtures
# ---------------------------------------------------------------------------


@pytest.fixture
def test_user(mongo_client):
    """Unique per-test username with automatic MongoDB collection cleanup."""
    user = f"test_{uuid.uuid4().hex}"
    yield user
    db = mongo_client[config.core.mongodb.database]
    for name in list(db.list_collection_names()):
        if name.startswith(f"{user}-"):
            db.drop_collection(name)
    mongo_service.INITIALIZED_COLLECTIONS.discard(f"{user}-selectors")


@pytest.fixture(autouse=True)
def reset_mongo_client():
    """Save and restore MONGO_CLIENT around each test."""
    original = mongo_service.MONGO_CLIENT
    yield
    mongo_service.MONGO_CLIENT = original


# ---------------------------------------------------------------------------
# _get_event_id
# ---------------------------------------------------------------------------


class TestGetEventId:
    def test_returns_integer(self, live_redis):
        result = mongo_service._get_event_id()
        assert isinstance(result, int)

    def test_increments_on_each_call(self, live_redis):
        a = mongo_service._get_event_id()
        b = mongo_service._get_event_id()
        c = mongo_service._get_event_id()
        assert b == a + 1
        assert c == b + 1


# ---------------------------------------------------------------------------
# _connect
# ---------------------------------------------------------------------------


class TestConnect:
    def test_connects_and_returns_live_client(self, mongo_client):
        mongo_service.MONGO_CLIENT = None
        client = mongo_service._connect()
        client.admin.command("ping")  # verifies the connection is live

    def test_reuses_existing_healthy_client(self, mongo_client):
        mongo_service.MONGO_CLIENT = None
        first = mongo_service._connect()
        second = mongo_service._connect()
        assert first is second

    def test_raises_after_all_retries_when_host_is_unreachable(self):
        mongo_service.MONGO_CLIENT = None
        # Patch only the config values that control the connection target/retries.
        with (
            patch.object(config.core.mongodb, "host", "192.0.2.1"),  # TEST-NET, guaranteed unreachable
            patch.object(config.core.mongodb, "max_retries", 0),
            patch.object(config.core.mongodb, "connect_timeout", 100),
            patch.object(config.core.mongodb, "server_selection_timeout", 100),
        ):
            with pytest.raises(ClueRuntimeError, match="Failed to connect to MongoDB") as exc_info:
                mongo_service._connect()

        assert isinstance(exc_info.value.__cause__, ConnectionFailure)


# ---------------------------------------------------------------------------
# _get_collection
# ---------------------------------------------------------------------------


class TestGetCollection:
    def test_raises_for_unknown_collection(self):
        with pytest.raises(ClueValueError, match="Unknown collection"):
            mongo_service._get_collection("user1", "not_a_real_collection")

    def test_raises_when_no_mongodb_host_configured(self):
        with patch.object(config.core.mongodb, "host", ""):
            with pytest.raises(ClueRuntimeError, match="No mongodb host"):
                mongo_service._get_collection("user1", "selectors")

    def test_creates_collection_with_indexes_on_first_call(self, test_user, mongo_client):
        col = mongo_service._get_collection(test_user, "selectors")
        db = mongo_client[config.core.mongodb.database]
        assert f"{test_user}-selectors" in db.list_collection_names()
        index_names = list(col.index_information().keys())
        assert any("updated_at" in n for n in index_names)

    def test_adds_collection_to_initialized_set(self, test_user):
        mongo_service._get_collection(test_user, "selectors")
        assert f"{test_user}-selectors" in mongo_service.INITIALIZED_COLLECTIONS

    def test_returns_collection_with_expected_name(self, test_user):
        col = mongo_service._get_collection(test_user, "selectors")
        assert col.name == f"{test_user}-selectors"

    def test_skips_recreation_for_already_initialized_collection(self, test_user, mongo_client):
        mongo_service._get_collection(test_user, "selectors")
        db = mongo_client[config.core.mongodb.database]
        names_before = set(db.list_collection_names())
        mongo_service._get_collection(test_user, "selectors")
        names_after = set(db.list_collection_names())
        assert names_before == names_after


# ---------------------------------------------------------------------------
# build_pubsub
# ---------------------------------------------------------------------------


class TestBuildPubsub:
    def test_returns_usable_pubsub(self, live_redis):
        pubsub = mongo_service.build_pubsub()
        try:
            pubsub.subscribe("test-channel")
            assert len(pubsub.channels) == 1
        finally:
            pubsub.close()


# ---------------------------------------------------------------------------
# event_stream
# ---------------------------------------------------------------------------


class TestEventStream:
    def test_raises_for_unknown_collection(self):
        with pytest.raises(ClueValueError, match="Unknown collection"):
            mongo_service.event_stream("user1", "not_a_collection")

    def test_returns_text_event_stream_response(self, live_redis):
        user = f"test_{uuid.uuid4().hex}"
        response = mongo_service.event_stream(user, "selectors")
        response.response.close()
        assert response.content_type.startswith("text/event-stream")

    def test_subscribes_to_correct_channel(self, live_redis):
        user = f"test_{uuid.uuid4().hex}"
        # Capture the real pubsub created internally so we can inspect it.
        captured: list = []
        original_build = mongo_service.build_pubsub

        def capturing():
            ps = original_build()
            captured.append(ps)
            return ps

        with patch("clue.services.mongo_service.build_pubsub", side_effect=capturing):
            response = mongo_service.event_stream(user, "selectors")

        assert len(captured) == 1
        assert f"{user}-selectors".encode() in captured[0].channels
        response.response.close()

    def test_streams_published_message_as_json_event(self, live_redis):
        user = f"test_{uuid.uuid4().hex}"
        payload = {"documents": [], "checkpoint": None}

        # event_stream subscribes synchronously before returning, so publishing
        # after the call but before consuming the generator is safe.
        response = mongo_service.event_stream(user, "selectors")
        gen = response.response

        def delayed_publish():
            time.sleep(0.1)
            live_redis.publish(f"{user}-selectors", json.dumps(payload))

        t = threading.Thread(target=delayed_publish, daemon=True)
        t.start()

        # next(gen) blocks until the message arrives; the subscribe confirmation
        # is filtered out internally, so the first yielded chunk is our message.
        chunk = next(gen)
        gen.close()  # triggers finally: pubsub.close()
        t.join()

        event = json.loads(chunk)
        assert "id" in event
        assert "documents" in event

    def test_closes_pubsub_on_generator_close(self, live_redis):
        user = f"test_{uuid.uuid4().hex}"
        payload = {"documents": [], "checkpoint": None}
        captured: list = []
        original_build = mongo_service.build_pubsub

        def capturing():
            ps = original_build()
            captured.append(ps)
            return ps

        with patch("clue.services.mongo_service.build_pubsub", side_effect=capturing):
            response = mongo_service.event_stream(user, "selectors")
            gen = response.response

            def delayed_publish():
                time.sleep(0.1)
                live_redis.publish(f"{user}-selectors", json.dumps(payload))

            t = threading.Thread(target=delayed_publish, daemon=True)
            t.start()
            next(gen)
            gen.close()
            t.join()

        # After close(), the pubsub connection is released back to the pool.
        assert captured[0].connection is None


# ---------------------------------------------------------------------------
# push
# ---------------------------------------------------------------------------


class TestPush:
    def test_inserts_new_document_returns_no_conflicts(self, test_user, live_redis):
        doc = _make_doc()
        conflicts = mongo_service.push(test_user, "selectors", [_make_row(new_doc=doc)])
        assert conflicts == []
        results = mongo_service.pull(test_user, "selectors", id=None, updated_at=0, batch_size=100)
        assert any(r.id == doc.id for r in results)

    def test_conflict_when_record_exists_without_assumed_state(self, test_user, live_redis):
        doc = _make_doc(id="conflict-id")
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=doc)])
        conflicts = mongo_service.push(test_user, "selectors", [_make_row(new_doc=doc, assumed=None)])
        assert len(conflicts) == 1
        assert conflicts[0].id == "conflict-id"

    def test_conflict_when_assumed_state_is_stale(self, test_user, live_redis):
        existing = _make_doc(id="stale-id", updated_at=1000)
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=existing)])

        newer = _make_doc(id="stale-id", updated_at=2000)
        stale_assumed = _make_doc(id="stale-id", updated_at=999)
        conflicts = mongo_service.push(test_user, "selectors", [_make_row(new_doc=newer, assumed=stale_assumed)])
        assert len(conflicts) == 1

    def test_updates_document_when_assumed_state_matches(self, test_user, live_redis):
        doc = _make_doc(id="update-id", updated_at=100)
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=doc)])

        updated = _make_doc(id="update-id", updated_at=200)
        correct_assumed = _make_doc(id="update-id", updated_at=100)
        conflicts = mongo_service.push(test_user, "selectors", [_make_row(new_doc=updated, assumed=correct_assumed)])

        assert conflicts == []
        results = mongo_service.pull(test_user, "selectors", id=None, updated_at=0, batch_size=100)
        record = next(r for r in results if r.id == "update-id")
        assert record.updated_at == 200

    def test_publishes_redis_event_on_successful_write(self, test_user, live_redis):
        pubsub = live_redis.pubsub()
        pubsub.subscribe(f"{test_user}-selectors")
        time.sleep(0.05)  # let subscription register

        doc = _make_doc()
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=doc)])

        received = None
        for _ in range(20):
            msg = pubsub.get_message(timeout=0.1)
            if msg and msg["type"] == "message":
                received = msg
                break
        pubsub.close()

        assert received is not None
        event_data = json.loads(received["data"])
        assert "documents" in event_data

    def test_no_publish_when_all_rows_are_conflicts(self, test_user, live_redis):
        doc = _make_doc(id="no-pub-id")
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=doc)])

        pubsub = live_redis.pubsub()
        pubsub.subscribe(f"{test_user}-selectors")
        time.sleep(0.05)

        conflicts = mongo_service.push(test_user, "selectors", [_make_row(new_doc=doc, assumed=None)])
        # Give any potential publish time to arrive
        time.sleep(0.1)
        msg = pubsub.get_message()
        pubsub.close()

        assert len(conflicts) == 1
        # The only message in the buffer should be the subscribe confirmation, not a data event
        assert msg is None or msg["type"] != "message"

    def test_reraises_on_mid_transaction_exception(self, test_user, live_redis):
        # Pre-initialize the collection so _get_collection returns the same object.
        col = mongo_service._get_collection(test_user, "selectors")
        real_find_one = col.find_one

        def failing_find_one(*args, **kwargs):
            raise RuntimeError("injected db failure")

        col.find_one = failing_find_one
        try:
            with (
                patch("clue.services.mongo_service._get_collection", return_value=col),
                pytest.raises(RuntimeError, match="injected db failure"),
            ):
                mongo_service.push(test_user, "selectors", [_make_row()])
        finally:
            col.find_one = real_find_one

    def test_returns_empty_for_empty_input(self, test_user, live_redis):
        conflicts = mongo_service.push(test_user, "selectors", [])
        assert conflicts == []


# ---------------------------------------------------------------------------
# expiry sweep
# ---------------------------------------------------------------------------


class TestExpirySweep:
    @pytest.fixture(autouse=True)
    def replication_enabled(self):
        with patch.object(config.ui, "replication", True):
            yield

    @pytest.fixture
    def selectors_pubsub(self, test_user, live_redis):
        pubsub = live_redis.pubsub()
        pubsub.subscribe(f"{test_user}-selectors")
        assert pubsub.get_message(timeout=2)["type"] == "subscribe"
        try:
            yield pubsub
        finally:
            pubsub.close()

    def test_notifies_connected_clients_and_preserves_live_documents(self, test_user, selectors_pubsub):
        now = datetime.now(timezone.utc)
        expired = _make_doc(id="expired", updated_at=int(now.timestamp()) - 10, expiry=now - timedelta(seconds=1))
        docs = (
            expired,
            _make_doc(id="future", expiry=now + timedelta(hours=1)),
            _make_doc(id="no-expiry", expiry=None),
        )
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=doc) for doc in docs])
        assert selectors_pubsub.get_message(timeout=2)["type"] == "message"

        mongo_service.expire_documents()
        event = json.loads(selectors_pubsub.get_message(timeout=2)["data"])

        assert [doc["id"] for doc in event["documents"]] == ["expired"]
        assert event["documents"][0]["_deleted"] is True and event["resync"] is True
        assert event["checkpoint"]["updated_at"] > expired.updated_at
        results = mongo_service.pull(test_user, "selectors", None, 0, 100, omit_deleted=True)
        assert {doc.id for doc in results} == {"future", "no-expiry"}

    @pytest.mark.parametrize("retry_via", ["sweep", "push"])
    def test_retries_pending_expiry_after_publish_failure(self, test_user, live_redis, selectors_pubsub, retry_via):
        expired = _make_doc(id="expired", expiry=datetime.now(timezone.utc) - timedelta(seconds=1))
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=expired)])
        assert selectors_pubsub.get_message(timeout=2)["type"] == "message"

        with patch.object(mongo_service, "get_redis", return_value=live_redis):
            with patch.object(live_redis, "publish", side_effect=RuntimeError("publish failed")) as publish:
                mongo_service.expire_documents()
                assert publish.called
            if retry_via == "sweep":
                mongo_service.expire_documents()
            else:
                mongo_service.push(test_user, "selectors", [_make_row(new_doc=_make_doc(id="fresh", expiry=None))])

        first = json.loads(selectors_pubsub.get_message(timeout=2)["data"])
        assert first["resync"] is True
        assert first["documents"][0]["id"] == "expired" and first["documents"][0]["_deleted"] is True
        if retry_via == "push":
            second = json.loads(selectors_pubsub.get_message(timeout=2)["data"])
            assert second["documents"][0]["id"] == "fresh"
            assert second["checkpoint"]["updated_at"] > first["checkpoint"]["updated_at"]


# ---------------------------------------------------------------------------
# pull
# ---------------------------------------------------------------------------


class TestPull:
    @pytest.fixture(autouse=True)
    def replication_enabled(self):
        with patch.object(config.ui, "replication", True):
            yield

    def test_expiry_is_not_processed_when_replication_disabled(self, test_user, live_redis):
        doc = _make_doc(expiry=datetime.now(timezone.utc) - timedelta(seconds=1))
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=doc)])
        with patch.object(config.ui, "replication", False):
            results = mongo_service.pull(test_user, "selectors", None, 0, 100)
        assert len(results) == 1 and not results[0].deleted

    def test_expired_document_is_returned_as_tombstone_after_checkpoint(self, test_user, live_redis):
        now = datetime.now(timezone.utc)
        doc = _make_doc(id="expired", updated_at=int(now.timestamp()) - 10, expiry=now - timedelta(seconds=1))
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=doc)])

        results = mongo_service.pull(test_user, "selectors", id=doc.id, updated_at=doc.updated_at, batch_size=100)
        assert len(results) == 1 and results[0].id == doc.id and results[0].deleted is True
        assert results[0].updated_at > doc.updated_at
        assert mongo_service.pull(test_user, "selectors", None, 0, 100, omit_deleted=True) == []

    def test_expired_tombstones_are_paginated_after_latest_checkpoint(self, test_user, live_redis):
        now = datetime.now(timezone.utc)
        checkpoint = int(now.timestamp()) + 100
        docs = [
            _make_doc(id="a", updated_at=100, expiry=now - timedelta(seconds=1)),
            _make_doc(id="b", updated_at=100, expiry=now - timedelta(seconds=1)),
            _make_doc(id="z", updated_at=checkpoint, expiry=None),
        ]
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=doc) for doc in docs])

        first = mongo_service.pull(test_user, "selectors", id="z", updated_at=checkpoint, batch_size=1)
        assert len(first) == 1 and first[0].id == "a" and first[0].deleted
        second = mongo_service.pull(
            test_user, "selectors", id=first[0].id, updated_at=first[0].updated_at, batch_size=1
        )
        assert len(second) == 1 and second[0].id == "b" and second[0].deleted
        assert mongo_service.pull(test_user, "selectors", id="b", updated_at=second[0].updated_at, batch_size=1) == []

    def test_pull_returns_tombstones_when_expiry_publish_fails(self, test_user, live_redis):
        now = datetime.now(timezone.utc)
        docs = [
            _make_doc(id="a", expiry=now - timedelta(seconds=1)),
            _make_doc(id="b", expiry=now - timedelta(seconds=1)),
        ]
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=doc) for doc in docs])

        pubsub = live_redis.pubsub()
        pubsub.subscribe(f"{test_user}-selectors")
        assert pubsub.get_message(timeout=2)["type"] == "subscribe"
        try:
            with (
                patch.object(mongo_service, "get_redis", return_value=live_redis),
                patch.object(live_redis, "publish", side_effect=RuntimeError("publish failed")),
            ):
                results = mongo_service.pull(test_user, "selectors", None, 0, 100)

            assert [doc.id for doc in results] == ["a", "b"]
            assert all(doc.deleted for doc in results)

            mongo_service.expire_documents()
            event = json.loads(pubsub.get_message(timeout=2)["data"])
            assert event["resync"] is True
            assert [doc["id"] for doc in event["documents"]] == ["a", "b"]
        finally:
            pubsub.close()

    def test_new_document_is_visible_after_expiry_checkpoint(self, test_user, live_redis):
        now = datetime.now(timezone.utc)
        timestamp = int(now.timestamp())
        mongo_service.push(
            test_user,
            "selectors",
            [_make_row(new_doc=_make_doc(id="expired", updated_at=timestamp, expiry=now - timedelta(seconds=1)))],
        )
        tombstone = mongo_service.pull(test_user, "selectors", None, 0, 100)[0]

        conflicts = mongo_service.push(
            test_user, "selectors", [_make_row(new_doc=_make_doc(id="fresh", updated_at=timestamp, expiry=None))]
        )
        results = mongo_service.pull(test_user, "selectors", tombstone.id, tombstone.updated_at, 100)
        assert [doc.id for doc in results] == ["fresh"] and conflicts == results

        updated = results[0].model_copy(update={"value": "5.6.7.8"})
        conflicts = mongo_service.push(test_user, "selectors", [_make_row(new_doc=updated, assumed=results[0])])
        assert conflicts[0].value == "5.6.7.8" and conflicts[0].updated_at > results[0].updated_at

    def test_returns_pushed_documents(self, test_user, live_redis):
        doc = _make_doc(value="9.9.9.9")
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=doc)])
        results = mongo_service.pull(test_user, "selectors", id=None, updated_at=0, batch_size=100)
        assert any(r.id == doc.id for r in results)
        assert all(isinstance(r, SelectorDocument) for r in results)

    def test_respects_batch_size(self, test_user, live_redis):
        docs = [_make_doc(id=str(uuid.uuid4()), value=f"10.0.0.{i}") for i in range(5)]
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=d) for d in docs])
        results = mongo_service.pull(test_user, "selectors", id=None, updated_at=0, batch_size=2)
        assert len(results) <= 2

    def test_omit_deleted_excludes_soft_deleted_docs(self, test_user, live_redis):
        live_doc = _make_doc(id="live")
        dead_doc = _make_doc(id="dead", deleted=True)
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=live_doc), _make_row(new_doc=dead_doc)])

        results = mongo_service.pull(test_user, "selectors", id=None, updated_at=0, batch_size=100, omit_deleted=True)
        ids = [r.id for r in results]
        assert "live" in ids
        assert "dead" not in ids

    def test_includes_deleted_docs_by_default(self, test_user, live_redis):
        dead_doc = _make_doc(id="deleted-doc", deleted=True)
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=dead_doc)])
        results = mongo_service.pull(test_user, "selectors", id=None, updated_at=0, batch_size=100)
        assert any(r.id == "deleted-doc" for r in results)

    def test_returns_empty_list_when_no_documents(self, test_user, live_redis):
        # Fresh test_user has no documents
        results = mongo_service.pull(test_user, "selectors", id=None, updated_at=0, batch_size=10)
        assert results == []

    def test_checkpoint_filters_older_documents(self, test_user, live_redis):
        old = _make_doc(id="old-doc", updated_at=100)
        new = _make_doc(id="new-doc", updated_at=9_999_999_999)
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=old), _make_row(new_doc=new)])

        results = mongo_service.pull(test_user, "selectors", id=None, updated_at=1_000_000_000, batch_size=100)
        ids = [r.id for r in results]
        assert "new-doc" in ids
        assert "old-doc" not in ids


# ---------------------------------------------------------------------------
# existing_results
# ---------------------------------------------------------------------------


class TestExistingResults:
    def test_returns_empty_dict_when_replication_disabled(self):
        with patch.object(config.ui, "replication", False):
            result = mongo_service.existing_results("user1", "selectors", [], [])
        assert result == {}

    def test_returns_matching_docs_grouped_by_source(self, test_user, live_redis):
        doc = _make_doc(id="er-doc", source="plugin_a")
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=doc)])

        source = ExternalSource(name="plugin_a", url="http://plugin_a/")
        selectors = [Selector(type="ipv4", value="1.2.3.4")]

        with patch.object(config.ui, "replication", True):
            result = mongo_service.existing_results(test_user, "selectors", selectors, [source])

        assert "plugin_a" in result
        assert any(r["value"] == "1.2.3.4" for r in result["plugin_a"])

    def test_matches_exact_selector_pairs_and_unexpired_records(self):
        collection = MagicMock()
        selectors = [Selector(type="ipv4", value="1.2.3.4"), Selector(type="domain", value="example.com")]
        sources = [ExternalSource(name="plugin_a", url="http://plugin_a/")]

        with (
            patch.object(config.ui, "replication", True),
            patch("clue.services.mongo_service._get_collection", return_value=collection),
        ):
            mongo_service.existing_results("user1", "selectors", selectors, sources)

        match = collection.aggregate.call_args.args[0][0]["$match"]
        assert match["$and"][0] == {
            "$or": [
                {"type": "ipv4", "value": "1.2.3.4"},
                {"type": "domain", "value": "example.com"},
            ]
        }
        assert {"expiry": None} in match["$and"][1]["$or"]
        assert "expiry" in match["$and"][1]["$or"][1]

    def test_excludes_cross_product_type_value_pairs(self, test_user, live_redis):
        matching_ipv4 = _make_doc(id="matching-ipv4", source="plugin_a", type="ipv4", value="1.2.3.4")
        matching_domain = _make_doc(id="matching-domain", source="plugin_a", type="domain", value="example.com")
        cross_product = _make_doc(id="cross-product", source="plugin_a", type="ipv4", value="example.com")
        mongo_service.push(
            test_user,
            "selectors",
            [
                _make_row(new_doc=matching_ipv4),
                _make_row(new_doc=matching_domain),
                _make_row(new_doc=cross_product),
            ],
        )

        source = ExternalSource(name="plugin_a", url="http://plugin_a/")
        selectors = [Selector(type="ipv4", value="1.2.3.4"), Selector(type="domain", value="example.com")]

        with patch.object(config.ui, "replication", True):
            result = mongo_service.existing_results(test_user, "selectors", selectors, [source])

        assert result == {
            "plugin_a": [
                {"type": "ipv4", "value": "1.2.3.4"},
                {"type": "domain", "value": "example.com"},
            ]
        }

    def test_excludes_deleted_documents(self, test_user, live_redis):
        doc = _make_doc(id="del-er-doc", source="plugin_b", deleted=True)
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=doc)])

        source = ExternalSource(name="plugin_b", url="http://plugin_b/")
        selectors = [Selector(type="ipv4", value="1.2.3.4")]

        with patch.object(config.ui, "replication", True):
            result = mongo_service.existing_results(test_user, "selectors", selectors, [source])

        assert "plugin_b" not in result

    def test_excludes_docs_with_errors(self, test_user, live_redis):
        doc = _make_doc(id="err-er-doc", source="plugin_c", error="something failed")
        mongo_service.push(test_user, "selectors", [_make_row(new_doc=doc)])

        source = ExternalSource(name="plugin_c", url="http://plugin_c/")
        selectors = [Selector(type="ipv4", value="1.2.3.4")]

        with patch.object(config.ui, "replication", True):
            result = mongo_service.existing_results(test_user, "selectors", selectors, [source])

        assert "plugin_c" not in result

    def test_returns_empty_dict_on_clue_runtime_error(self):
        selectors = [Selector(type="ipv4", value="1.2.3.4")]
        with (
            patch("clue.services.mongo_service._get_collection", side_effect=ClueRuntimeError("no db")),
            patch.object(config.ui, "replication", True),
        ):
            result = mongo_service.existing_results("user1", "selectors", selectors, [])
        assert result == {}


# ---------------------------------------------------------------------------
# invalidate_existing
# ---------------------------------------------------------------------------


class TestInvalidateExisting:
    def test_skips_invalidation_when_replication_disabled(self):
        with (
            patch.object(config.ui, "replication", False),
            patch("clue.services.mongo_service._get_collection") as get_collection,
        ):
            mongo_service.invalidate_existing("user1", "selectors", [], [])

        get_collection.assert_not_called()

    def test_marks_matching_cached_documents_as_deleted(self):
        collection = MagicMock()
        collection.find_one.return_value = None
        selectors = [Selector(type="ipv4", value="1.2.3.4"), Selector(type="domain", value="example.com")]
        sources = [ExternalSource(name="plugin_a", url="http://plugin_a/")]

        with (
            patch.object(config.ui, "replication", True),
            patch("clue.services.mongo_service._get_collection", return_value=collection),
            patch("clue.services.mongo_service._collection_lock") as lock,
        ):
            mongo_service.invalidate_existing("user1", "selectors", selectors, sources)

        lock.assert_called_once_with("user1", "selectors", collection, flush_pending=False)
        collection.update_many.assert_called_once()
        query, update = collection.update_many.call_args.args
        assert query == {
            "source": {"$in": ["plugin_a"]},
            "_deleted": False,
            "$or": [
                {"type": "ipv4", "value": "1.2.3.4"},
                {"type": "domain", "value": "example.com"},
            ],
        }
        assert update["$set"]["_deleted"] is True
        assert update["$set"]["updated_at"]
        assert update["$set"]["_expiry_notification_pending"] is True

    def test_invalidation_flushes_pending_resync_before_next_push(self, test_user, live_redis):
        selectors = [Selector(type="ipv4", value="1.2.3.4")]
        sources = [ExternalSource(name="plugin_a", url="http://plugin_a/")]

        pubsub = live_redis.pubsub()
        pubsub.subscribe(f"{test_user}-selectors")
        assert pubsub.get_message(timeout=2)["type"] == "subscribe"
        try:
            with patch.object(config.ui, "replication", True):
                mongo_service.push(
                    test_user,
                    "selectors",
                    [_make_row(new_doc=_make_doc(id="stale", source="plugin_a", type="ipv4", value="1.2.3.4"))],
                )
                assert pubsub.get_message(timeout=2)["type"] == "message"

                mongo_service.invalidate_existing(test_user, "selectors", selectors, sources)
                mongo_service.push(
                    test_user,
                    "selectors",
                    [_make_row(new_doc=_make_doc(id="replacement", source="plugin_a", type="ipv4", value="1.2.3.4"))],
                )

            first = json.loads(pubsub.get_message(timeout=2)["data"])
            second = json.loads(pubsub.get_message(timeout=2)["data"])
            assert first["resync"] is True
            assert [doc["id"] for doc in first["documents"]] == ["stale"]
            assert first["documents"][0]["_deleted"] is True
            assert [doc["id"] for doc in second["documents"]] == ["replacement"]
            assert second["checkpoint"]["updated_at"] > first["checkpoint"]["updated_at"]
        finally:
            pubsub.close()

    def test_invalidation_uses_monotonic_checkpoint_after_same_second_push(self, test_user, live_redis):
        timestamp = int(datetime.now(timezone.utc).timestamp())
        docs = [
            _make_doc(id="a", source="plugin_a", type="ipv4", value="1.2.3.4", updated_at=timestamp),
            _make_doc(id="b", source="plugin_a", type="domain", value="example.com", updated_at=timestamp),
        ]
        selectors = [Selector(type="ipv4", value="1.2.3.4"), Selector(type="domain", value="example.com")]
        sources = [ExternalSource(name="plugin_a", url="http://plugin_a/")]

        with patch.object(config.ui, "replication", True):
            mongo_service.push(test_user, "selectors", [_make_row(new_doc=doc) for doc in docs])
            pulled = mongo_service.pull(test_user, "selectors", None, 0, 100)
            latest = pulled[-1]
            assert latest.updated_at == timestamp + 1

            with patch("clue.services.mongo_service.generate_updated_at", return_value=timestamp):
                mongo_service.invalidate_existing(test_user, "selectors", selectors, sources)

            tombstones = mongo_service.pull(test_user, "selectors", latest.id, latest.updated_at, 100)

        assert [doc.id for doc in tombstones] == ["a", "b"]
        assert all(doc.deleted and doc.updated_at > latest.updated_at for doc in tombstones)

    def test_silently_ignores_mongo_runtime_errors(self):
        selectors = [Selector(type="ipv4", value="1.2.3.4")]

        with (
            patch.object(config.ui, "replication", True),
            patch("clue.services.mongo_service._get_collection", side_effect=ClueRuntimeError("no db")),
        ):
            mongo_service.invalidate_existing("user1", "selectors", selectors, [])
