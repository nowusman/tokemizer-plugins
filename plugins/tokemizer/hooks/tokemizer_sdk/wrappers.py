"""Drop-in wrappers that compress through Tokemizer, then call the original client."""

from __future__ import annotations

import asyncio
import inspect
import os
from collections.abc import Iterable
from dataclasses import dataclass, field
from threading import Event
from typing import Any, Callable, Mapping

from .client import (
    TokemizerClient,
    TokemizerError,
    _is_exact_recovery_tool,
    _remember_openai_recovery_calls,
    _remember_recovery_call,
    _wrapper_timeout,
)

_EXACT_ROLES = {"system", "developer"}
_TEXT_PARTS = {"text", "input_text"}
_WRAPPER_TIMEOUT_SECONDS = 30.0


class _CompressionDown(Exception):
    pass


@dataclass
class CompressionCounters:
    """Local totals from optimize responses. Nothing is stored on the server."""

    total_tokens_saved: int = 0
    calls: int = 0
    history: list[dict[str, int]] = field(default_factory=list)
    _original_tokens: int = 0

    @property
    def ratio(self) -> float:
        if self._original_tokens <= 0:
            return 0.0
        return self.total_tokens_saved / self._original_tokens

    def add(self, response: Mapping[str, Any]) -> None:
        original, optimized, saved = _token_fields(response)
        self.calls += 1
        self.total_tokens_saved += saved
        self._original_tokens += original
        self.history.append(
            {
                "original_tokens": original,
                "optimized_tokens": optimized,
                "token_savings": saved,
            }
        )


def compression_unavailable(exc: TokemizerError) -> bool:
    """True for transport failures, unreadable replies, and retryable HTTP errors."""

    text = str(exc)
    marker = "Tokemizer request failed ("
    if marker in text:
        try:
            code = int(text.split(marker, 1)[1].split(")", 1)[0])
        except ValueError:
            return False
        return code == 408 or code >= 500
    if "timed out" in text:
        return True
    return text.startswith("Tokemizer request failed:")


def with_tokemizer(
    client: Any,
    tokemizer: TokemizerClient | None = None,
    *,
    api_key: str | None = None,
    base_url: str | None = None,
    optimization_mode: str = "balanced",
    prompt_retention: bool = True,
    remove_pii: bool = True,
    fail_closed: bool = False,
) -> Any:
    """Compress chat messages, then call the original OpenAI-compatible or Anthropic client.

    OpenAI-compatible clients, including a custom ``base_url``, use
    ``chat.completions.create``. Anthropic clients use ``messages.create``.
    Async clients are detected from the method itself. Compression uses
    ``equivalent_compression`` so the provider receives self-contained text.
    A Tokemizer timeout, connection failure, HTTP 408, 5xx, or malformed
    optimization response sends the original messages by default. Pass
    fail_closed=True to reject instead. A valid unchanged response still proceeds.
    """

    compressor = _compressor(tokemizer, api_key=api_key, base_url=base_url, optimization_mode=optimization_mode)
    counters = CompressionCounters()
    if _has_openai_create(client):
        _patch(client.chat.completions, "create", compressor, counters, prompt_retention, remove_pii, fail_closed)
    elif _has_anthropic_create(client):
        _patch(client.messages, "create", compressor, counters, prompt_retention, remove_pii, fail_closed)
    else:
        raise TokemizerError("with_tokemizer supports OpenAI-compatible clients and Anthropic clients")
    client.compression = counters
    return client


def _compressor(
    tokemizer: TokemizerClient | None,
    *,
    api_key: str | None,
    base_url: str | None,
    optimization_mode: str,
) -> TokemizerClient:
    if tokemizer is None:
        resolved_key = api_key or os.environ.get("TOKEMIZER_API_KEY")
        resolved_url = base_url or os.environ.get("TOKEMIZER_BASE_URL")
        if not resolved_key or not resolved_url:
            raise TokemizerError("with_tokemizer requires a TokemizerClient or api_key and base_url")
        tokemizer = TokemizerClient(
            base_url=resolved_url,
            api_key=resolved_key,
            optimization_mode=optimization_mode,
        )
    return tokemizer


def _has_openai_create(client: Any) -> bool:
    chat = getattr(client, "chat", None)
    completions = getattr(chat, "completions", None)
    return callable(getattr(completions, "create", None))


def _has_anthropic_create(client: Any) -> bool:
    messages = getattr(client, "messages", None)
    return callable(getattr(messages, "create", None))


