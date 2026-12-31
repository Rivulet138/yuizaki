"""Chat history exports and database statistics."""

from __future__ import annotations

import csv
import json
from datetime import UTC, datetime, timedelta
from io import StringIO
from typing import Any

from sqlalchemy import func

from .models import ChatMessage, ChatSession, UserStatistics
from .repository_common import logger
from .repository_errors import DatabaseError


class ReportingRepositoryMixin:
    """Chat history exports and database statistics."""

    def get_statistics(
        self,
        days: int = 7,
        workspace_id: str | None = None,
    ) -> list[dict[str, Any]]:
        """获取统计数据

        Args:
            days: 获取最近 N 天的数据

        Returns:
            统计数据列表

        Raises:
            DatabaseError: 查询失败时抛出
        """
        session = self.SessionLocal()
        try:
            normalized_days = min(max(int(days), 1), 3650)
            if workspace_id is not None:
                normalized_workspace_id = self._require_workspace(session, workspace_id)
                rows = session.query(
                    func.date(ChatMessage.timestamp).label("date"),
                    func.count(ChatMessage.id).label("messages"),
                    func.coalesce(func.sum(ChatMessage.tokens_used), 0).label("tokens"),
                ).join(
                    ChatSession, ChatSession.id == ChatMessage.session_id
                ).filter(
                    ChatSession.workspace_id == normalized_workspace_id
                ).group_by(
                    func.date(ChatMessage.timestamp)
                ).order_by(
                    func.date(ChatMessage.timestamp).desc()
                ).limit(normalized_days).all()
                return [
                    {
                        "date": row.date,
                        "messages": int(row.messages or 0),
                        "tokens": int(row.tokens or 0),
                        "avg_response_time": 0.0,
                        "ocr_count": 0,
                        "svc_count": 0,
                    }
                    for row in reversed(rows)
                ]

            stats = session.query(UserStatistics)\
                .order_by(UserStatistics.date.desc())\
                .limit(normalized_days)\
                .all()

            return [
                {
                    "date": s.date,
                    "messages": s.total_messages,
                    "tokens": s.total_tokens,
                    "avg_response_time": s.avg_response_time,
                    "ocr_count": s.ocr_count,
                    "svc_count": s.svc_count
                }
                for s in reversed(stats)
            ]
        except Exception as exc:
            logger.exception(f"Failed to get statistics: {exc}")
            raise DatabaseError(f"failed_to_get_statistics: {exc}") from exc
        finally:
            session.close()

    def update_daily_statistics(self) -> None:
        """更新每日统计数据

        Raises:
            DatabaseError: 更新失败时抛出
        """
        session = self.SessionLocal()
        try:
            now = datetime.now(UTC)
            today = now.strftime("%Y-%m-%d")

            # 统计今日数据，消息时间戳统一按 UTC 计算。
            today_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
            today_end = today_start + timedelta(days=1)

            total_msgs = session.query(func.count(ChatMessage.id))\
                .filter(ChatMessage.timestamp >= today_start)\
                .filter(ChatMessage.timestamp < today_end)\
                .scalar() or 0

            total_tokens = session.query(func.sum(ChatMessage.tokens_used))\
                .filter(ChatMessage.timestamp >= today_start)\
                .filter(ChatMessage.timestamp < today_end)\
                .scalar() or 0

            # 计算平均响应时间（简化版）
            avg_response_time = 0.0

            # 更新或创建统计记录
            stat = session.query(UserStatistics).filter_by(date=today).first()
            if not stat:
                stat = UserStatistics(date=today)
                session.add(stat)

            stat.total_messages = total_msgs
            stat.total_tokens = total_tokens
            stat.avg_response_time = avg_response_time

            session.commit()
            logger.info(f"Statistics updated for {today}")
        except Exception as exc:
            logger.exception(f"Failed to update statistics: {exc}")
            session.rollback()
            raise DatabaseError(f"failed_to_update_statistics: {exc}") from exc
        finally:
            session.close()

    def export_to_json(
        self,
        session_id: str | None = None,
        workspace_id: str | None = None,
    ) -> str:
        """导出为 JSON 格式

        Args:
            session_id: 会话 ID（None 表示导出所有）

        Returns:
            JSON 字符串
        """
        session = self.SessionLocal()
        try:
            query = session.query(ChatMessage)
            if session_id:
                query = query.filter(ChatMessage.session_id == session_id)
            if workspace_id is not None:
                normalized_workspace_id = self._normalize_workspace_id(workspace_id)
                query = query.join(ChatSession, ChatSession.id == ChatMessage.session_id).filter(
                    ChatSession.workspace_id == normalized_workspace_id
                )
            messages = query.order_by(ChatMessage.timestamp.asc(), ChatMessage.id.asc()).all()

            data = [
                {
                    "session_id": m.session_id,
                    "role": m.role,
                    "content": m.content,
                    "timestamp": m.timestamp.isoformat() if m.timestamp else None,
                    "tokens": m.tokens_used,
                    "model": m.model
                }
                for m in messages
            ]

            return json.dumps(data, ensure_ascii=False, indent=2)
        except Exception as exc:
            logger.exception(f"Failed to export JSON: {exc}")
            raise DatabaseError(f"failed_to_export_json: {exc}") from exc
        finally:
            session.close()

    def export_to_csv(
        self,
        session_id: str | None = None,
        workspace_id: str | None = None,
    ) -> str:
        """导出为 CSV 格式

        Args:
            session_id: 会话 ID（None 表示导出所有）

        Returns:
            CSV 字符串
        """
        session = self.SessionLocal()
        try:
            query = session.query(ChatMessage)
            if session_id:
                query = query.filter(ChatMessage.session_id == session_id)
            if workspace_id is not None:
                normalized_workspace_id = self._normalize_workspace_id(workspace_id)
                query = query.join(ChatSession, ChatSession.id == ChatMessage.session_id).filter(
                    ChatSession.workspace_id == normalized_workspace_id
                )
            messages = query.order_by(ChatMessage.timestamp.asc(), ChatMessage.id.asc()).all()

            output = StringIO()
            writer = csv.writer(output)
            writer.writerow(["Session ID", "Role", "Content", "Timestamp", "Tokens", "Model"])

            for m in messages:
                writer.writerow([
                    m.session_id,
                    m.role,
                    m.content,
                    m.timestamp.isoformat() if m.timestamp else "",
                    m.tokens_used,
                    m.model or ""
                ])

            return output.getvalue()
        except Exception as exc:
            logger.exception(f"Failed to export CSV: {exc}")
            raise DatabaseError(f"failed_to_export_csv: {exc}") from exc
        finally:
            session.close()

    def get_database_stats(self) -> dict[str, Any]:
        """获取数据库统计信息

        Returns:
            统计信息字典

        Raises:
            DatabaseError: 查询失败时抛出
        """
        session = self.SessionLocal()
        try:
            total_messages, total_tokens = session.query(
                func.count(ChatMessage.id),
                func.sum(ChatMessage.tokens_used),
            ).one()
            total_messages = total_messages or 0
            total_tokens = total_tokens or 0
            total_sessions = session.query(func.count(ChatSession.id)).scalar() or 0

            return {
                "total_messages": total_messages,
                "total_sessions": total_sessions,
                "total_tokens": total_tokens,
                "db_path": str(self.db_path) if self.db_path is not None else None,
                "db_size_mb": (
                    self.db_path.stat().st_size / (1024 * 1024)
                    if self.db_path is not None and self.db_path.exists()
                    else 0
                ),
            }
        except Exception as exc:
            logger.exception(f"Failed to get database stats: {exc}")
            raise DatabaseError(f"failed_to_get_database_stats: {exc}") from exc
        finally:
            session.close()
