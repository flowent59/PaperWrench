import type { ExpectationInput, FieldRef } from '@/api/types'
import { fillIn, intlLocale } from '@/i18n/format'
import { getLocale, messages } from '@/i18n/messages'

/** Date of the document, which gives the period unless the person says otherwise. */
export const CREATED: FieldRef = { source: 'core', name: 'created' }

/** French always writes the day first. English does not say: "05/04/2026" is then left to check. */
export function dayFirst(): boolean | null {
  return getLocale() === 'fr' ? true : null
}

export function blankExpectation(): ExpectationInput {
  return { name: '', definition: {
    applies_when: {}, frequency: 'monthly', start: `${new Date().getFullYear()}-01-01`, end: null,
    period_field: CREATED, day_first: dayFirst(), grace_days: 15,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    group_by: null, expected_groups: [],
  } }
}

/** What is still missing before saving. */
export function problem(draft: ExpectationInput): string | null {
  const m = messages.expectations
  if (!draft.definition.start) return m.chooseStart
  if (draft.definition.group_by && draft.definition.expected_groups.length === 0) return m.chooseGroups
  return null
}

export function periodLabel(key: string): string {
  const month = /^(\d{4})-(\d{2})$/u.exec(key)
  if (month) {
    return new Intl.DateTimeFormat(intlLocale(), { month: 'short', year: 'numeric' })
      .format(new Date(Number(month[1]), Number(month[2]) - 1, 1))
  }
  const quarter = /^(\d{4})-Q(\d)$/u.exec(key)
  return quarter?.[1] && quarter[2]
    ? fillIn(messages.expectations.quarter, { quarter: quarter[2], year: quarter[1] }) : key
}
