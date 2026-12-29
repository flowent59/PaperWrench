"""Names of the references a template quotes, read through the user's own registry."""

from __future__ import annotations

from collections.abc import Iterable

from paperwrench.paperless import MetadataRegistry
from paperwrench.paperless.models import MetadataKind
from paperwrench.transformations.engine import ReferenceNames
from paperwrench.transformations.model import Operation
from paperwrench.transformations.model import quoted_references

_KINDS = {
    "correspondent": MetadataKind.CORRESPONDENT,
    "document_type": MetadataKind.DOCUMENT_TYPE,
    "storage_path": MetadataKind.STORAGE_PATH,
}


async def reference_names(
    operations: Iterable[Operation], registry: MetadataRegistry, *, refresh: bool = False
) -> ReferenceNames:
    """Only the lists that are needed. ``refresh`` ignores what the cache holds."""
    wanted = quoted_references(operations)
    if refresh:
        for name in sorted(wanted):
            await registry.refresh(_KINDS[name])
    names: dict[str, dict[int, str]] = {}
    if "correspondent" in wanted:
        names["correspondent"] = {o.id: o.name for o in await registry.all_correspondents()}
    if "document_type" in wanted:
        names["document_type"] = {t.id: t.name for t in await registry.all_document_types()}
    if "storage_path" in wanted:
        names["storage_path"] = {p.id: p.name for p in await registry.all_storage_paths()}
    return names
