import type { CleanupItem, CleanupKind, Transformation } from '@/api/types'

/** Paperless would drop the sub-tags along with their parent. */
export function canDisappear(item: CleanupItem): boolean {
  return !item.has_children
}

/** The item most documents already use; one that cannot disappear comes first. */
export function suggestedKeep(items: CleanupItem[]): number | null {
  const [best] = [...items].sort((a, b) => Number(canDisappear(a)) - Number(canDisappear(b))
    || (b.document_count ?? 0) - (a.document_count ?? 0) || a.id - b.id)
  return best?.id ?? null
}

/** Give `keep` to every document that has one of `merged`. An ordinary transformation. */
export function mergeTransformation(kind: CleanupKind, keep: number, merged: number[]): Transformation {
  const name = kind === 'tags' ? 'tags' : kind === 'correspondents' ? 'correspondent' : 'document_type'
  const field = { source: 'core' as const, name }
  return {
    targets: { source: 'dataset', query: { filters: { root: { kind: 'group', operator: 'and', children: [
      { kind: 'condition', field, operator: kind === 'tags' ? 'has_any_of' : 'in', value: merged },
    ] } } } },
    operations: [kind === 'tags'
      ? { operation: 'tags_delta', field, add: [keep], remove: merged }
      : { operation: 'set', field, value: keep }],
  }
}