def _patch(
    owner: Any,
    name: str,
    tokemizer: TokemizerClient,
    counters: CompressionCounters,
    prompt_retention: bool,
    remove_pii: bool,
    fail_closed: bool,
) -> None:
    current = getattr(owner, name)
    original = getattr(current, "_tokemizer_original_create", current)

    def prepare(
        args: tuple[Any, ...],
        kwargs: dict[str, Any],
        cancelled: Event | None = None,
    ) -> tuple[tuple[Any, ...], dict[str, Any], list[Mapping[str, Any]]]:
        messages = _messages_argument(original, args, kwargs)
        if not isinstance(messages, list):
            if not fail_closed:
                return args, kwargs, []
            messages = _iterable_parts(messages)
            if messages is None:
                raise TokemizerError("Tokemizer requires an iterable of messages before model submission.")
        timeout_scope = _wrapper_timeout.set((tokemizer, _WRAPPER_TIMEOUT_SECONDS))
        try:
            updated, responses = _compress_messages(
                tokemizer,
                messages,
                prompt_retention=prompt_retention,
                remove_pii=remove_pii,
                fail_closed=fail_closed,
                cancelled=cancelled,
            )
        finally:
            _wrapper_timeout.reset(timeout_scope)
        args, kwargs = _set_messages(original, args, kwargs, updated)
        return args, kwargs, responses

    def submit(args: tuple[Any, ...], kwargs: dict[str, Any], responses: list[Mapping[str, Any]]) -> Any:
        for response in responses:
            counters.add(response)
        return original(*args, **kwargs)

    if _is_async_method(original):

        async def wrapped(*args: Any, **kwargs: Any) -> Any:
            cancelled = Event()
            try:
                prepared = await asyncio.to_thread(prepare, args, kwargs, cancelled)
            except asyncio.CancelledError:
                cancelled.set()
                raise
            return await submit(*prepared)

    else:

        def wrapped(*args: Any, **kwargs: Any) -> Any:
            return submit(*prepare(args, kwargs))

    setattr(wrapped, "_tokemizer_original_create", original)
    setattr(owner, name, wrapped)


def _is_async_method(func: Any) -> bool:
    if inspect.iscoroutinefunction(func):
        return True
    wrapped = getattr(func, "__wrapped__", None)
    return inspect.iscoroutinefunction(wrapped)


def _as_mapping(value: Any) -> Mapping[str, Any] | None:
    if isinstance(value, Mapping):
        return value
    dump = getattr(value, "model_dump", None)
    if not callable(dump):
        return None
    try:
        data = dump()
    except TypeError:
        return None
    return data if isinstance(data, Mapping) else None


def _iterable_parts(value: Any) -> list[Any] | None:
    if isinstance(value, list):
        return value
    if isinstance(value, Iterable) and not isinstance(value, (str, bytes, bytearray, Mapping)):
        return list(value)
    return None


def _messages_argument(original: Any, args: tuple[Any, ...], kwargs: dict[str, Any]) -> Any:
    if "messages" in kwargs:
        return kwargs["messages"]
    try:
        names = list(inspect.signature(original).parameters)
    except (TypeError, ValueError):
        return None
    if "messages" not in names:
        return None
    index = names.index("messages")
    if index < len(args):
        return args[index]
    return None


def _set_messages(
    original: Any,
    args: tuple[Any, ...],
    kwargs: dict[str, Any],
    messages: list[Any],
) -> tuple[tuple[Any, ...], dict[str, Any]]:
    if "messages" in kwargs:
        kwargs["messages"] = messages
        return args, kwargs
    try:
        names = list(inspect.signature(original).parameters)
    except (TypeError, ValueError):
        return args, kwargs
    if "messages" not in names:
        return args, kwargs
    index = names.index("messages")
    if index >= len(args):
        return args, kwargs
    updated = list(args)
    updated[index] = messages
    return tuple(updated), kwargs


def _compress_messages(
    tokemizer: TokemizerClient,
    messages: list[Any],
    *,
    prompt_retention: bool,
    remove_pii: bool = True,
    fail_closed: bool = False,
    cancelled: Event | None = None,
) -> tuple[list[Any], list[Mapping[str, Any]]]:
    compressed: list[Any] = []
    responses: list[Mapping[str, Any]] = []
    # Request-local reuse cannot outlive caller/settings/retention changes.
    cache: dict[tuple[bool, str | None, str], tuple[str, Mapping[str, Any]]] = {}
    recovery_calls: dict[str, str] = {}

    def compress_text(text: str, **kwargs: Any) -> tuple[str, Mapping[str, Any]]:
        if cancelled is not None and cancelled.is_set():
            raise asyncio.CancelledError
        tool = kwargs["tool"]
        key = (tool, kwargs["tool_name"] if tool else None, text) if len(text) <= 65_536 else None
        if key in cache:
            return cache[key]
        result = _compress_text(tokemizer, text, remove_pii=remove_pii, **kwargs)
        if key is not None and len(cache) < 64:
            cache[key] = result
        return result

    try:
        for message in messages:
            mapped = _as_mapping(message)
            if mapped is None:
                if fail_closed:
                    raise _CompressionDown()
                compressed.append(message)
                continue
            _remember_openai_recovery_calls(mapped, recovery_calls)
            updated, found = _compress_message(
                mapped,
                prompt_retention=prompt_retention,
                compress_text=compress_text,
                fail_closed=fail_closed,
                recovery_calls=recovery_calls,
            )
            compressed.append(updated)
            responses.extend(found)
    except _CompressionDown:
        if fail_closed:
            raise TokemizerError("Tokemizer optimization failed before model submission.") from None
        return list(messages), []
    return compressed, responses


