"""数据访问层 - 数据库操作接口"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from modules.core.paths import data_dir_from_env, database_url_from_env
from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

from .companion_repository import CompanionRepositoryMixin
from .memory_reference_repository import MemoryReferenceRepositoryMixin
from .message_repository import MessageRepositoryMixin
from .models import UserSettings, Workspace
from .reporting_repository import ReportingRepositoryMixin
from .repository_common import logger
from .repository_errors import DatabaseError
from .repository_errors import NotFoundError as NotFoundError
from .repository_errors import RepositoryError as RepositoryError
from .session_repository import SessionRepositoryMixin
from .session_repository import validate_persona_overrides as validate_persona_overrides
from .workspace_repository import ContextRevisionConflict as ContextRevisionConflict
from .workspace_repository import WorkspaceRepositoryMixin

DEFAULT_DB_PATH = data_dir_from_env() / "chat.db"
DEFAULT_DB_PATH_STR = str(DEFAULT_DB_PATH)


class DatabaseRepository(
    CompanionRepositoryMixin,
    MessageRepositoryMixin,
    MemoryReferenceRepositoryMixin,
    SessionRepositoryMixin,
    WorkspaceRepositoryMixin,
    ReportingRepositoryMixin,
):
    """数据库操作类"""

    def __init__(self, db_path: str | Path | None = None):
        """初始化数据库连接

        Args:
            db_path: Optional explicit SQLite database file path. When omitted,
                DATABASE_URL takes precedence over YUIZAKI_DATA_DIR/chat.db.
        """
        if db_path is None:
            database_url = database_url_from_env()
        else:
            explicit_path = Path(db_path).expanduser()
            explicit_path.parent.mkdir(parents=True, exist_ok=True)
            database_url = f"sqlite:///{explicit_path.as_posix()}"

        parsed_url = make_url(database_url)
        is_sqlite = parsed_url.get_backend_name() == "sqlite"
        database_name = parsed_url.database
        self.db_path = (
            Path(database_name).expanduser()
            if is_sqlite and database_name not in (None, "", ":memory:")
            else None
        )
        if self.db_path is not None:
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.database_url = database_url

        # 创建数据库引擎
        engine_options: dict[str, Any] = {"echo": False}
        if is_sqlite:
            engine_options["connect_args"] = {"check_same_thread": False}
        self.engine = create_engine(database_url, **engine_options)

        # 创建会话工厂
        self.SessionLocal = sessionmaker(bind=self.engine)
        logger.info("Database initialized at %s", self.db_path or parsed_url.render_as_string())

    def close(self) -> None:
        """Dispose database engine and release pooled connections."""
        try:
            self.engine.dispose()
        except Exception as exc:
            logger.warning("Failed to dispose database engine: %s", exc)

    def _normalize_workspace_id(self, workspace_id: str | None) -> str:
        return str(workspace_id or "default").strip() or "default"

    def _require_workspace(self, session: Any, workspace_id: str | None) -> str:
        normalized = self._normalize_workspace_id(workspace_id)
        workspace = session.query(Workspace).filter_by(id=normalized).first()
        if workspace is None:
            raise NotFoundError(f"workspace_not_found: {normalized}")
        return normalized

    def save_setting(self, key: str, value: Any) -> None:
        """保存用户设置

        Args:
            key: 设置键
            value: 设置值

        Raises:
            DatabaseError: 保存失败时抛出
        """
        session = self.SessionLocal()
        try:
            setting = session.query(UserSettings).filter_by(key=key).first()
            if not setting:
                setting = UserSettings(key=key)
                session.add(setting)

            setting.value = json.dumps(value) if not isinstance(value, str) else value
            session.commit()
            logger.debug(f"Setting saved: {key}")
        except Exception as exc:
            logger.exception(f"Failed to save setting: {exc}")
            session.rollback()
            raise DatabaseError(f"failed_to_save_setting: {exc}") from exc
        finally:
            session.close()

    def get_setting(self, key: str, default: Any | None = None) -> Any:
        """获取用户设置

        Args:
            key: 设置键
            default: 默认值

        Returns:
            设置值
        """
        session = self.SessionLocal()
        try:
            setting = session.query(UserSettings).filter_by(key=key).first()
            if not setting:
                raise NotFoundError(f"setting_not_found: {key}")

            try:
                raw_value = setting.value
                if raw_value is None:
                    return default
                return json.loads(raw_value)
            except json.JSONDecodeError:
                return setting.value
        except NotFoundError:
            if default is not None:
                return default
            raise
        except Exception as exc:
            logger.exception(f"Failed to get setting: {exc}")
            if default is not None:
                return default
            raise DatabaseError(f"failed_to_get_setting: {exc}") from exc
        finally:
            session.close()
