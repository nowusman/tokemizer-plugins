from __future__ import annotations

import gzip
import http.client
import json
import os
import re
import time
import urllib.error
import urllib.request
import uuid
from contextvars import ContextVar
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Iterable, Literal, Mapping, Optional
from urllib.parse import urlsplit

_EXACT_RECOVERY_TOOL_NAMES = frozenset(
    {"retrieve_compressed_context", "mcp__tokemizer__retrieve_compressed_context"}
)


def _is_exact_recovery_tool(name: object) -> bool:
    return isinstance(name, str) and name.strip().lower() in _EXACT_RECOVERY_TOOL_NAMES


def _remember_recovery_call(calls: dict[str, str], call_id: Any, name: Any) -> None:
    if isinstance(call_id, str) and call_id and isinstance(name, str):
        if _is_exact_recovery_tool(name):
            calls[call_id] = name
        else:
            calls.pop(call_id, None)


def _remember_openai_recovery_calls(
    message: Mapping[str, Any], calls: dict[str, str]
) -> None:
    tool_calls = message.get("tool_calls")
    if message.get("role") == "assistant" and isinstance(tool_calls, (list, tuple)):
        for call in tool_calls:
            function = call.get("function") if isinstance(call, Mapping) else None
            if isinstance(function, Mapping):
                _remember_recovery_call(calls, call.get("id"), function.get("name"))


CompressionContract = Literal[
    "equivalent_compression",
    "task_scoped_context",
    "intent_preserving",
]
"""Compression contracts accepted by the optimization endpoints.

``equivalent_compression`` keeps every delivered byte reconstructible.
``task_scoped_context`` allows qualified lossy compression when the dropped
slice is recoverable from the durable CCR store. ``intent_preserving`` allows
qualified semantic compression of prose without recovery storage.
"""

ChatCompressionContract = Literal["equivalent_compression", "intent_preserving"]
"""Contracts accepted by :meth:`TokemizerClient.chat_completion`.

The gateway path does not mint a task-scoped session of its own, so it does not
accept ``task_scoped_context``.
"""

SUPPORTED_COMPRESSION_CONTRACTS: frozenset[str] = frozenset(
    {"equivalent_compression", "task_scoped_context", "intent_preserving"}
)
SUPPORTED_CHAT_COMPRESSION_CONTRACTS: frozenset[str] = frozenset(
    {"equivalent_compression", "intent_preserving"}
)
_GZIP_MIN_BYTES = 2048
_GZIP_MAX_BYTES = 128 * 1024 * 1024
_wrapper_timeout: ContextVar[tuple[object, float] | None] = ContextVar(
    "tokemizer_wrapper_timeout", default=None
)


class TokemizerError(RuntimeError):
    pass


def _access_policy_version(status: int, version: str) -> str:
    if status != 204 or not re.fullmatch(r"[a-f0-9]{64}", version):
        raise TokemizerError("Workspace access could not be verified.")
    return version


class _RejectRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _agent_base_url() -> str:
    origin = urlsplit(os.environ.get("TOKEMIZER_AGENT_ORIGIN", "https://www.tokemizer.com"))
    if (
        not origin.hostname
        or origin.port == 0
        or origin.username is not None
        or origin.password is not None
        or origin.path not in ("", "/")
        or origin.query
        or origin.fragment
        or (
            origin.scheme != "https"
            and not (
                origin.scheme == "http"
                and origin.hostname in ("localhost", "127.0.0.1", "::1")
            )
        )
    ):
        raise ValueError("Choose an HTTPS Tokemizer origin.")
    return f"{origin.scheme}://{origin.netloc}/api/v1"


def protect(content: str) -> str:
    """Enclose text in <protect> tags so the Tokemizer pipeline preserves it byte-for-byte.

    The optimizer pipeline detects <protect>...</protect> blocks via critical_spans
    at Level 0 criticality, bypassing all compression passes and restoring the exact
    enclosed text into the final prompt.
    """
    return f"<protect>{content}</protect>"


def _validate_compression_contract(
    value: str | None,
    *,
    allowed: frozenset[str],
) -> str | None:
    """Reject an unsupported contract before it reaches the server."""

    if value is None:
        return None
    if value not in allowed:
        raise ValueError(
            f"Unsupported compression_contract {value!r}. "
            f"Supported values: {', '.join(sorted(allowed))}."
        )
    return value


def _should_gzip(path: str, body: bytes) -> bool:
    if len(body) < _GZIP_MIN_BYTES or len(body) > _GZIP_MAX_BYTES:
        return False
    return path.startswith("/optimize") or path.startswith("/llm/")


