"""Screenshot and OCR capture lifecycle for the Socket.IO runtime."""
from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Mapping

from modules.agent import PerceptionEvidence
from modules.agent.companion_events import CompanionJobCapacityError
from modules.agent.electron_perception import PerceptionRequest
from modules.ocr.payload import MAX_OCR_IMAGE_BYTES, estimate_base64_decoded_bytes
from socket_events import ScreenshotEvents
from socket_server_payloads import _as_float, _as_int, _as_text
from socket_server_visual_identity import visual_capture_identity_matches

logger = logging.getLogger("socket-server")
JsonDict = dict[str, object]
VISUAL_CONTEXT_TTL_SECONDS = 15.0
MAX_VISUAL_FRAME_BYTES = MAX_OCR_IMAGE_BYTES
_VISUAL_CAPTURE_REQUEST_TIMEOUT_SECONDS = 6.0


class SocketVisualCaptureMixin:
    def _latest_visual_frame_for_sid(self, sid: str) -> JsonDict | None:
        frame = self._latest_visual_frames.get(sid)
        if frame is None:
            return None
        received_at = _as_float(frame.get("received_at"), 0.0)
        if received_at and time.time() - received_at > VISUAL_CONTEXT_TTL_SECONDS:
            self._complete_visual_job(frame, status='cancelled', phase='discarded', reason='frame_expired')
            self._latest_visual_frames.pop(sid, None)
            return None
        return dict(frame)

    async def _request_visual_capture(
        self,
        *,
        sid: str,
        workspace_id: str,
        session_id: str,
        request_id: str,
        interruption_epoch: int,
        turn_id: str | None = None,
        generation_id: str | None = None,
    ) -> str | None:
        job_id = f"vision:{request_id}"
        frame_id = f"frame:{request_id}"
        request: JsonDict = {
            'sid': sid,
            'workspace_id': workspace_id,
            'session_id': session_id,
            'turn_id': _as_text(turn_id).strip() or f"turn:{request_id}",
            'job_id': job_id,
            'request_id': request_id,
            'frame_id': frame_id,
            'generation_id': _as_text(generation_id).strip(),
            'interruption_epoch': max(0, interruption_epoch),
        }
        try:
            self._emit_visual_job_event(request, 'created', phase='requested')
        except CompanionJobCapacityError:
            logger.warning("Visual capture unavailable: companion job event log is at active-job capacity")
            return None

        if any(_as_text(item.get('sid')) == sid for item in self._visual_capture_requests.values()):
            self._complete_visual_job(
                request,
                status='cancelled',
                phase='discarded',
                reason='visual_request_in_flight',
            )
            return None

        waiter = asyncio.get_running_loop().create_future()
        self._visual_capture_waiters[job_id] = waiter
        self._visual_capture_requests[job_id] = request
        try:
            await self.sio.emit(ScreenshotEvents.CAPTURE_REQUEST, {
                'workspaceId': workspace_id,
                'sessionId': session_id,
                'turnId': request['turn_id'],
                'jobId': job_id,
                'requestId': request_id,
                'frameId': frame_id,
                'generationId': request['generation_id'],
                'interruptionEpoch': request['interruption_epoch'],
            }, to=sid)
            return await asyncio.wait_for(asyncio.shield(waiter), timeout=_VISUAL_CAPTURE_REQUEST_TIMEOUT_SECONDS)
        except TimeoutError:
            self._complete_visual_job(
                request,
                status='cancelled',
                phase='discarded',
                reason='capture_request_timeout',
            )
            return None
        except asyncio.CancelledError:
            self._complete_visual_job(
                request,
                status='cancelled',
                phase='discarded',
                reason='capture_request_cancelled',
            )
            raise
        except Exception as exc:  # noqa: BLE001
            logger.warning("Failed to request visual capture from %s: %s", sid, exc)
            self._complete_visual_job(
                request,
                status='failed',
                phase='discarded',
                reason='capture_request_emit_failed',
            )
            return None
        finally:
            if not waiter.done():
                waiter.cancel()
            if self._visual_capture_waiters.get(job_id) is waiter:
                self._visual_capture_waiters.pop(job_id, None)
                self._visual_capture_requests.pop(job_id, None)

    async def _collect_authorized_screenshot(self, request: PerceptionRequest) -> JsonDict:
        sid = _as_text(request.metadata.get("sid"))
        frame_id = await self._request_visual_capture(
            sid=sid,
            workspace_id=request.workspace_id,
            session_id=request.session_id,
            request_id=request.request_id,
            interruption_epoch=request.interruption_epoch,
            turn_id=request.turn_id,
            generation_id=request.generation_id,
        )
        frame = self._latest_visual_frame_for_sid(sid) if frame_id else None
        if frame is None or not all((
            _as_text(frame.get("frame_id")) == frame_id,
            _as_text(frame.get("job_id")) == f"vision:{request.request_id}",
            _as_text(frame.get("workspace_id")) == request.workspace_id,
            _as_text(frame.get("session_id")) == request.session_id,
            _as_text(frame.get("turn_id")) == request.turn_id,
            _as_text(frame.get("request_id")) == request.request_id,
            _as_text(frame.get("generation_id")) == request.generation_id,
            _as_int(frame.get("interruption_epoch"), -1) == request.interruption_epoch,
        )):
            raise RuntimeError("authorized screenshot provider unavailable")
        captured_at = _as_float(frame.get("received_at"), time.time())
        return {
            "evidence_id": _as_text(frame.get("frame_id"), f"frame:{request.request_id}"),
            "provider": "desktop-screenshot",
            "capability": "screenshot",
            "workspace_id": request.workspace_id,
            "session_id": request.session_id,
            "turn_id": request.turn_id,
            "request_id": request.request_id,
            "generation_id": request.generation_id,
            "interruption_epoch": request.interruption_epoch,
            "captured_at": captured_at,
            "expires_at": captured_at + VISUAL_CONTEXT_TTL_SECONDS,
            "payload": frame,
            "provenance": {
                "capture_source": "desktop_host",
                "trust": "untrusted",
                "authority": "evidence",
            },
        }

    async def _collect_authorized_ocr(self, request: PerceptionRequest) -> JsonDict:
        source = request.metadata.get("source_evidence")
        if not isinstance(source, PerceptionEvidence):
            raise RuntimeError("OCR requires authorized screenshot evidence")  # noqa: TRY004 - preserve existing error contract
        if not all((
            source.capability == "screenshot",
            source.workspace_id == request.workspace_id,
            source.session_id == request.session_id,
            source.turn_id == request.turn_id,
            source.request_id == request.request_id,
            source.generation_id == request.generation_id,
            source.interruption_epoch == request.interruption_epoch,
            not source.expired,
            source.provenance.get("trust") == "untrusted",
            source.provenance.get("authority") == "evidence",
        )):
            raise RuntimeError("OCR screenshot evidence scope mismatch")
        payload = source.payload if isinstance(source.payload, Mapping) else {}
        image_b64 = _as_text(payload.get("image")).strip()
        if not image_b64:
            raise RuntimeError("OCR screenshot evidence has no image")
        if estimate_base64_decoded_bytes(image_b64) > MAX_OCR_IMAGE_BYTES:
            raise RuntimeError("OCR screenshot evidence exceeds image limit")
        ocr_client = self.ocr_client
        if ocr_client is None:
            raise RuntimeError("OCR client is unavailable")
        result = await ocr_client.recognize(image_b64)
        captured_at = time.time()
        return {
            "evidence_id": f"ocr:{source.evidence_id}",
            "provider": "desktop-ocr",
            "capability": "ocr",
            "workspace_id": request.workspace_id,
            "session_id": request.session_id,
            "turn_id": request.turn_id,
            "request_id": request.request_id,
            "generation_id": request.generation_id,
            "interruption_epoch": request.interruption_epoch,
            "captured_at": captured_at,
            "expires_at": min(source.expires_at, captured_at + 15.0),
            "payload": result,
            "provenance": {
                "capture_source": "derived_from_authorized_screenshot",
                "source_evidence_id": source.evidence_id,
                "trust": "untrusted",
                "authority": "evidence",
            },
        }

    def _resolve_visual_capture_request(self, sid: str, job_id: str, frame_id: str | None) -> None:
        request = self._visual_capture_requests.get(job_id)
        waiter = self._visual_capture_waiters.get(job_id)
        if request is None or waiter is None or waiter.done() or _as_text(request.get('sid')) != sid:
            return
        waiter.set_result(frame_id)

    @staticmethod
    def _visual_capture_identity_matches(request: Mapping[str, object], sid: str, data: Mapping[str, object]) -> bool:
        return visual_capture_identity_matches(request, sid, data)

    def _discard_pending_visual_requests(
        self,
        sid: str,
        *,
        reason: str,
        request_id: str | None = None,
    ) -> None:
        for job_id, request in list(self._visual_capture_requests.items()):
            if _as_text(request.get('sid')) != sid:
                continue
            if request_id and _as_text(request.get('request_id')) != request_id:
                continue
            self._complete_visual_job(request, status='cancelled', phase='discarded', reason=reason)
            self._resolve_visual_capture_request(sid, job_id, None)

    def _clear_visual_context(self, sid: str) -> None:
        self._discard_pending_visual_requests(sid, reason='visual_context_cleared')
        frame = self._latest_visual_frames.get(sid)
        if frame is not None:
            self._complete_visual_job(frame, status='cancelled', phase='discarded', reason='visual_context_cleared')
        self._latest_visual_frames.pop(sid, None)
        self._latest_visual_observations.pop(sid, None)
        task = self._visual_analysis_tasks.pop(sid, None)
        self._visual_analysis_request_ids.pop(sid, None)
        if task is not None and not task.done():
            task.cancel()
        self._visual_analysis_last_started.pop(sid, None)
        self._visual_analysis_last_completed.pop(sid, None)
        self._visual_analysis_attempts.pop(sid, None)
        self._visual_analysis_skipped.pop(sid, None)
        self._visual_ocr_attempts.pop(sid, None)
        self._visual_ocr_frame_ids.pop(sid, None)
