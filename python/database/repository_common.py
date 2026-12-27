"""Shared logging and record conversion for database repositories."""

import logging
from datetime import datetime

logger = logging.getLogger(f"{__package__}.repository")


def _isoformat_or_none(value: datetime | None) -> str | None:
    return value.isoformat() if value is not None else None