@dataclass
class TokemizerSession:
    """Persistent session/workspace scope for repeated calls.

    audit_v2.md R3 requires the SDK to expose explicit
    ``session_id`` / ``workspace_key`` persistence so an opting-in
    client can round-trip the value across requests without manually
    threading it. The session is process-local; server scope lives
    in the durable CCR store.
    """

    session_id: Optional[str] = None
    workspace_key: Optional[str] = None
    conversation_id: Optional[str] = None

    def as_payload(self, *, include_conversation_id: bool = True) -> dict[str, Any]:
        payload: dict[str, Any] = {}
        if self.session_id:
            payload["session_id"] = self.session_id
        if self.workspace_key:
            payload["workspace_key"] = self.workspace_key
        if include_conversation_id and self.conversation_id:
            payload["conversation_id"] = self.conversation_id
        return payload


@dataclass
class TokemizerClient:
    base_url: str
    api_key: str
    optimization_mode: str = "balanced"
    content_hint: str = "auto"
    caller_id: str | None = None
    timeout: float | None = None
    _session: TokemizerSession = field(default_factory=TokemizerSession)
    follow_redirects: bool = True

    def __post_init__(self) -> None:
        if not self._session.session_id:
            self._session.session_id = f"tokemizer-{uuid.uuid4().hex}"

    @staticmethod
    def protect(content: str) -> str:
        """Enclose text in <protect> tags so the Tokemizer pipeline preserves it byte-for-byte."""
        return protect(content)

    # ------------------------------------------------------------------
    # R3: session persistence
    # ------------------------------------------------------------------
    def set_session(
        self,
        *,
        session_id: Optional[str] = None,
        workspace_key: Optional[str] = None,
        conversation_id: Optional[str] = None,
    ) -> TokemizerSession:
        """Persist session/workspace/conversation scope for subsequent calls.

        An empty argument clears that field. ``None`` is the explicit
        "do not change" sentinel; passing ``""`` clears the field.
        """
        if session_id is not None:
            self._session.session_id = session_id or None
        if workspace_key is not None:
            self._session.workspace_key = workspace_key or None
        if conversation_id is not None:
            self._session.conversation_id = conversation_id or None
        return self._session

    def get_session(self) -> TokemizerSession:
        """Return the currently bound session scope."""

        return self._session

    def _session_payload(
        self, *, include_conversation_id: bool = True
    ) -> dict[str, Any]:
        return self._session.as_payload(include_conversation_id=include_conversation_id)

    def _has_retrievable_scope(
        self,
        *,
        session_id: str | None = None,
        workspace_key: str | None = None,
    ) -> bool:
        return bool(
            session_id
            or workspace_key
            or self._session.session_id
            or self._session.workspace_key
        )

    def _resolved_compression_contract(
        self,
        compression_contract: CompressionContract | None,
        *,
        session_id: str | None = None,
        workspace_key: str | None = None,
        omit_when_unscoped: bool = False,
    ) -> str | None:
        """Default task_scoped when a bound session/workspace can retrieve CCR.

        An explicit contract, including equivalent_compression, is passed through.
        One-shot calls without scope stay equivalent; specialized helpers omit
        the field when unscoped so the dedicated endpoint can still mint a scope.
        """
        if compression_contract is not None:
            return _validate_compression_contract(
                compression_contract,
                allowed=SUPPORTED_COMPRESSION_CONTRACTS,
            )
        if self._has_retrievable_scope(
            session_id=session_id, workspace_key=workspace_key
        ):
            return "task_scoped_context"
        if omit_when_unscoped:
            return None
        return "equivalent_compression"

    def _resolved_caller_id(self, caller_id: str | None) -> str | None:
        resolved = self.caller_id if caller_id is None else caller_id
        if not isinstance(resolved, str):
            return None
        cleaned = resolved.strip()
        return cleaned or None

    def optimize_prompt(
        self,
        prompt: str,
        *,
        optimization_mode: str | None = None,
        compression_contract: CompressionContract | None = None,
        content_hint: str | None = None,
        query: str | None = None,
        segment_spans: list[Mapping[str, Any]] | None = None,
        custom_canonicals: Mapping[str, str] | None = None,
        workspace_key: str | None = None,
        session_id: str | None = None,
        deadline_ms: int | None = None,
        target_provider: str | None = None,
        target_model: str | None = None,
        target_expected_response_tokens: int = 0,
        semantic_threshold: float | None = None,
        include_reduction_explain: bool = False,
        include_prompt_health_score: bool = False,
        include_context_quality: bool = False,
        activity_hint: str | None = None,
        prompt_retention: bool = True,
        remove_pii: bool = True,
        caller_id: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "prompt": prompt,
            "optimization_mode": optimization_mode or self.optimization_mode,
            "prompt_retention": prompt_retention,
            "remove_pii": remove_pii,
            "compression_contract": self._resolved_compression_contract(
                compression_contract,
                session_id=session_id,
                workspace_key=workspace_key,
            ),
            "content_hint": content_hint or self.content_hint,
            "target_expected_response_tokens": target_expected_response_tokens,
            "include_reduction_explain": include_reduction_explain,
            "include_prompt_health_score": include_prompt_health_score,
            "include_context_quality": include_context_quality,
        }
        if query:
            payload["query"] = query
        if segment_spans is not None:
            payload["segment_spans"] = segment_spans
        if custom_canonicals is not None:
            payload["custom_canonicals"] = dict(custom_canonicals)
        payload.update(self._session_payload(include_conversation_id=False))
        if workspace_key:
            payload["workspace_key"] = workspace_key
        if session_id:
            payload["session_id"] = session_id
        if deadline_ms is not None:
            payload["deadline_ms"] = deadline_ms
        if target_provider:
            payload["target_provider"] = target_provider
        if target_model:
            payload["target_model"] = target_model
        if semantic_threshold is not None:
            payload["semantic_threshold"] = semantic_threshold
        if activity_hint:
            payload["activity_hint"] = activity_hint
        resolved_caller_id = self._resolved_caller_id(caller_id)
        if resolved_caller_id:
            payload["caller_id"] = resolved_caller_id
        return self._post("/optimize", payload)

    def optimize_prompts(
        self,
        prompts: list[str],
        *,
        name: str | None = None,
        optimization_mode: str | None = None,
        compression_contract: CompressionContract | None = None,
        content_hint: str | None = None,
        query: str | None = None,
        segment_spans: list[Mapping[str, Any]] | None = None,
        custom_canonicals: Mapping[str, str] | None = None,
        workspace_key: str | None = None,
        session_id: str | None = None,
        deadline_ms: int | None = None,
        target_provider: str | None = None,
        target_model: str | None = None,
        target_expected_response_tokens: int = 0,
        semantic_threshold: float | None = None,
        include_reduction_explain: bool = False,
        include_context_quality: bool = False,
        activity_hint: str | None = None,
        prompt_retention: bool = True,
        remove_pii: bool = True,
        caller_id: str | None = None,
    ) -> dict[str, Any]:
        """Optimize a batch through the same ``/optimize`` contract."""

        payload: dict[str, Any] = {
            "prompts": prompts,
            "optimization_mode": optimization_mode or self.optimization_mode,
            "prompt_retention": prompt_retention,
            "remove_pii": remove_pii,
            "compression_contract": self._resolved_compression_contract(
                compression_contract,
                session_id=session_id,
                workspace_key=workspace_key,
            ),
            "content_hint": content_hint or self.content_hint,
            "target_expected_response_tokens": target_expected_response_tokens,
            "include_reduction_explain": include_reduction_explain,
            "include_context_quality": include_context_quality,
        }
        if name:
            payload["name"] = name
        if query:
            payload["query"] = query
        if segment_spans is not None:
            payload["segment_spans"] = segment_spans
        if custom_canonicals is not None:
            payload["custom_canonicals"] = dict(custom_canonicals)
        payload.update(self._session_payload(include_conversation_id=False))
        if workspace_key:
            payload["workspace_key"] = workspace_key
        if session_id:
            payload["session_id"] = session_id
        if deadline_ms is not None:
            payload["deadline_ms"] = deadline_ms
        if target_provider:
            payload["target_provider"] = target_provider
        if target_model:
            payload["target_model"] = target_model
        if semantic_threshold is not None:
            payload["semantic_threshold"] = semantic_threshold
        if activity_hint:
            payload["activity_hint"] = activity_hint
        resolved_caller_id = self._resolved_caller_id(caller_id)
        if resolved_caller_id:
            payload["caller_id"] = resolved_caller_id
        return self._post("/optimize", payload)

    def optimize_coding_context(
        self,
        coding_context: Mapping[str, Any],
        *,
        optimization_mode: str | None = None,
        compression_contract: CompressionContract | None = None,
        query: str | None = None,
        session_id: str | None = None,
        workspace_key: str | None = None,
        target_provider: str | None = None,
        target_model: str | None = None,
        target_context_window_tokens: int | None = None,
        target_expected_response_tokens: int = 0,
        deadline_ms: int | None = None,
        use_streaming_cache: bool | None = None,
        include_session_memory: bool = False,
        include_reduction_explain: bool = False,
        reversible_records: bool = False,
        prompt_retention: bool = True,
        remove_pii: bool = True,
    ) -> dict[str, Any]:
        resolved_contract = self._resolved_compression_contract(
            compression_contract,
            session_id=session_id,
            workspace_key=workspace_key,
            omit_when_unscoped=True,
        )
        payload: dict[str, Any] = {
            "coding_context": dict(coding_context),
            "optimization_mode": optimization_mode or self.optimization_mode,
            "prompt_retention": prompt_retention,
            "remove_pii": remove_pii,
            "target_expected_response_tokens": target_expected_response_tokens,
            "use_streaming_cache": (
                resolved_contract != "equivalent_compression"
                if use_streaming_cache is None
                else use_streaming_cache
            ),
            "include_session_memory": include_session_memory,
            "include_reduction_explain": include_reduction_explain,
        }
        if reversible_records:
            payload["reversible_records"] = reversible_records
        if resolved_contract is not None:
            payload["compression_contract"] = resolved_contract
        payload.update(self._session_payload(include_conversation_id=False))
        if query:
            payload["query"] = query
        if session_id:
            payload["session_id"] = session_id
        if workspace_key:
            payload["workspace_key"] = workspace_key
        optional_values = {
            "target_provider": target_provider,
            "target_model": target_model,
            "target_context_window_tokens": target_context_window_tokens,
            "deadline_ms": deadline_ms,
        }
        payload.update(
            {key: value for key, value in optional_values.items() if value is not None}
        )
        return self._post("/optimize/coding-context", payload)

    def optimize_tool_output(
        self,
        text: str,
        *,
        tool_name: str | None = None,
        command: str | None = None,
        exit_code: int | None = None,
        mode: str | None = None,
        query: str | None = None,
        optimization_mode: str | None = None,
        compression_contract: CompressionContract | None = None,
        workspace_key: str | None = None,
        session_id: str | None = None,
        include_context_quality: bool = False,
        deadline_ms: int | None = None,
        previous_tool_output_hash: str | None = None,
        previous_tool_output_delivery_hash: str | None = None,
        prompt_retention: bool = True,
        remove_pii: bool = True,
        caller_id: str | None = None,
    ) -> dict[str, Any]:
        """Optimize a tool/CLI result before flattening it into a prompt.

        The source hash is sufficient for unchanged-output reuse. Use
        ``set_session(...)`` to bind a scope once; this helper forwards it
        automatically.
        """
        payload: dict[str, Any] = {
            "text": text,
            "include_context_quality": include_context_quality,
            "prompt_retention": prompt_retention,
            "remove_pii": remove_pii,
        }
        resolved_contract = self._resolved_compression_contract(
            compression_contract,
            session_id=session_id,
            workspace_key=workspace_key,
            omit_when_unscoped=True,
        )
        if resolved_contract is not None:
            payload["compression_contract"] = resolved_contract
        if tool_name:
            payload["tool_name"] = tool_name
        if command:
            payload["command"] = command
        if exit_code is not None:
            payload["exit_code"] = exit_code
        if mode:
            payload["mode"] = mode
        if query:
            payload["query"] = query
        if optimization_mode:
            payload["optimization_mode"] = optimization_mode
        payload.update(self._session_payload(include_conversation_id=False))
        if workspace_key:
            payload["workspace_key"] = workspace_key
        if session_id:
            payload["session_id"] = session_id
        if deadline_ms is not None:
            payload["deadline_ms"] = deadline_ms
        if previous_tool_output_hash:
            payload["previous_tool_output_hash"] = previous_tool_output_hash
        if previous_tool_output_delivery_hash:
            payload["previous_tool_output_delivery_hash"] = previous_tool_output_delivery_hash
        resolved_caller_id = self._resolved_caller_id(caller_id)
        if resolved_caller_id:
            payload["caller_id"] = resolved_caller_id
        return self._post("/optimize/tool-output", payload)

    def optimize_file_context(
        self,
        source_id: str,
        content: str,
        *,
        language: str | None = None,
        previous_content: str | None = None,
        previous_hash: str | None = None,
        compression_contract: CompressionContract | None = None,
        workspace_key: str | None = None,
        session_id: str | None = None,
        query: str | None = None,
        task: str | None = None,
        deadline_ms: int | None = None,
        prompt_retention: bool = True,
        remove_pii: bool = True,
    ) -> dict[str, Any]:
        """Optimize a file-context unit with optional delta hints.

        audit_v2.md R18: the helper carries ``previous_content`` /
        ``previous_hash`` so unchanged content reuses a stored compact
        representation and a changed file sends only its delta.
        """
        payload: dict[str, Any] = {
            "source_id": source_id,
            "content": content,
            "prompt_retention": prompt_retention,
            "remove_pii": remove_pii,
        }
        resolved_contract = self._resolved_compression_contract(
            compression_contract,
            session_id=session_id,
            workspace_key=workspace_key,
            omit_when_unscoped=True,
        )
        if resolved_contract is not None:
            payload["compression_contract"] = resolved_contract
        if language:
            payload["language"] = language
        if previous_content is not None:
            payload["previous_content"] = previous_content
        if previous_hash:
            payload["previous_hash"] = previous_hash
        payload.update(self._session_payload(include_conversation_id=False))
        if workspace_key:
            payload["workspace_key"] = workspace_key
        if session_id:
            payload["session_id"] = session_id
        if query:
            payload["query"] = query
        if task:
            payload["task"] = task
        if deadline_ms is not None:
            payload["deadline_ms"] = deadline_ms
        return self._post("/optimize/file-context", payload)

    def read_workspace_context(
        self,
        root: str | Path,
        paths: str | Path | Iterable[str | Path],
        *,
        query: str,
        workspace_key: str | None = None,
        session_id: str | None = None,
        deadline_ms: int | None = None,
        prompt_retention: bool = True,
        remove_pii: bool = True,
        include_receipt: bool = True,
    ) -> dict[str, Any]:
        """Read selected files. Use include_receipt=False for model-facing tool replies."""
        from .workspace import repository_bundle, repository_source_id, workspace_inputs

        if not query.strip():
            raise ValueError("A workspace context read requires a query")
        local_scope, files = workspace_inputs(root, (paths,) if isinstance(paths, (str, Path)) else paths)
        if len(files) == 1:
            source_id, content = files[0]
            language = None
        else:
            source_id, content, language = repository_source_id(files), repository_bundle(files), "repository"
        scope = workspace_key or self._session.workspace_key or local_scope
        result = self.optimize_file_context(
            source_id,
            content,
            language=language,
            compression_contract="task_scoped_context",
            workspace_key=scope,
            session_id=session_id,
            query=query,
            deadline_ms=deadline_ms,
            prompt_retention=prompt_retention,
            remove_pii=remove_pii,
        )
        if not include_receipt:
            return {"optimized_output": result["optimized_output"]}
        return {**result, "workspace_key": scope}

    def retrieve_source_lines(
        self,
        marker: str,
        *,
        start_line: int,
        end_line: int,
        path: str | None = None,
        workspace_key: str | None = None,
        session_id: str | None = None,
        remove_pii: bool = True,
        include_receipt: bool = True,
    ) -> dict[str, Any]:
        """Read a 1-based inclusive range from an archived source revision."""
        scope = self._session_payload(include_conversation_id=False)
        if workspace_key:
            scope["workspace_key"] = workspace_key
        if session_id:
            scope["session_id"] = session_id
        if not (scope.get("workspace_key") or scope.get("session_id")):
            raise TokemizerError("retrieve_source_lines requires workspace_key or session_id")
        payload = {"marker": marker, "start_line": start_line, "end_line": end_line, "remove_pii": remove_pii, **scope}
        if path is not None:
            payload["path"] = path
        result = self._post("/ccr/retrieve", payload)
        return result if include_receipt else {"original_text": result["original_text"]}

    def agentic_chat(
        self,
        messages: list[Mapping[str, Any]],
        *,
        provider: str,
        model: str,
        optimization_mode: str | None = None,
        compression_contract: CompressionContract | None = None,
        workspace_key: str | None = None,
        session_id: str | None = None,
        target_provider: str | None = None,
        target_model: str | None = None,
        deadline_ms: int | None = None,
        optimize_non_tool_messages: bool = False,
        retrieval_handles: Iterable[str] | None = None,
        prompt_retention: bool = True,
        remove_pii: bool = True,
    ) -> dict[str, Any]:
        """Prepare an optimized, provider-ready agentic chat history.

        Tool results use the dedicated endpoint. Other role envelopes remain
        unchanged unless ``optimize_non_tool_messages`` is explicitly enabled.
        Retrieval is also explicit: only ``retrieval_handles`` emitted by a
        tool result are restored, in place, into that same tool envelope.

        audit_v2.md R16: agentic helpers compress tool results before
        history assembly and surface the receipt + manifest.
        """
        if not messages:
            raise TokemizerError("agentic_chat requires at least one message")
        started_at = time.monotonic()
        selected_handles = {
            str(handle).strip()
            for handle in (retrieval_handles or ())
            if str(handle).strip()
        }
        optimized_messages: list[dict[str, Any]] = []
        optimization_receipts: list[dict[str, Any]] = []
        tool_manifests: list[tuple[int, str, list[dict[str, Any]]]] = []
        tool_responses_by_exact_input: dict[tuple[str, ...], dict[str, Any]] = {}
        recovery_calls: dict[str, str] = {}
        effective_session_id = session_id
        resolved_optimization_mode = optimization_mode or self.optimization_mode
        effective_compression_contract = (
            self._resolved_compression_contract(
                compression_contract,
                session_id=session_id,
                workspace_key=workspace_key,
            )
            or "equivalent_compression"
        )
        for message in messages:
            _remember_openai_recovery_calls(message, recovery_calls)
            role = str(message.get("role") or "")
            content = message.get("content")
            tool_name = message.get("tool_name") or message.get("name")
            is_tool_result = role == "tool" or (
                role == "function" and _is_exact_recovery_tool(tool_name)
            )
            call_id = message.get("tool_call_id")
            if role == "tool" and isinstance(call_id, str):
                tool_name = recovery_calls.get(call_id, tool_name)
            command = message.get("command")
            tool_output = message.get("tool_output")
            if tool_output is None and is_tool_result:
                tool_output = content
            if is_tool_result and isinstance(tool_output, str) and tool_output:
                tool_mode = str(message.get("mode") or "general")
                tool_query = str(message.get("query") or "")
                exact_input_key = (
                    str(tool_output),
                    str(tool_name or ""),
                    str(command or ""),
                    tool_mode,
                    tool_query,
                    str(message.get("source_id") or ""),
                    str(message.get("path") or ""),
                    str(message.get("version") or message.get("content_version") or ""),
                    resolved_optimization_mode,
                    str(compression_contract or ""),
                    str(workspace_key or ""),
                )
                tool_resp = tool_responses_by_exact_input.get(exact_input_key)
                reused_exact_input = tool_resp is not None
                if tool_resp is None:
                    tool_resp = self.optimize_tool_output(
                        str(tool_output),
                        tool_name=str(tool_name) if tool_name else None,
                        command=str(command) if command else None,
                        mode=tool_mode,
                        query=tool_query,
                        optimization_mode=resolved_optimization_mode,
                        compression_contract=compression_contract,
                        workspace_key=workspace_key,
                        session_id=effective_session_id,
                        deadline_ms=deadline_ms,
                        prompt_retention=prompt_retention,
                        remove_pii=remove_pii,
                    )
                    tool_responses_by_exact_input[exact_input_key] = tool_resp
                response_session_id = str(tool_resp.get("session_id") or "").strip()
                if response_session_id:
                    effective_session_id = response_session_id
                response_contract = str(
                    tool_resp.get("compression_contract") or ""
                ).strip()
                if response_contract:
                    effective_compression_contract = response_contract
                optimized_tool_output = str(
                    tool_resp.get("optimized_output") or tool_output
                )
                omission_manifest = [
                    dict(entry)
                    for entry in (tool_resp.get("omission_manifest") or [])
                    if isinstance(entry, Mapping)
                ]
                optimized_message = dict(message)
                optimized_message.pop("tool_output", None)
                optimized_message["content"] = optimized_tool_output
                optimized_messages.append(optimized_message)
                message_index = len(optimized_messages) - 1
                if omission_manifest:
                    tool_manifests.append((message_index, tool_output, omission_manifest))
                optimization_receipts.append(
                    {
                        "kind": "tool_output",
                        "compression_decision": tool_resp.get("compression_decision"),
                        "proof_receipt": tool_resp.get("proof_receipt"),
                        "omission_manifest": list(omission_manifest),
                        "reused_exact_input": reused_exact_input,
                    }
                )
            elif optimize_non_tool_messages and isinstance(content, str) and content:
                prompt_resp = self.optimize_prompt(
                    content,
                    optimization_mode=resolved_optimization_mode,
                    compression_contract=compression_contract,
                    workspace_key=workspace_key,
                    session_id=effective_session_id,
                    target_provider=target_provider or provider,
                    target_model=target_model or model,
                    deadline_ms=deadline_ms,
                    prompt_retention=prompt_retention,
                    remove_pii=remove_pii,
                )
                optimized_content = str(prompt_resp.get("optimized_output") or content)
                optimized_message = dict(message)
                optimized_message["content"] = optimized_content
                optimized_messages.append(optimized_message)
                prompt_stats = prompt_resp.get("stats")
                if not isinstance(prompt_stats, Mapping):
                    prompt_stats = {}
                optimization_receipts.append(
                    {
                        "kind": "prompt",
                        "compression_decision": prompt_resp.get("compression_decision"),
                        "proof_receipt": prompt_stats.get("proof_receipt"),
                        "omission_manifest": (
                            prompt_stats.get("omission_manifest") or []
                        ),
                    }
                )
            else:
                optimized_messages.append(dict(message))

        retrieval = self._empty_retrieval_result()
        if selected_handles:
            effective_workspace = workspace_key or self._session.workspace_key
            effective_session = effective_session_id or self._session.session_id
            if not effective_workspace and not effective_session:
                raise TokemizerError(
                    "agentic_chat retrieval_handles require workspace_key or session_id"
                )
            selected_entries: list[dict[str, Any]] = []
            seen_handles: set[str] = set()
            for _message_index, _source, manifest in tool_manifests:
                for entry in manifest:
                    handle = str(entry.get("retrieval_handle") or "").strip()
                    if handle in selected_handles and handle not in seen_handles:
                        selected_entries.append(entry)
                        seen_handles.add(handle)
            unknown_handles = sorted(selected_handles - seen_handles)
            if unknown_handles:
                raise TokemizerError(
                    "retrieval handles were not emitted by a tool result: "
                    + ", ".join(unknown_handles)
                )
            retrieval = self.retrieve(
                selected_entries,
                remove_pii=remove_pii,
                workspace_key=effective_workspace,
                session_id=effective_session,
            )
            missing = retrieval.get("missing") or []
            if missing:
                raise TokemizerError(
                    "one or more selected retrieval handles did not resolve"
                )
            restored_by_handle = {
                str(item["marker"]): item["original_text"]
                for item in retrieval.get("items") or []
                if isinstance(item, Mapping) and item.get("marker") and isinstance(item.get("original_text"), str)
            }
            for message_index, source, manifest in tool_manifests:
                restored = str(optimized_messages[message_index].get("content") or "")
                for entry in manifest:
                    handle = str(entry.get("retrieval_handle") or "").strip()
                    if handle not in selected_handles:
                        continue
                    original_text = restored_by_handle.get(handle)
                    if original_text is None:
                        raise TokemizerError(f"selected retrieval handle could not be restored: {handle}")
                    if original_text == source or entry.get("transform") in (
                        "tool_output_progressive_archive", "dense_payload_preview",
                    ):
                        # Whole archives may differ from the input after tenant redaction.
                        restored = original_text
                        break
                    if handle in restored:
                        # Support a receipt from an older server with inline recovery.
                        restored = restored.replace(handle, original_text)
                    elif original_text and original_text not in restored:
                        restored = "\n\n".join(filter(None, (restored.rstrip(), original_text)))
                optimized_messages[message_index]["content"] = restored

        elapsed_ms = max((time.monotonic() - started_at) * 1000.0, 0.0)
        return {
            "provider": provider,
            "model": model,
            "compression_contract": effective_compression_contract,
            "session_id": effective_session_id or self._session.session_id,
            "messages": optimized_messages,
            "retrieval": retrieval,
            "stats": {
                "retrieved_tokens": int(retrieval.get("retrieved_tokens") or 0),
                "retrieval_time_ms": float(retrieval.get("retrieval_time_ms") or 0.0),
                "elapsed_ms": round(elapsed_ms, 3),
                "deadline_ms": deadline_ms,
            },
            "tokemizer_receipts": optimization_receipts,
        }

    def retrieve(
        self,
        omission_manifest: Iterable[Mapping[str, Any]],
        *,
        workspace_key: str | None = None,
        session_id: str | None = None,
        remove_pii: bool = True,
    ) -> dict[str, Any]:
        """Resolve an omission manifest through the durable CCR store.

        audit_v2.md R3 requires the SDK to support retrieval as part
        of the same lifecycle. The complete batch response is returned so
        expired/out-of-scope entries cannot be mistaken for an empty success.
        """
        entries = list(omission_manifest or [])
        if not entries:
            return self._empty_retrieval_result()
        effective_workspace = workspace_key or self._session.workspace_key
        effective_session = session_id or self._session.session_id
        if not effective_workspace and not effective_session:
            raise TokemizerError("retrieve requires workspace_key or session_id")
        payload: dict[str, Any] = {
            "omission_manifest": entries,
            "remove_pii": remove_pii,
        }
        payload.update(self._session_payload(include_conversation_id=False))
        if effective_workspace:
            payload["workspace_key"] = effective_workspace
        if effective_session:
            payload["session_id"] = effective_session
        response = self._post("/optimize/retrieve", payload)
        return {
            "items": [
                dict(item)
                for item in (response.get("items") or [])
                if isinstance(item, Mapping)
            ],
            "missing": [
                dict(item)
                for item in (response.get("missing") or [])
                if isinstance(item, Mapping)
            ],
            "retrieved_tokens": int(response.get("retrieved_tokens") or 0),
            "retrieval_time_ms": float(response.get("retrieval_time_ms") or 0.0),
        }

    @staticmethod
    def _empty_retrieval_result() -> dict[str, Any]:
        return {
            "items": [],
            "missing": [],
            "retrieved_tokens": 0,
            "retrieval_time_ms": 0.0,
        }

    def chat_completion(
        self,
        prompt: str,
        *,
        provider: str,
        model: str,
        llm_api_key: str | None = None,
        profile_name: str | None = None,
        optimization_mode: str | None = None,
        content_hint: str | None = None,
        segment_spans: list[Mapping[str, Any]] | None = None,
        query: str | None = None,
        custom_canonicals: Mapping[str, str] | None = None,
        include_reduction_explain: bool = False,
        instruction: str | None = None,
        compression_contract: ChatCompressionContract | None = None,
        workspace_key: str | None = None,
        session_id: str | None = None,
        conversation_id: str | None = None,
        no_cache: bool = False,
        debug_explain_gateway: bool = False,
        turn_context: Mapping[str, Any] | None = None,
        reasoning_effort: str | None = None,
        deadline_ms: int | None = None,
        prompt_retention: bool = True,
        remove_pii: bool = True,
        caller_id: str | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "prompt": prompt,
            "provider": provider,
            "model": model,
            "optimization_mode": optimization_mode or self.optimization_mode,
            "prompt_retention": prompt_retention,
            "remove_pii": remove_pii,
            "content_hint": content_hint or self.content_hint,
            "compression_contract": _validate_compression_contract(
                compression_contract,
                allowed=SUPPORTED_CHAT_COMPRESSION_CONTRACTS,
            )
            or "equivalent_compression",
            "include_reduction_explain": include_reduction_explain,
            "no_cache": no_cache,
            "debug_explain_gateway": debug_explain_gateway,
        }
        if llm_api_key:
            payload["api_key"] = llm_api_key
        if profile_name:
            payload["profile_name"] = profile_name
        if segment_spans is not None:
            payload["segment_spans"] = segment_spans
        if query:
            payload["query"] = query
        if custom_canonicals is not None:
            payload["custom_canonicals"] = dict(custom_canonicals)
        if instruction:
            payload["instruction"] = instruction
        payload.update(self._session_payload())
        if workspace_key:
            payload["workspace_key"] = workspace_key
        if session_id:
            payload["session_id"] = session_id
        if conversation_id:
            payload["conversation_id"] = conversation_id
        if turn_context is not None:
            payload["turn_context"] = dict(turn_context)
        if reasoning_effort:
            payload["reasoning_effort"] = reasoning_effort
        if deadline_ms is not None:
            payload["deadline_ms"] = deadline_ms
        resolved_caller_id = self._resolved_caller_id(caller_id)
        if resolved_caller_id:
            payload["caller_id"] = resolved_caller_id
        return self._post("/llm/chat-completion", payload)

    # ========== Prompt Retention ==========

    def delete_history_record_prompts(self, optimization_id: str) -> dict[str, Any]:
        """Clear one history record's stored prompt text."""

        return self._request("DELETE", f"/history/{optimization_id}/prompts")

    def delete_selected_history_prompts(
        self,
        ids: Iterable[str],
    ) -> dict[str, Any]:
        """Clear stored prompt text for up to 500 owned history records."""

        return self._request(
            "POST",
            "/history/prompts/delete-selected",
            {"ids": list(ids)},
        )

    def start_prompt_deletion_job(self) -> dict[str, Any]:
        """Queue account-wide deletion of every stored prompt text record.

        Measurement metadata is preserved. An unfinished job is reused rather
        than restarted, so the deletion window is never silently widened.
        """

        return self._request("POST", "/history/prompt-deletion-jobs")

    def get_prompt_deletion_job(self, job_id: str) -> dict[str, Any]:
        """Read one account-wide deletion job."""

        return self._request("GET", f"/history/prompt-deletion-jobs/{job_id}")

    def list_prompt_deletion_jobs(self, limit: int = 50) -> dict[str, Any]:
        """List recent deletion jobs and the remaining stored prompt records."""

        return self._request("GET", f"/history/prompt-deletion-jobs?limit={int(limit)}")

    def retry_prompt_deletion_job(self, job_id: str) -> dict[str, Any]:
        """Resume a failed account-wide deletion under its original cutoff."""

        return self._request("POST", f"/history/prompt-deletion-jobs/{job_id}/retry")

    def _post(
        self,
        path: str,
        payload: Mapping[str, Any],
    ) -> dict[str, Any]:
        return self._request("POST", path, payload)

    def _build_request(
        self,
        method: str,
        path: str,
        payload: Mapping[str, Any] | None = None,
    ) -> urllib.request.Request:
        body = json.dumps(payload).encode("utf-8") if payload is not None else None
        headers = {
            "Content-Type": "application/json",
            "X-API-Key": self.api_key,
        }
        if body is not None and _should_gzip(path, body):
            body = gzip.compress(body)
            headers["Content-Encoding"] = "gzip"
        return urllib.request.Request(
            f"{self.base_url.rstrip('/')}{path}",
            data=body,
            headers=headers,
            method=method,
        )

    def _request(
        self,
        method: str,
        path: str,
        payload: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        request = self._build_request(method, path, payload)
        open_kwargs: dict[str, Any] = {}
        if self.timeout is not None:
            open_kwargs["timeout"] = self.timeout
        elif (default := _wrapper_timeout.get()) is not None and default[0] is self:
            open_kwargs["timeout"] = default[1]
        try:
            open_request = (
                urllib.request.urlopen
                if self.follow_redirects
                else urllib.request.build_opener(
                    _RejectRedirects(),
                ).open
            )
            with open_request(request, **open_kwargs) as response:
                if method == "GET" and path == "/optimize":
                    return {
                        "policy_version": _access_policy_version(
                            response.status,
                            response.headers.get("X-Tokemizer-Policy-Version", ""),
                        )
                    }
                return json.loads(response.read().decode("utf-8"))
        except TimeoutError as exc:
            raise TokemizerError("Tokemizer request timed out") from exc
        except urllib.error.HTTPError as exc:
            try:
                detail = exc.read().decode("utf-8", "replace")
            except (http.client.HTTPException, OSError):
                detail = "unreadable response"
            raise TokemizerError(
                f"Tokemizer request failed ({exc.code}): {detail}"
            ) from exc
        except urllib.error.URLError as exc:
            raise TokemizerError(f"Tokemizer request failed: {exc}") from exc
        except (http.client.HTTPException, json.JSONDecodeError, UnicodeDecodeError) as exc:
            raise TokemizerError("Tokemizer request failed: unreadable response") from exc
        except OSError as exc:
            raise TokemizerError(f"Tokemizer request failed: {exc}") from exc
