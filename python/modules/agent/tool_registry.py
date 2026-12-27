from __future__ import annotations

import hashlib
import hmac
import logging
import re
import secrets
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Literal

from .permission_receipt import PermissionReceipt
from .planner import canonical_json_bytes
from .tool_result import RiskLevel, ToolResultEnvelope, ToolSource

ToolHandler = Callable[[dict[str, Any]], ToolResultEnvelope | Awaitable[ToolResultEnvelope]]
ContextToolHandler = Callable[
    [dict[str, Any], Any, PermissionReceipt | None, Any],
    ToolResultEnvelope | Awaitable[ToolResultEnvelope],
]
PostconditionVerifier = Callable[[dict[str, Any], Any, Any], Any]
RecheckHandler = Callable[[dict[str, Any], Any], Any]
ExecutionPermitClaims = Callable[[dict[str, Any], Any], str]
_EXECUTION_PERMIT_KEY = secrets.token_bytes(32)
EffectKind = Literal["read", "write", "unknown"]
logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class _ToolExecutionPermit:
    payload: str
    seal: str
    nonce: str


def _canonical_parameters(parameters: dict[str, Any]) -> str:
    return canonical_json_bytes(parameters, path="tool parameters").decode("utf-8")


def _mint_execution_permit(  # pyright: ignore[reportUnusedFunction]
    *,
    tool_name: str,
    parameters: dict[str, Any],
    ctx: Any,
    receipt: PermissionReceipt,
    claims: str,
) -> _ToolExecutionPermit:
    if (
        receipt.decision != "allowed"
        or receipt.reason_code != "user_allowed"
        or receipt.decided_at is None
        or receipt.capability_id != tool_name
    ):
        raise RuntimeError("execution permit requires a fresh matching user decision")
    nonce = secrets.token_urlsafe(18)
    payload = _canonical_parameters({
        "tool_name": tool_name,
        "parameters_sha256": hashlib.sha256(_canonical_parameters(parameters).encode("utf-8")).hexdigest(),
        "context_id": id(ctx),
        "capability_call_id": receipt.capability_call_id,
        "claims": claims,
        "nonce": nonce,
    })
    seal = hmac.new(_EXECUTION_PERMIT_KEY, payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return _ToolExecutionPermit(payload=payload, seal=seal, nonce=nonce)


def _verify_execution_permit(  # pyright: ignore[reportUnusedFunction]
    permit: object,
    *,
    tool_name: str,
    parameters: dict[str, Any],
    ctx: Any,
    receipt: PermissionReceipt | None,
    claims: str,
) -> str | None:
    if not isinstance(permit, _ToolExecutionPermit) or receipt is None:
        return None
    expected_seal = hmac.new(_EXECUTION_PERMIT_KEY, permit.payload.encode("utf-8"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected_seal, permit.seal):
        return None
    expected_payload = _canonical_parameters({
        "tool_name": tool_name,
        "parameters_sha256": hashlib.sha256(_canonical_parameters(parameters).encode("utf-8")).hexdigest(),
        "context_id": id(ctx),
        "capability_call_id": receipt.capability_call_id,
        "claims": claims,
        "nonce": permit.nonce,
    })
    return permit.nonce if hmac.compare_digest(expected_payload, permit.payload) else None

_QUERY_SYNONYMS: dict[str, tuple[str, ...]] = {
    "浏览器": ("browser", "web", "open"),
    "网页": ("browser", "web", "page"),
    "网址": ("url", "browser", "open"),
    "链接": ("url", "link", "open"),
    "文件": ("file", "read", "write"),
    "搜索": ("search", "web", "find"),
    "查找": ("search", "find"),
    "音乐": ("music", "audio", "play"),
    "播放": ("play", "media"),
    "日程": ("calendar", "schedule"),
    "提醒": ("reminder", "schedule"),
    "屏幕": ("screen", "screenshot", "display"),
    "窗口": ("window", "screen"),
}


def _query_terms(query: str) -> set[str]:
    normalized = " ".join((query or "").lower().split())
    terms = set(re.findall(r"[a-z0-9_./:-]{2,}", normalized))
    for run in re.findall(r"[\u4e00-\u9fff]+", normalized):
        if len(run) <= 4:
            terms.add(run)
        terms.update(run[index:index + 2] for index in range(max(0, len(run) - 1)))
    for marker, synonyms in _QUERY_SYNONYMS.items():
        if marker in normalized:
            terms.update(synonyms)
    return terms


@dataclass
class ToolDefinition:
    name: str
    description: str
    source: ToolSource
    parameters: dict[str, Any]
    handler: ToolHandler
    require_confirm: bool = False
    risk_level: RiskLevel = "safe"
    tags: list[str] | None = None
    scopes: list[str] | None = None
    # High-consequence tools may require a fresh interactive decision for
    # every call instead of accepting a persisted tool/scope grant.
    allow_remembered_decision: bool = True
    context_handler: ContextToolHandler | None = None
    execution_permit_claims: ExecutionPermitClaims | None = None
    # Optional local postcondition check. It runs after the handler and only
    # enriches the terminal event; it never adds an interactive confirmation.
    postcondition_verifier: PostconditionVerifier | None = None
    # Optional side-effect-free status probe used by the UI recheck action.
    # It must never repeat the tool's primary effect.
    recheck_handler: RecheckHandler | None = None
    # Appended after the legacy positional fields to preserve plugin ABI.
    # Unknown integrations default conservatively without adding confirmation.
    effect_kind: EffectKind = "unknown"
    # Bounds optional observation work after the primary handler returns.
    # This does not change the tool's execution timeout or approval policy.
    verification_timeout_seconds: float = 5.0

    def __post_init__(self) -> None:
        if self.effect_kind not in {"read", "write", "unknown"}:
            raise ValueError("effect_kind must be read, write, or unknown")
        if self.verification_timeout_seconds <= 0:
            raise ValueError("verification_timeout_seconds must be positive")


def tool_may_change_state(tool: ToolDefinition) -> bool:
    """Classify whether cancellation after dispatch can leave a real effect."""
    return tool.effect_kind != "read"


class ToolRegistry:
    def __init__(self) -> None:
        self._tools: dict[str, ToolDefinition] = {}
        self._availability_checks: dict[str, Callable[[], bool]] = {}
        self._revision = 0

    @property
    def revision(self) -> int:
        return self._revision

    def register(
        self,
        definition: ToolDefinition,
        availability_check: Callable[[], bool] | None = None,
    ) -> None:
        self._tools[definition.name] = definition
        if availability_check is None:
            self._availability_checks.pop(definition.name, None)
        else:
            self._availability_checks[definition.name] = availability_check
        self._revision += 1

    def get(self, name: str) -> ToolDefinition | None:
        return self._tools.get(name)

    def unregister(self, name: str) -> None:
        if self._tools.pop(name, None) is not None:
            self._availability_checks.pop(name, None)
            self._revision += 1

    def list(self) -> list[ToolDefinition]:
        return list(self._tools.values())

    def list_available(self) -> list[ToolDefinition]:
        """Evaluate current advertising availability without changing registration.

        Probes must be synchronous and side-effect-free. A failed probe hides
        only that tool. This view does not authorize execution.
        """
        available: list[ToolDefinition] = []
        for name, tool in self._tools.items():
            availability_check = self._availability_checks.get(name)
            try:
                if availability_check is None or availability_check():
                    available.append(tool)
            except Exception:
                logger.debug("Tool availability check failed for %s", name, exc_info=True)
        return available

    def rank_candidates(self, query: str, *, limit: int = 8) -> list[ToolDefinition]:
        """Rank tool metadata locally without invoking handlers or remote services."""
        clean_query = " ".join((query or "").lower().split())
        if not clean_query or limit <= 0:
            return []
        terms = _query_terms(clean_query)
        ranked: list[tuple[int, int, ToolDefinition]] = []
        for index, tool in enumerate(self.list_available()):
            name = tool.name.lower()
            description = tool.description.lower()
            tags = " ".join(tool.tags or []).lower()
            scopes = " ".join(tool.scopes or []).lower()
            score = 0
            if name in clean_query or clean_query in name:
                score += 20
            for term in terms:
                if term in name:
                    score += 6
                if term in tags:
                    score += 4
                if term in description:
                    score += 2
                if term in scopes:
                    score += 1
            if score > 0:
                ranked.append((score, index, tool))
        ranked.sort(key=lambda item: (-item[0], item[1]))
        return [item[2] for item in ranked[:limit]]

    def list_openai_tools(self) -> list[dict[str, Any]]:
        return [
            {
                "type": "function",
                "function": {
                    "name": tool.name,
                    "description": tool.description,
                    "parameters": tool.parameters,
                },
            }
            for tool in self.list_available()
        ]

    def list_capabilities(self) -> list[dict[str, Any]]:
        kind_map = {
            "builtin": "builtin-tool",
            "plugin": "plugin-tool",
            "mcp": "mcp-tool",
        }
        return [
            {
                "id": tool.name,
                "name": tool.name,
                "description": tool.description,
                "kind": kind_map.get(tool.source, "builtin-tool"),
                "source": tool.source,
                "riskLevel": tool.risk_level,
                "requiresApproval": bool(tool.require_confirm),
                "allowRememberedDecision": bool(tool.allow_remembered_decision),
                "tags": list(tool.tags or []),
                "scopes": list(tool.scopes or []),
                "parameters": tool.parameters,
                # Surface completion observability to the local UI so users
                # can tell whether a state-changing tool has a verifier or a
                # side-effect-free recheck path. This is metadata only and
                # does not add confirmation friction.
                "effectKind": tool.effect_kind,
                "hasPostcondition": tool.postcondition_verifier is not None,
                "hasRecheck": tool.recheck_handler is not None,
                "verificationTimeoutMs": round(tool.verification_timeout_seconds * 1000),
            }
            for tool in self.list_available()
        ]
