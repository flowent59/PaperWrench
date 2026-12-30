/** The two questions most checks answer: is it filled in, and does it look right? */

import type { DocumentListItem, FieldCapability, SchemaRule } from '@/api/types'
import { refFor, refKey } from '@/components/scans/fields'
import { messages } from '@/i18n/messages'
import { formatNumber } from '@/i18n/format'

export type Detail = 'any' | 'like' | 'unique'
export interface FieldCheck { required: boolean; detail: Detail; pattern: string }

const LETTERS = '[A-Za-zÀ-ÿ]'
const DIGITS = '[0-9]'
const special = /[\\^$.*+?()[\]{}|]/u

type Token = { kind: 'letters' | 'digits'; length: number } | { kind: 'sign'; text: string }

function tokensOf(example: string): Token[] {
  return (example.trim().match(/[A-Za-zÀ-ÿ]+|[0-9]+|[^A-Za-zÀ-ÿ0-9]/gu) ?? []).map(part =>
    /^[0-9]/u.test(part) ? { kind: 'digits', length: part.length }
      : /^[A-Za-zÀ-ÿ]/u.test(part) ? { kind: 'letters', length: part.length } : { kind: 'sign', text: part })
}

/** "FA-2026-0142" stands for every value written the same way. */
export function patternLike(example: string): string {
  return tokensOf(example).map(token => token.kind === 'sign'
    ? special.test(token.text) ? `\\${token.text}` : token.text
    : `${token.kind === 'digits' ? DIGITS : LETTERS}{${token.length}}`).join('')
}

/** An example the pattern accepts, or `null` when it says more than an example can. */
export function exampleOf(pattern: string): string | null {
  const text = pattern
    .replace(/\[A-Za-zÀ-ÿ\]\{(\d{1,3})\}/gu, (_, length) => 'A'.repeat(Number(length)))
    .replace(/\[0-9\]\{(\d{1,3})\}/gu, (_, length) => '0'.repeat(Number(length)))
    .replace(/\\([\\^$.*+?()[\]{}|])/gu, '$1')
  return patternLike(text) === pattern ? text : null
}

export function describeExample(example: string): string {
  const m = messages.schemas
  return tokensOf(example).map(token => token.kind === 'sign' ? `« ${token.text} »`
    : token.kind === 'digits' ? m.digitsRun(token.length, formatNumber(token.length))
      : m.lettersRun(token.length, formatNumber(token.length))).join(', ')
}

/** Said with a tick and an example; the others stay in the advanced form. */
export function isPlain(rule: SchemaRule): boolean {
  return rule.kind === 'required'
    || (rule.kind === 'pattern' && !rule.ignore_case && exampleOf(rule.pattern) !== null)
    || (rule.kind === 'unique' && rule.with_fields.length === 0)
}

const plainRules = (rules: SchemaRule[], key: string) =>
  rules.filter(rule => refKey(rule.field) === key && isPlain(rule))

export function checkOf(rules: SchemaRule[], key: string): FieldCheck | null {
  const own = plainRules(rules, key)
  if (own.length === 0) return null
  const pattern = own.find(rule => rule.kind === 'pattern')
  return { required: own.some(rule => rule.kind === 'required'),
    detail: pattern ? 'like' : own.some(rule => rule.kind === 'unique') ? 'unique' : 'any',
    pattern: pattern?.kind === 'pattern' ? pattern.pattern : '' }
}

/** Replace what is asked of one field, leaving the advanced rules alone. */
export function withCheck(rules: SchemaRule[], field: FieldCapability, check: FieldCheck | null): SchemaRule[] {
  const base = { field: refFor(field), field_type: field.field_type }
  const old = plainRules(rules, field.key)
  const next: SchemaRule[] = check === null ? [] : [
    ...(check.required ? [{ kind: 'required' as const, ...base }] : []),
    ...(check.detail === 'like' ? [{ kind: 'pattern' as const, ...base, pattern: check.pattern, ignore_case: false }] : []),
    ...(check.detail === 'unique' ? [{ kind: 'unique' as const, ...base, with_fields: [] }] : []),
  ]
  const at = old[0] ? rules.indexOf(old[0]) : rules.length
  return [...rules.slice(0, at).filter(rule => !old.includes(rule)), ...next,
    ...rules.slice(at).filter(rule => !old.includes(rule))]
}

/** `undefined` when the list does not carry this field. */
export function valueIn(document: DocumentListItem, key: string): unknown {
  switch (key) {
    case 'core:title': return document.title
    case 'core:created': return document.created
    case 'core:added': return document.added
    case 'core:correspondent': return document.correspondent?.id ?? null
    case 'core:document_type': return document.document_type?.id ?? null
    case 'core:tags': return document.tags.length > 0 ? document.tags.map(tag => tag.id) : null
    case 'core:archive_serial_number': return document.archive_serial_number
  }
  if (!key.startsWith('custom_field:')) return undefined
  const found = document.custom_fields.find(field => `custom_field:${field.field_id}` === key)
  return found?.kind === 'present' ? found.raw : null
}

export const isFilled = (value: unknown) =>
  value !== null && value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0)

export type Reason = 'empty' | 'shape' | 'twice'
export interface Problem { document: DocumentListItem; reasons: { key: string; reason: Reason; value: unknown }[] }

/** What the plain rules find among documents already read. */
export function problemsIn(documents: DocumentListItem[], rules: SchemaRule[]): Problem[] {
  return documents.flatMap(document => {
    const reasons = rules.filter(isPlain).flatMap<Problem['reasons'][number]>(rule => {
      const key = refKey(rule.field)
      const value = valueIn(document, key)
      if (value === undefined) return []
      if (rule.kind === 'required') return isFilled(value) ? [] : [{ key, reason: 'empty', value }]
      if (!isFilled(value)) return []
      if (rule.kind === 'pattern') {
        return rule.pattern === '' || new RegExp(`^(?:${rule.pattern})$`, 'u').test(String(value)) ? []
          : [{ key, reason: 'shape', value }]
      }
      const same = documents.filter(other => JSON.stringify(valueIn(other, key)) === JSON.stringify(value))
      return same.length > 1 ? [{ key, reason: 'twice', value }] : []
    })
    return reasons.length > 0 ? [{ document, reasons }] : []
  })
}
