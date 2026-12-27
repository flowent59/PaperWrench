import { useFilterValidation } from '@/api/queries'
import type { DatasetQuery } from '@/api/types'
import { emptyFilterSet, isEmpty } from '@/pages/explorer/filter-builder/model'

/** The server can run this selection. */
export function useScopeReady(query: DatasetQuery): boolean {
  const filters = query.filters ?? emptyFilterSet()
  const validation = useFilterValidation(filters, !isEmpty(filters))
  return isEmpty(filters) || validation.data?.compilable === true
}
