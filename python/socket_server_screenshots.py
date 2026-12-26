"""Socket.IO screenshot request registration and dispatch."""
from __future__ import annotations

import logging
from typing import Any

from modules.ocr.payload import MAX_OCR_IMAGE_BYTES, estimate_base64_decoded_bytes
from socket_events import ScreenshotEvents
from socket_handlers.perception import build_ocr_request_handler
from socket_server_payloads import _as_text, _optional_bool

JsonDict = dict[str, object]
_VISUAL_FRAME_MODES = {"observe", "frame", "vision"}
_MAX_VISUAL_FRAME_BYTES = MAX_OCR_IMAGE_BYTES

logger = logging.getLogger("socket-server")


def register_screenshot_handler(server: Any) -> None:
    """Register screenshot capture, discard, clear, and OCR socket requests."""
    handle_ocr_request = build_ocr_request_handler(
        sio=server.sio,
        ocr_client_provider=lambda: server.ocr_client,
        max_image_bytes=MAX_OCR_IMAGE_BYTES,
        logger=logger,
    )

    async def on_screenshot_request(sid: str, data: JsonDict) -> None:
        logger.info("[SIO] screenshot:request from %s", sid)

        image_b64 = _as_text(data.get("image"))
        mode = (_as_text(data.get("mode"), "observe").strip().lower() or "observe")
        request_frame_id = _as_text(data.get("frame_id")).strip()
        correlation = {"frame_id": request_frame_id} if request_frame_id else {}

        if mode == 'discard':
            job_id = _as_text(data.get('job_id')).strip()
            request = server._visual_capture_requests.get(job_id)
            if request is None or not server._visual_capture_identity_matches(request, sid, data):
                await server.sio.emit(ScreenshotEvents.RESULT, {
                    **correlation,
                    'job_id': job_id,
                    'error': 'CAPTURE_REQUEST_STALE',
                    'message': 'Visual capture request is no longer active',
                }, to=sid)
                return
            reason = _as_text(data.get('reason'), 'capture_discarded')
            server._complete_visual_job(request, status='cancelled', phase='discarded', reason=reason)
            server._resolve_visual_capture_request(sid, job_id, None)
            await server.sio.emit(ScreenshotEvents.RESULT, {
                **correlation,
                'job_id': job_id,
                'request_id': request.get('request_id'),
                'error': 'CAPTURE_DISCARDED',
                'message': reason,
            }, to=sid)
            return

        if mode == "clear":
            server._clear_visual_context(sid)
            await server.sio.emit(ScreenshotEvents.RESULT, {
                "status": "ok",
                "mode": "clear",
            }, to=sid)
            return

        if await handle_ocr_request(sid, data):
            return

        if not image_b64:
            await server.sio.emit(ScreenshotEvents.RESULT, {
                **correlation,
                "error": "NO_IMAGE",
                "message": "image field is required",
            }, to=sid)
            return

        estimated_bytes = estimate_base64_decoded_bytes(image_b64)
        if mode in _VISUAL_FRAME_MODES:
            if estimated_bytes > _MAX_VISUAL_FRAME_BYTES:
                await server.sio.emit(ScreenshotEvents.RESULT, {
                    **correlation,
                    "error": "IMAGE_TOO_LARGE",
                    "message": "image payload exceeds visual frame limit",
                    "max_bytes": _MAX_VISUAL_FRAME_BYTES,
                    "estimated_bytes": estimated_bytes,
                }, to=sid)
                return
            job_id = _as_text(data.get('job_id')).strip()
            pending = server._visual_capture_requests.get(job_id)
            identity_matches = pending is not None and server._visual_capture_identity_matches(pending, sid, data)
            if not job_id or not identity_matches:
                await server.sio.emit(ScreenshotEvents.RESULT, {
                    **correlation,
                    'job_id': job_id,
                    'request_id': _as_text(data.get('request_id')),
                    'error': 'CAPTURE_REQUEST_STALE',
                    'message': 'Visual frame does not match an active capture request',
                }, to=sid)
                return
            previous = server._latest_visual_frames.get(sid)
            previous_job_id = _as_text(previous.get('job_id')).strip() if previous is not None else ''
            if (
                previous is not None
                and previous_job_id in server.job_events.active_job_ids()
                and _as_text(previous.get('frame_id')) != request_frame_id
            ):
                await server.sio.emit(ScreenshotEvents.RESULT, {
                    'frame_id': previous.get('frame_id'),
                    'job_id': previous.get('job_id'),
                    'request_id': previous.get('request_id'),
                    'error': 'FRAME_SUPERSEDED',
                    'message': 'Visual frame was superseded by a newer explicit request',
                }, to=sid)
            frame = server._record_visual_frame(sid, image_b64, data, estimated_bytes=estimated_bytes)
            server._start_visual_job(frame)
            server._resolve_visual_capture_request(
                sid,
                _as_text(frame.get('job_id')),
                _as_text(frame.get('frame_id')) or None,
            )
            analysis_status = "unavailable"
            stored_frame = server._latest_visual_frames.get(sid)
            if stored_frame is not None:
                explicit_vision = mode == "vision" or _optional_bool(data.get("vision_requested")) is True
                if not explicit_vision:
                    analysis_status = "stored"
                    stored_frame["analysis_status"] = analysis_status
                    stored_frame["analysis_reason"] = "awaiting_agent_turn"
                elif server.vision_llm_client is not None:
                    analysis_status = server._schedule_visual_frame_analysis(
                        sid,
                        dict(stored_frame),
                        force=True,
                        force_reason="explicit_vision_request",
                    )
                else:
                    await server._run_visual_ocr(sid, stored_frame)
                    analysis_status = "ocr_ready" if _as_text(stored_frame.get("ocr_text")).strip() else "ocr_empty"
                    stored_frame["analysis_reason"] = "vision_unavailable_ocr_fallback"
                    if analysis_status == 'ocr_ready':
                        server._complete_visual_job(stored_frame, status='completed', phase='completed')
                frame = dict(stored_frame)
            frame["analysis_status"] = analysis_status
            server.experience_metrics.record_visual_frame(
                analysis_status=analysis_status,
                analysis_reason=_as_text(frame.get("analysis_reason"), "vision_client_unavailable"),
                capture_reason=_as_text(frame.get("capture_reason"), "unknown"),
                change_score=frame.get("change_score"),
            )
            await server.sio.emit(ScreenshotEvents.RESULT, server._visual_result_payload(sid, frame), to=sid)
            return

        # OCR is handled by the narrow perception port above. This branch
        # only remains as a guard for future screenshot modes.
        await server.sio.emit(ScreenshotEvents.RESULT, {
            **correlation,
            "error": "UNSUPPORTED_MODE",
            "message": f"mode '{mode}' not implemented",
        }, to=sid)
    server.sio.on(ScreenshotEvents.REQUEST, handler=on_screenshot_request)
