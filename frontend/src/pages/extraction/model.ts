import type {
  CustomFieldDefinition, ExtractionConversion, ExtractionTemplate, ExtractOperation,
} from '@/api/types'
import { getLocale, messages } from '@/i18n/messages'
import { copyType, fieldRef } from '@/pages/transformations/model'

export type ConversionKind = ExtractionConversion['kind']
type Thousands = Extract<ExtractionConversion, { kind: 'monetary' }>['thousands']
type Dates = Extract<ExtractionConversion, { kind: 'date' }>

export interface ExtractionDraft {
  source: ExtractOperation['source']
  fieldKey: string
  /** Text just before the value. Only used to write the pattern. */
  label: string
  pattern: string
  group: number
  ignoreCase: boolean
  acceptIdentical: boolean
  overwrite: boolean
  currency: string
  decimal: 'comma' | 'dot'
  thousands: Thousands
  order: Dates['order']
  monthNames: '' | 'fr' | 'en'
}

export function emptyDraft(): ExtractionDraft {
  return { source: 'content', fieldKey: '', label: '', pattern: '', group: 1, ignoreCase: true,
    acceptIdentical: false, overwrite: false, currency: 'EUR', decimal: 'comma', thousands: 'space',
    order: 'dmy', monthNames: '' }
}

const CORE_TARGETS = ['core:title', 'core:created', 'core:archive_serial_number']

export function conversionKind(key: string, fields: CustomFieldDefinition[]): ConversionKind | null {
  const type = copyType(key, fields)
  return type === 'text' || type === 'integer' || type === 'monetary' || type === 'date' ? type : null
}

/** Fields an extraction can fill, custom fields first: they are what is usually empty. */
export function targetKeys(fields: CustomFieldDefinition[]): string[] {
  return [...fields.map((field) => `custom_field:${field.id}`)
    .filter((key) => conversionKind(key, fields) !== null), ...CORE_TARGETS]
}

/** Paperless always gives a document a title and a creation date. */
export function isAlwaysFilled(key: string): boolean {
  return key === 'core:title' || key === 'core:created'
}

function conversion(draft: ExtractionDraft, kind: ConversionKind): ExtractionConversion {
  switch (kind) {
    case 'text': return { kind }
    case 'integer': return { kind, thousands: draft.thousands }
    case 'monetary': return { kind, currency: draft.currency.trim().toUpperCase(),
      decimal: draft.decimal, thousands: draft.thousands }
    case 'date': return { kind, order: draft.order, month_names: draft.monthNames || null }
  }
}

export function serialize(draft: ExtractionDraft, fields: CustomFieldDefinition[]): ExtractOperation {
  const kind = draft.fieldKey ? conversionKind(draft.fieldKey, fields) : null
  if (!kind) throw new Error(messages.extraction.chooseField)
  if (!draft.pattern) throw new Error(messages.extraction.enterPattern)
  if (kind === 'monetary' && !/^[a-z]{3}$/iu.test(draft.currency.trim())) {
    throw new Error(messages.extraction.enterCurrency)
  }
  if (kind === 'monetary' && draft.decimal === draft.thousands) {
    throw new Error(messages.extraction.sameSeparators)
  }
  return {
    operation: 'extract', field: fieldRef(draft.fieldKey, fields), source: draft.source,
    pattern: { pattern: draft.pattern, group: draft.group, ignore_case: draft.ignoreCase,
      accept_identical: draft.acceptIdentical, conversion: conversion(draft, kind) },
    overwrite: draft.overwrite,
  }
}

