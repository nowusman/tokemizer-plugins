"""Shared warm cloud connection for authorized local adapters."""

import ssl
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from typing import Any
from urllib.parse import urlsplit
from urllib.request import Request

from .client import TokemizerClient, TokemizerError, _access_policy_version

MAX_CONCURRENT_TOOLS = 2


@asynccontextmanager
async def pooled_context_client(
    base_url: str, key: str
) -> AsyncIterator[TokemizerClient]:
    import httpx
    from anyio import from_thread

    limits = httpx.Limits(
        max_connections=MAX_CONCURRENT_TOOLS,
        max_keepalive_connections=MAX_CONCURRENT_TOOLS,
    )
    async with httpx.AsyncClient(
        verify=ssl.create_default_context(),
        timeout=None,
        follow_redirects=False,
        limits=limits,
        trust_env=urlsplit(base_url).hostname not in ("localhost", "127.0.0.1", "::1"),
    ) as transport:

        async def exchange(request: Request) -> dict[str, Any]:
            try:
                response = await transport.request(
                    request.get_method(),
                    request.full_url,
                    headers=dict(request.header_items()),
                    content=request.data,
                )
                response.raise_for_status()
                if request.get_method() == "GET" and request.full_url.endswith(
                    "/optimize"
                ):
                    return {
                        "policy_version": _access_policy_version(
                            response.status_code,
                            response.headers.get("X-Tokemizer-Policy-Version", ""),
                        )
                    }
                result = response.json()
            except (httpx.HTTPError, ValueError) as exc:
                raise TokemizerError("Workspace preparation failed.") from exc
            if not isinstance(result, dict):
                raise TokemizerError("Workspace preparation returned invalid data.")
            return result

        class LocalClient(TokemizerClient):
            def _request(
                self, method: str, path: str, payload: Mapping[str, Any] | None = None
            ) -> dict[str, Any]:
                from_thread.check_cancelled()
                return from_thread.run(
                    exchange, self._build_request(method, path, payload)
                )

        yield LocalClient(base_url, key)
