"""Companion persistence operations for :class:`DatabaseRepository`."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

from .models import Companion, Workspace
from .repository_errors import DatabaseError, NotFoundError


def _isoformat_or_none(value: datetime | None) -> str | None:
    return value.isoformat() if value is not None else None


class CompanionRepositoryMixin:
    """Companion and workspace-to-companion persistence operations."""

    def _deserialize_voice_profile(self, raw: str | None) -> dict[str, Any] | None:
        if not raw:
            return None
        try:
            value = json.loads(raw)
            return value if isinstance(value, dict) else None
        except json.JSONDecodeError:
            return None

    def _serialize_voice_profile(self, value: Any) -> str | None:
        if value in (None, ""):
            return None
        if isinstance(value, str):
            return value
        if isinstance(value, dict):
            return json.dumps(value, ensure_ascii=False)
        return None

    def _companion_to_dict(self, c: Companion) -> dict[str, Any]:
        return {
            "id": c.id,
            "name": c.name,
            "avatar": c.avatar,
            "model_type": c.model_type,
            "model_id": c.model_id,
            "voice_profile": self._deserialize_voice_profile(c.voice_profile),
            "persona_prompt": c.persona_prompt,
            "temperament": c.temperament,
            "attachment_style": c.attachment_style,
            "support_style": c.support_style,
            "emotion_state": c.emotion_state,
            "affinity_state": float(c.affinity_state) if c.affinity_state is not None else 0.5,
            "energy_state": float(c.energy_state) if c.energy_state is not None else 1.0,
            "trust_state": float(c.trust_state) if c.trust_state is not None else 0.5,
            "intimacy_state": float(c.intimacy_state) if c.intimacy_state is not None else 0.5,
            "interruptibility_state": float(c.interruptibility_state) if c.interruptibility_state is not None else 0.75,
            "fatigue_state": float(c.fatigue_state) if c.fatigue_state is not None else 0.0,
            "created_at": _isoformat_or_none(c.created_at),
            "updated_at": _isoformat_or_none(c.updated_at),
        }

    def list_companions(self) -> list[dict[str, Any]]:
        session = self.SessionLocal()
        try:
            companions = session.query(Companion).order_by(Companion.updated_at.desc()).all()
            return [self._companion_to_dict(c) for c in companions]
        finally:
            session.close()

    def get_companion(self, companion_id: str) -> dict[str, Any] | None:
        session = self.SessionLocal()
        try:
            c = session.query(Companion).filter_by(id=companion_id).first()
            return self._companion_to_dict(c) if c else None
        finally:
            session.close()

    def create_companion(self, companion_id: str, name: str, **kwargs: Any) -> dict[str, Any]:
        session = self.SessionLocal()
        try:
            companion = Companion(id=companion_id, name=name)
            for key in ["avatar", "model_type", "model_id", "voice_profile", "persona_prompt", "temperament", "attachment_style", "support_style", "emotion_state", "affinity_state", "energy_state", "trust_state", "intimacy_state", "interruptibility_state", "fatigue_state"]:
                if key in kwargs:
                    setattr(companion, key, self._serialize_voice_profile(kwargs[key]) if key == 'voice_profile' else kwargs[key])
            session.add(companion)
            session.commit()
            return self._companion_to_dict(companion)
        except Exception as exc:
            session.rollback()
            raise DatabaseError(f"failed_to_create_companion: {exc}") from exc
        finally:
            session.close()

    def update_companion(self, companion_id: str, updates: dict[str, Any]) -> dict[str, Any]:
        session = self.SessionLocal()
        try:
            companion = session.query(Companion).filter_by(id=companion_id).first()
            if not companion:
                raise NotFoundError(f"companion_not_found: {companion_id}")
            for key in ["name", "avatar", "model_type", "model_id", "voice_profile", "persona_prompt", "temperament", "attachment_style", "support_style", "emotion_state", "affinity_state", "energy_state", "trust_state", "intimacy_state", "interruptibility_state", "fatigue_state"]:
                if key in updates:
                    setattr(companion, key, self._serialize_voice_profile(updates[key]) if key == 'voice_profile' else updates[key])
            companion.updated_at = datetime.now(UTC)
            session.commit()
            return self._companion_to_dict(companion)
        finally:
            session.close()

    def delete_companion(self, companion_id: str) -> None:
        session = self.SessionLocal()
        try:
            if companion_id == "default":
                raise DatabaseError("cannot_delete_default_companion")
            target = session.query(Companion).filter_by(id=companion_id).first()
            if not target:
                raise NotFoundError(f"companion_not_found: {companion_id}")
            fallback = session.query(Companion).filter_by(id="default").first()
            if not fallback:
                raise DatabaseError("default_companion_missing")
            session.query(Workspace).filter_by(companion_profile_id=companion_id).update({"companion_profile_id": "default"})
            session.delete(target)
            session.commit()
        except Exception as exc:
            session.rollback()
            raise DatabaseError(f"failed_to_delete_companion: {exc}") from exc
        finally:
            session.close()

    def list_workspaces_referencing_companion(self, companion_id: str) -> list[dict[str, Any]]:
        session = self.SessionLocal()
        try:
            workspaces = session.query(Workspace).filter_by(companion_profile_id=companion_id).order_by(Workspace.updated_at.desc()).all()
            return [
                {
                    "id": workspace.id,
                    "name": workspace.name,
                    "updated_at": _isoformat_or_none(workspace.updated_at),
                }
                for workspace in workspaces
            ]
        finally:
            session.close()

    def get_workspace_companion(self, workspace_id: str) -> dict[str, Any] | None:
        session = self.SessionLocal()
        try:
            workspace = session.query(Workspace).filter_by(id=workspace_id).first()
            if not workspace:
                return None
            companion = getattr(workspace, "companion", None)
            if companion is None:
                companion_id = workspace.companion_profile_id or 'default'
                companion = session.query(Companion).filter_by(id=companion_id).first()
            return self._companion_to_dict(companion) if companion else None
        finally:
            session.close()