export function toDraft(operation: ExtractOperation): ExtractionDraft {
  const { pattern, field } = operation
  const base = emptyDraft()
  const settings = pattern.conversion
  return {
    ...base, source: operation.source, overwrite: operation.overwrite,
    fieldKey: field.source === 'core' ? `core:${field.name}` : `custom_field:${field.field_id}`,
    pattern: pattern.pattern, group: pattern.group, ignoreCase: pattern.ignore_case,
    acceptIdentical: pattern.accept_identical,
    ...(settings.kind === 'monetary' ? { currency: settings.currency, decimal: settings.decimal,
      thousands: settings.thousands } : {}),
    ...(settings.kind === 'integer' ? { thousands: settings.thousands } : {}),
    ...(settings.kind === 'date' ? { order: settings.order, monthNames: settings.month_names ?? '' } : {}),
  }
}

/**
 * Credit the saved template only while the form still says exactly the same
 * thing. The backend refuses an origin that does not match its template.
 */
export function withOrigin(
  draft: ExtractionDraft, fields: CustomFieldDefinition[], template: ExtractionTemplate | null,
): ExtractOperation {
  const operation = serialize(draft, fields)
  if (!template) return operation
  const saved = serialize(toDraft(template.operation), fields)
  if (JSON.stringify(saved) !== JSON.stringify(operation)) return operation
  return { ...template.operation,
    origin: { template_id: template.id, revision: template.revision, name: template.name } }
}

const SEPARATORS: Record<Thousands, string> = {
  none: '', space: ' \\x{A0}\\x{202F}', dot: '.', comma: ',', apostrophe: "'\\x{2019}",
}

function valuePattern(draft: ExtractionDraft, kind: ConversionKind): string {
  const separators = SEPARATORS[draft.thousands]
  const whole = separators ? `(?:\\d{1,3}(?:[${separators}]\\d{3})+|\\d+)` : '\\d+'
  if (kind === 'text') return '([A-Za-z0-9][A-Za-z0-9/_-]*)'
  if (kind === 'integer') return `(-?${whole})`
  if (kind === 'monetary') return `(-?${whole}(?:${draft.decimal === 'comma' ? ',' : '\\.'}\\d{1,2})?)`
  const parts = {
    d: draft.monthNames ? '\\d{1,2}(?:er|st|nd|rd|th)?,?' : '\\d{1,2}',
    m: draft.monthNames ? '(?:\\d{1,2}|\\p{L}+)' : '\\d{1,2}',
    y: '\\d{4}',
  }
  return `(${[...draft.order].map((part) => parts[part as keyof typeof parts]).join('[\\s/.-]+')})`
}

/** Write a pattern from the words before the value, for people who do not write regexes. */
export function buildPattern(draft: ExtractionDraft, fields: CustomFieldDefinition[]): string {
  const kind = draft.fieldKey ? conversionKind(draft.fieldKey, fields) : null
  if (!kind) throw new Error(messages.extraction.chooseField)
  const words = draft.label.trim().split(/\s+/u).filter(Boolean)
  if (!words.length) throw new Error(messages.extraction.enterLabel)
  const label = words.map((word) => word.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&')).join('\\s+')
  return `${label}\\s*:?\\s*${valuePattern(draft, kind)}`
}

export const EXAMPLES = ['reference', 'date', 'amount', 'period'] as const
export type Example = (typeof EXAMPLES)[number]

/** Fill the form with a typical case, on a field of the right type when there is one. */
export function applyExample(
  name: Example, label: string, draft: ExtractionDraft, fields: CustomFieldDefinition[],
): ExtractionDraft {
  const kind: ConversionKind = name === 'reference' ? 'text' : name === 'amount' ? 'monetary' : 'date'
  const custom = targetKeys(fields).filter((key) => key.startsWith('custom_field:'))
  const fieldKey = custom.includes(draft.fieldKey) && conversionKind(draft.fieldKey, fields) === kind
    ? draft.fieldKey : custom.find((key) => conversionKind(key, fields) === kind) ?? ''
  const next: ExtractionDraft = { ...emptyDraft(), fieldKey, label,
    ...(kind === 'date' ? { order: name === 'period' ? 'my' as const : 'dmy' as const, monthNames: getLocale() } : {}) }
  return { ...next, pattern: fieldKey ? buildPattern(next, fields) : '' }
}
