/** Find the values a person could point at in the text of a document. */

import type { CustomFieldDefinition, ExtractOperation } from '@/api/types'
import { getLocale } from '@/i18n/messages'
import {
  buildPattern, conversionKind, emptyDraft, serialize, type ConversionKind, type ExtractionDraft,
} from '@/pages/extraction/model'

export interface Candidate {
  /** The words just before, which locate the value in the other documents. */
  label: string
  value: string
}

const MONTHS = 'janvier|février|fevrier|mars|avril|mai|juin|juillet|août|aout|septembre|octobre|novembre|décembre|decembre'
  + '|january|february|march|april|may|june|july|august|september|october|november|december'
const SPACE = ' \\u00a0\\u202f'
const VALUES: Record<ConversionKind, RegExp> = {
  monetary: new RegExp(`(?<![\\d.,/-])-?(?:\\d{1,3}(?:[${SPACE}.,'’]\\d{3})+|\\d+)[.,]\\d{2}(?![\\d/.-]*\\d)`, 'gu'),
  date: new RegExp(`(?<!\\d)(?:\\d{4}[/.-]\\d{1,2}[/.-]\\d{1,2}|\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{4}|\\d{1,2}(?:er)?[${SPACE}]+(?:${MONTHS})[${SPACE}]+\\d{4}`
    + `|(?:${MONTHS})[${SPACE}]+\\d{4}|\\d{1,2}/\\d{4})(?!\\d)`, 'giu'),
  integer: new RegExp(`(?<![\\d.,/-])-?(?:\\d{1,3}(?:[${SPACE}]\\d{3})+|\\d+)(?![\\d.,/-]*\\d)`, 'gu'),
  text: /(?<![\p{L}\d/_-])(?=[A-Za-z0-9/_-]*\d)[A-Za-z0-9][A-Za-z0-9/_-]{2,}/gu,
}
const MAX_CANDIDATES = 40

/** The last words before the value, without the ones that change between documents. */
function labelBefore(text: string): string {
  const words = text.replace(/[\s:=]+$/u, '').split(/\s+/u).filter(Boolean)
  const kept: string[] = []
  for (const word of words.reverse()) {
    if (/\d/u.test(word) || !/[\p{L}°#€%]/u.test(word) || kept.length === 4) break
    kept.unshift(word)
  }
  return kept.join(' ')
}

export function findCandidates(text: string, kind: ConversionKind): Candidate[] {
  const found: Candidate[] = []
  let previous = ''
  for (const line of text.split(/\r?\n/u)) {
    for (const match of line.matchAll(VALUES[kind])) {
      const label = labelBefore(line.slice(0, match.index)) || (line.slice(0, match.index).trim() === '' ? labelBefore(previous) : '')
      const value = match[0].trim()
      if (label && !found.some(item => item.label === label && item.value === value)) found.push({ label, value })
    }
    if (line.trim()) previous = line
    if (found.length >= MAX_CANDIDATES) break
  }
  return found.slice(0, MAX_CANDIDATES)
}

/** How the value is written, read on the value itself. */
function formatOf(value: string, kind: ConversionKind): Partial<ExtractionDraft> {
  if (kind === 'monetary') {
    const decimal = value.at(-3) === ',' ? 'comma' as const : 'dot' as const
    const whole = value.slice(0, -3)
    const thousands = /[ \u00a0\u202f]/u.test(whole) ? 'space' as const : /['’]/u.test(whole) ? 'apostrophe' as const
      : whole.includes('.') ? 'dot' as const : whole.includes(',') ? 'comma' as const
      // A small amount says nothing of the larger ones: spaces never clash with a decimal.
      : 'space' as const
    return { decimal, thousands }
  }
  if (kind === 'date') {
    const names = /\p{L}{3,}/u.test(value)
    const parts = value.split(/[\s/.-]+/u)
    const order = parts.length === 2 ? 'my' as const : parts[0]?.length === 4 ? 'ymd' as const : 'dmy' as const
    return { order, monthNames: names ? getLocale() : '' }
  }
  return { thousands: 'space' }
}

export function readOperation(
  candidate: Candidate, fieldKey: string, fields: CustomFieldDefinition[],
): ExtractOperation {
  const kind = conversionKind(fieldKey, fields)
  const draft: ExtractionDraft = { ...emptyDraft(), fieldKey, label: candidate.label,
    acceptIdentical: true, ...(kind ? formatOf(candidate.value, kind) : {}) }
  return serialize({ ...draft, pattern: buildPattern(draft, fields) }, fields)
}
