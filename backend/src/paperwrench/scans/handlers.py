"""The recorder of each scan kind, built from its snapshot and current metadata."""

from __future__ import annotations

from paperwrench.duplicates.service import DuplicateHandler
from paperwrench.expectations.service import CoverageHandler
from paperwrench.paperless import MetadataRegistry
from paperwrench.quality.scan import SchemaHandler
from paperwrench.scans.model import ScanHandler
from paperwrench.scans.model import ScanKind


async def build_handler(
    kind: ScanKind, definition: str, registry: MetadataRegistry
) -> ScanHandler:
    """Refuse a definition whose fields disappeared, before any document is read."""
    if kind is ScanKind.SCHEMA:
        return await SchemaHandler.build(definition, registry)
    if kind is ScanKind.DUPLICATES:
        return await DuplicateHandler.build(definition, registry)
    return await CoverageHandler.build(definition, registry)
