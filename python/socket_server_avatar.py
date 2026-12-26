from __future__ import annotations

import time
import uuid
from typing import cast

from modules.pet_control import legacy_pet_control_to_avatar_command

JsonDict = dict[str, object]


class SocketAvatarCommandBuilder:
    """Owns avatar command stream identity and monotonic sequence allocation."""

    def __init__(self, stream_id: str | None = None) -> None:
        self.stream_id = stream_id or f"python:{uuid.uuid4().hex}"
        self._sequence = 0

    def next_sequence(self) -> int:
        sequence = self._sequence
        self._sequence += 1
        return sequence

    def build(
        self,
        pet_control: object,
        *,
        session_id: str,
        request_id: str | None = None,
        capability_revision: str | None = None,
    ) -> JsonDict | None:
        sequence = self.next_sequence()
        command = legacy_pet_control_to_avatar_command(
            pet_control,
            command_id=f"{request_id or session_id}-avatar-{sequence}",
            stream_id=self.stream_id,
            sequence=sequence,
            issued_at=int(time.time() * 1000),
            capability_revision=capability_revision,
        )
        return cast(JsonDict | None, command)