def _compress_message(
    message: Mapping[str, Any],
    *,
    prompt_retention: bool,
    compress_text: Callable[..., tuple[str, Mapping[str, Any]]],
    fail_closed: bool,
    recovery_calls: dict[str, str],
) -> tuple[dict[str, Any], list[Mapping[str, Any]]]:
    role = str(message.get("role") or "")
    if role in _EXACT_ROLES:
        return dict(message), []
    content = message.get("content")
    tool_name = message.get("name") or message.get("tool_name")
    name = tool_name if isinstance(tool_name, str) else None
    tool = role == "tool" or (role == "function" and _is_exact_recovery_tool(name))
    call_id = message.get("tool_call_id")
    if tool and isinstance(call_id, str):
        name = recovery_calls.get(call_id, name)
    if isinstance(content, str):
        if not content or (not tool and not content.strip()):
            return dict(message), []
        output, response = compress_text(
            content,
            tool=tool,
            tool_name=name,
            prompt_retention=prompt_retention,
        )
        updated = dict(message)
        updated["content"] = output
        return updated, [response]
    content_parts = _iterable_parts(content) if fail_closed else content if isinstance(content, list) else None
    if content_parts is not None:
        parts: list[Any] = []
        responses: list[Mapping[str, Any]] = []
        for original_part in content_parts:
            part = _as_mapping(original_part) if fail_closed else original_part
            if not isinstance(part, Mapping):
                if fail_closed:
                    raise _CompressionDown()
                parts.append(original_part)
                continue
            part_type = str(part.get("type") or "text")
            if role == "assistant" and part_type == "tool_use":
                _remember_recovery_call(
                    recovery_calls, part.get("id"), part.get("name")
                )
            tool_result = part.get("content") if part_type == "tool_result" else None
            tool_use_id = part.get("tool_use_id")
            result_name = (
                recovery_calls.get(tool_use_id, name)
                if isinstance(tool_use_id, str)
                else name
            )
            if isinstance(tool_result, str) and tool_result:
                output, response = compress_text(
                    tool_result,
                    tool=True,
                    tool_name=result_name,
                    prompt_retention=prompt_retention,
                )
                copied = dict(part)
                copied["content"] = output
                parts.append(copied)
                responses.append(response)
                continue
            nested = (
                _iterable_parts(tool_result) if fail_closed else tool_result if isinstance(tool_result, list) else None
            )
            if nested is not None:
                tool_message, found = _compress_message(
                    {"role": "tool", "name": result_name, "content": nested},
                    prompt_retention=prompt_retention,
                    compress_text=compress_text,
                    fail_closed=fail_closed,
                    recovery_calls=recovery_calls,
                )
                parts.append({**part, "content": tool_message["content"]})
                responses.extend(found)
                continue
            text = part.get("text")
            if isinstance(text, str) and text and part_type in _TEXT_PARTS and (tool or text.strip()):
                output, response = compress_text(
                    text,
                    tool=tool,
                    tool_name=name,
                    prompt_retention=prompt_retention,
                )
                copied = dict(part)
                copied["text"] = output
                parts.append(copied)
                responses.append(response)
            else:
                parts.append(part)
        updated = dict(message)
        updated["content"] = parts
        return updated, responses
    return dict(message), []


def _compress_text(
    tokemizer: TokemizerClient,
    text: str,
    *,
    tool: bool,
    tool_name: str | None,
    prompt_retention: bool,
    remove_pii: bool,
) -> tuple[str, Mapping[str, Any]]:
    try:
        if tool:
            response = tokemizer.optimize_tool_output(
                text,
                tool_name=tool_name,
                compression_contract="equivalent_compression",
                prompt_retention=prompt_retention,
                remove_pii=remove_pii,
            )
        else:
            response = tokemizer.optimize_prompt(
                text,
                compression_contract="equivalent_compression",
                prompt_retention=prompt_retention,
                remove_pii=remove_pii,
            )
    except TokemizerError as exc:
        if compression_unavailable(exc):
            raise _CompressionDown from exc
        raise
    output = response.get("optimized_output") if isinstance(response, Mapping) else None
    if not isinstance(output, str) or (text.strip() and not output.strip()):
        raise _CompressionDown()
    return output, response


def _token_fields(response: Mapping[str, Any]) -> tuple[int, int, int]:
    stats = response.get("stats")
    source = stats if isinstance(stats, Mapping) else response
    original = _token_field(source, "original_tokens")
    optimized = _token_field(source, "optimized_tokens")
    saved = _token_field(source, "token_savings")
    if saved is None and original is not None and optimized is not None:
        saved = max(original - optimized, 0)
    return original or 0, optimized or 0, saved or 0


def _token_field(source: Mapping[str, Any], key: str) -> int | None:
    value = source.get(key)
    return value if type(value) is int and value >= 0 else None
