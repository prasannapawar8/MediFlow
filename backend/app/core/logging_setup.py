"""Application logging: one stream handler on the ``mediflow`` logger, level from settings."""

from __future__ import annotations

import logging

LOGGER_NAME = "mediflow"


def configure_logging(level: str) -> None:
    """Idempotent: safe to call for every app instance (tests create many)."""
    logger = logging.getLogger(LOGGER_NAME)
    logger.setLevel(level.upper())
    if not logger.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
        logger.addHandler(handler)
