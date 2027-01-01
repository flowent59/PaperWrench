"""Read the documents behind a figure, once for every figure that needs them.

Several charts of one board usually look at the same documents. Their pages are
kept for a minute, in the memory of one authenticated session and nowhere else.
"""

from __future__ import annotations

import asyncio
import json
import time
from typing import Any

from paperwrench.filters.model import DatasetPageRequest
from paperwrench.filters.model import DatasetQuery
from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless import PaperlessClient
from paperwrench.paperless.models import Document

PAGE_SIZE = 250
TTL_SECONDS = 60
MAX_SCOPES = 8


class DocumentCache:
    """The latest sets of documents read by exactly one authenticated session."""

    def __init__(self, *, ttl_seconds: float = TTL_SECONDS) -> None:
        self.ttl_seconds = ttl_seconds
        self._read: dict[str, tuple[float, list[Document]]] = {}
        self._locks: dict[str, asyncio.Lock] = {}

    def forget(self) -> None:
        self._read.clear()

    async def documents(self, client: PaperlessClient, params: dict[str, Any]) -> list[Document]:
        key = json.dumps(params, sort_keys=True, default=str)
        # Charts of one board ask together: the first one reads for the others.
        async with self._locks.setdefault(key, asyncio.Lock()):
            now = time.monotonic()
            self._read = {
                name: kept for name, kept in self._read.items()
                if now - kept[0] <= self.ttl_seconds
            }
            if key in self._read:
                return self._read[key][1]
            # Keyed by ID: a document that arrives meanwhile can shift the pages.
            found = {
                document.id: document
                async for document in client.iter_documents(
                    params={**params, "ordering": "added"}, page_size=PAGE_SIZE
                )
            }
            while len(self._read) >= MAX_SCOPES:
                self._read.pop(next(iter(self._read)))
            self._read[key] = (time.monotonic(), list(found.values()))
        for name in [name for name, lock in self._locks.items()
                     if name not in self._read and not lock.locked()]:
            del self._locks[name]
        return list(found.values())


async def scope_params(query: DatasetQuery, registry: MetadataRegistry) -> dict[str, Any]:
    """What to ask Paperless for these documents. Raises before any request is sent."""
    from paperwrench.api.v1.documents import build_query_params

    return await build_query_params(
        DatasetPageRequest(search=query.search, filters=query.filters), registry=registry
    )
