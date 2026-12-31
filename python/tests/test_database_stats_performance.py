"""Local SQLite coverage for panel database statistics."""

from __future__ import annotations

import pytest
from database.models import Base, ChatMessage, ChatSession
from database.repository import DatabaseRepository
from sqlalchemy import event, text


@pytest.fixture
def repositories(tmp_path):
    instances = []

    def create(name):
        repository = DatabaseRepository(tmp_path / name)
        Base.metadata.create_all(repository.engine)
        instances.append(repository)
        return repository

    yield create
    for repository in instances:
        repository.close()


def seed(repository, tokens):
    with repository.SessionLocal() as session:
        session.add(ChatSession(id="same-session", workspace_id="same-workspace"))
        session.add_all(
            [
                ChatMessage(
                    session_id="same-session",
                    role="user",
                    content="synthetic",
                    tokens_used=value,
                )
                for value in tokens
            ]
        )
        session.commit()


def test_stats_empty_and_nullable_tokens(repositories):
    repository = repositories("empty.db")
    empty = repository.get_database_stats()
    assert (
        empty["total_messages"],
        empty["total_sessions"],
        empty["total_tokens"],
    ) == (0, 0, 0)
    assert empty["db_path"] == str(repository.db_path)
    assert empty["db_size_mb"] > 0
    seed(repository, [0, 0])
    with repository.engine.begin() as connection:
        connection.execute(text("UPDATE chat_messages SET tokens_used = NULL"))
    result = repository.get_database_stats()
    assert (
        result["total_messages"],
        result["total_sessions"],
        result["total_tokens"],
    ) == (2, 1, 0)


def test_stats_are_fresh_and_isolated_between_database_paths(repositories):
    first = repositories("first.db")
    second = repositories("second.db")
    seed(first, [7, 11])
    seed(second, [99])
    assert first.get_database_stats()["total_tokens"] == 18
    assert second.get_database_stats()["total_tokens"] == 99
    # A different repository instance commits to the first file between reads.
    writer = DatabaseRepository(first.db_path)
    try:
        with writer.SessionLocal() as session:
            session.add(
                ChatMessage(
                    session_id="same-session",
                    role="assistant",
                    content="new",
                    tokens_used=5,
                )
            )
            session.commit()
        fresh = first.get_database_stats()
        assert (fresh["total_messages"], fresh["total_tokens"]) == (3, 23)
        with writer.engine.begin() as connection:
            connection.execute(text("DELETE FROM chat_messages"))
        assert first.get_database_stats()["total_messages"] == 0
        assert first.get_database_stats()["total_tokens"] == 0
        assert second.get_database_stats()["total_tokens"] == 99
    finally:
        writer.close()


def test_stats_use_one_message_aggregate_query(repositories):
    repository = repositories("queries.db")
    seed(repository, [7, 11])
    statements = []

    def capture(connection, cursor, statement, parameters, context, executemany):
        if statement.lstrip().upper().startswith("SELECT"):
            statements.append(statement)

    event.listen(repository.engine, "before_cursor_execute", capture)
    try:
        result = repository.get_database_stats()
    finally:
        event.remove(repository.engine, "before_cursor_execute", capture)
    assert result["total_tokens"] == 18
    message_queries = [
        statement for statement in statements if "FROM chat_messages" in statement
    ]
    assert len(message_queries) == 1
    assert len(statements) == 2
