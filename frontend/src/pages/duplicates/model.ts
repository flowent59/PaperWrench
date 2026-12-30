import type { DuplicateCriterion, DuplicateSearch, FieldCapability, Scan } from '@/api/types'
import { refFor } from '@/components/scans/fields'

/** What makes two documents candidates. The server accepts any selective combination. */
export const COMBINATIONS = {
  correspondent_reference: ['correspondent', 'reference'],
  reference: ['reference'],
  correspondent_amount_date: ['correspondent', 'amount', 'date'],
  date_title: ['date', 'title'],
  correspondent_title: ['correspondent', 'title'],
} as const satisfies Record<string, readonly DuplicateCriterion[]>
export type Combination = keyof typeof COMBINATIONS
export type StartSearch = (search: DuplicateSearch) => Promise<Scan>
export const KEYS = Object.keys(COMBINATIONS) as Combination[]

/** What to compare when nobody has said anything yet. */
export function defaultSearch(fields: FieldCapability[]): DuplicateSearch {
  const amounts = fields.filter(field => field.field_type === 'monetary')
  const amount = amounts.length === 1 && amounts[0] ? refFor(amounts[0]) : null
  return { query: {}, criteria: {
    combinations: [['correspondent', 'title'], ['date', 'title'],
      ...(amount ? [[...COMBINATIONS.correspondent_amount_date]] : [])],
    reference_field: null, amount_field: amount, date_field: { source: 'core', name: 'created' },
  } }
}

export function selected(combinations: DuplicateCriterion[][]): Combination[] {
  return KEYS.filter(key => combinations.some(combination =>
    [...combination].sort().join() === [...COMBINATIONS[key]].sort().join()))
}
