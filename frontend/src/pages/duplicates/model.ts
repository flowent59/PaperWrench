import type { DuplicateCriterion, DuplicateSearch, Scan } from '@/api/types'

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

export const DEFAULT_SEARCH: DuplicateSearch = {
  query: {},
  criteria: {
    combinations: [['correspondent', 'title'], ['date', 'title']],
    reference_field: null, amount_field: null, date_field: { source: 'core', name: 'created' },
  },
}

export function selected(combinations: DuplicateCriterion[][]): Combination[] {
  return KEYS.filter(key => combinations.some(combination =>
    [...combination].sort().join() === [...COMBINATIONS[key]].sort().join()))
}
