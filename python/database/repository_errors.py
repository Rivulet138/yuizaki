"""Shared repository exception types."""


class RepositoryError(RuntimeError):
    """Base exception for persistence failures."""


class NotFoundError(RepositoryError):
    """Raised when a requested persistence entity does not exist."""


class DatabaseError(RepositoryError):
    """Raised when a database operation cannot be completed."""
