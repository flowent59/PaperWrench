import type { DuplicateCriterion, DuplicateMember, DuplicateSearch, FieldCapability, Scan } from '@/api/types'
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

/** Members Paperless holds with the same file, in groups, by their number on the screen. */
export function sameFiles(members: DuplicateMember[]): { groups: number[][]; others: number[] } {
  const numbers = new Map(members.map((member, index) => [member.document_id, index + 1]))
  const left = new Map(members.filter(member => member.available).map(member => [member.document_id, member]))
  const groups: number[][] = []
  const others: number[] = []
  while (left.size > 0) {
    const [first] = left.keys()
    const found: number[] = []
    const queue = [first as number]
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      const member = left.get(id)
      if (!member) continue
      left.delete(id)
      found.push(numbers.get(id) as number)
      // Reported on one side is enough.
      queue.push(...member.identical_to, ...[...left.values()]
        .filter(item => item.identical_to.includes(member.document_id)).map(item => item.document_id))
    }
    if (found.length > 1) groups.push(found.sort((a, b) => a - b))
    else others.push(...found)
  }
  return { groups, others }
}

export function selected(combinations: DuplicateCriterion[][]): Combination[] {
  return KEYS.filter(key => combinations.some(combination =>
    [...combination].sort().join() === [...COMBINATIONS[key]].sort().join()))
}
