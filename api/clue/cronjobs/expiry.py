from apscheduler.schedulers.base import BaseScheduler

from clue.services.mongo_service import expire_documents


def setup_job(sched: BaseScheduler):
    """Schedule replication-aware expiry even when no clients are pulling."""
    sched.add_job(expire_documents, "interval", minutes=1)
