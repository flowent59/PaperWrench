"""One request to an OpenAI-compatible server, local (Ollama) or external.

Bodies are never logged nor copied into an error: they can repeat the document.
"""

from __future__ import annotations

import json
from typing import Any

import httpx

from paperwrench.config import Settings
from paperwrench.errors import ErrorCode
from paperwrench.errors import PaperWrenchError

MAX_ANSWER_TOKENS = 4000
MAX_RESPONSE_BYTES = 1024 * 1024


def _failed(message: str, code: ErrorCode, *, retryable: bool = False) -> PaperWrenchError:
    return PaperWrenchError(message, status_code=502, code=code, retryable=retryable)


async def ask(
    settings: Settings, messages: list[dict[str, str]], schema: dict[str, Any]
) -> str:
    """Return the text of the answer. No retry: a retry can cost money twice."""
    headers = {"User-Agent": "PaperWrench"}
    if key := settings.ai_api_key.get_secret_value():
        headers["Authorization"] = f"Bearer {key}"
    body = {
        "model": settings.ai_model,
        "messages": messages,
        "max_completion_tokens": MAX_ANSWER_TOKENS,
        "response_format": {
            "type": "json_schema",
            "json_schema": {"name": "metadata", "strict": True, "schema": schema},
        },
    }
    content = bytearray()
    try:
        # Redirects stay off: they would carry the document to an unapproved host.
        async with (
            httpx.AsyncClient(
                timeout=httpx.Timeout(settings.ai_timeout, connect=10), follow_redirects=False
            ) as client,
            client.stream(
                "POST", f"{settings.ai_url}/chat/completions", headers=headers, json=body
            ) as response,
        ):
            if response.status_code in {401, 403}:
                raise _failed("The AI provider refused the key.", ErrorCode.AI_REFUSED)
            if response.status_code == 429:
                raise _failed(
                    "The AI provider limits requests.", ErrorCode.AI_RATE_LIMITED, retryable=True
                )
            if response.status_code != 200:
                raise _failed(
                    f"The AI provider answered HTTP {response.status_code}.", ErrorCode.AI_ERROR
                )
            async for chunk in response.aiter_bytes():
                content += chunk
                if len(content) > MAX_RESPONSE_BYTES:
                    raise _failed("The AI answer is too large.", ErrorCode.AI_INVALID_ANSWER)
    except httpx.HTTPError as exc:
        raise _failed(
            f"The AI provider did not answer ({type(exc).__name__}).",
            ErrorCode.AI_UNREACHABLE, retryable=True,
        ) from None
    try:
        answer = json.loads(content)["choices"][0]["message"]["content"]
    except (ValueError, KeyError, IndexError, TypeError, RecursionError):
        answer = None
    if not isinstance(answer, str):
        # Also a refusal, or a reasoning model that spent its tokens before answering.
        raise _failed("The AI provider gave no usable answer.", ErrorCode.AI_INVALID_ANSWER)
    return answer
