/** Rule kinds offered per field type, and their text. The server stays authoritative. */

import type {
  CompareOperator, FieldCapability, FieldRef, FieldType, OperatorCapability, SchemaRule,
} from '@/api/types'
import { fieldLabel, refFor, valueLabel, type FieldOptions } from '@/components/scans/fields'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { describeExample, exampleOf } from './checks'

export type RuleKind = SchemaRule['kind']

const TEXT: FieldType[] = ['text', 'long_text', 'url']
const DATE: FieldType[] = ['date', 'datetime']
const NUMBER: FieldType[] = ['integer', 'float']
const ORDERED: FieldType[] = [...DATE, ...NUMBER, 'monetary']

/** RE2 patterns, applied to the whole value. */
export const FORMATS = {
  digits: '[0-9]+',
  code: '[A-Z0-9-]+',
  month: '[0-9]{4}-(0[1-9]|1[0-2])',
  siret: '[0-9]{14}',
} as const

export function isScalar(type: FieldType): boolean {
  return type !== 'tag_set' && type !== 'document_link'
}

function family(type: FieldType): string {
  if (TEXT.includes(type)) return 'text'
  if (DATE.includes(type)) return 'date'
  return NUMBER.includes(type) ? 'number' : type
}

export function comparableFields(field: FieldCapability, fields: FieldCapability[]): FieldCapability[] {
  if (!isScalar(field.field_type) || ['select', 'reference'].includes(field.field_type)) return []
  return fields.filter(other =>
    other.key !== field.key && family(other.field_type) === family(field.field_type))
}

export function comparisonsFor(field: FieldCapability): CompareOperator[] {
  return ORDERED.includes(field.field_type)
    ? ['equals', 'not_equals', 'less_than', 'less_or_equal', 'greater_than', 'greater_or_equal']
    : ['equals', 'not_equals']
}

export function kindsFor(field: FieldCapability, fields: FieldCapability[]): RuleKind[] {
  const type = field.field_type
  return [
    'required',
    ...(isScalar(type) ? ['equals'] as const : []),
    ...(TEXT.includes(type) ? ['pattern'] as const : []),
    ...(ORDERED.includes(type) ? ['range'] as const : []),
    ...(comparableFields(field, fields).length > 0 ? ['compare'] as const : []),
    ...(fields.length > 1 ? ['required_when'] as const : []),
    ...(isScalar(type) ? ['unique'] as const : []),
  ]
}

export function initialValue(field: FieldCapability): unknown {
  if (field.field_type === 'boolean') return false
  if (field.field_type === 'select') return field.select_options[0]?.id ?? ''
  if (NUMBER.includes(field.field_type)) return 0
  return field.field_type === 'reference' ? null : ''
}

/** A control for one literal of this field, whatever filters Paperless offers on it. */
export function literalOperator(field: FieldCapability, label: string): OperatorCapability {
  const shapes: Partial<Record<FieldType, OperatorCapability['value_shape']>> = {
    integer: 'integer', float: 'float', monetary: 'decimal', date: 'date', datetime: 'date',
    boolean: 'boolean', select: 'select_option', reference: 'reference_id',
  }
  return { operator: 'equals', label, value_shape: shapes[field.field_type] ?? 'text',
    multi: false, note: null }
}

export function newRule(
  field: FieldCapability, kind: RuleKind, fields: FieldCapability[],
): SchemaRule {
  const base = { field: refFor(field), field_type: field.field_type }
  switch (kind) {
    case 'required': return { kind, ...base }
    case 'equals': return { kind, ...base, value: initialValue(field) }
    case 'pattern': return { kind, ...base, pattern: FORMATS.digits, ignore_case: false }
    case 'range': return { kind, ...base, minimum: null, maximum: null }
    case 'unique': return { kind, ...base, with_fields: [] }
    case 'compare': {
      const other = comparableFields(field, fields)[0]
      return other
        ? { kind, ...base, operator: 'equals', other_field: refFor(other), other_type: other.field_type }
        : { kind: 'required', ...base }
    }
    case 'required_when': {
      const other = fields.find(item => item.key !== field.key)
      return other
        ? { kind, ...base, condition: {
          field: refFor(other), field_type: other.field_type, operator: 'present',
        } }
        : { kind: 'required', ...base }
    }
  }
}

function hasLiteral(type: FieldType, value: unknown): boolean {
  return value !== null && value !== undefined && (value !== '' || TEXT.includes(type))
}

/** Every value the rule needs has been entered. */
export function isRuleReady(rule: SchemaRule): boolean {
  switch (rule.kind) {
    case 'equals': return hasLiteral(rule.field_type, rule.value)
    case 'pattern': return rule.pattern !== ''
    case 'range': return hasLiteral(rule.field_type, rule.minimum) || hasLiteral(rule.field_type, rule.maximum)
    case 'required_when': return rule.condition.operator === 'present'
      || hasLiteral(rule.condition.field_type, rule.condition.value)
    default: return true
  }
}

export function describeRule(rule: SchemaRule, options: FieldOptions): string {
  const m = messages.schemas
  const name = (ref: FieldRef) => fieldLabel(ref, options.fields)
  const field = name(rule.field)
  const text = m.describe
  switch (rule.kind) {
    case 'required': return fillIn(text.required, { field })
    case 'equals': return fillIn(text.equals, { field, value: valueLabel(rule.field, rule.value, options) })
    case 'pattern': {
      const preset = (Object.keys(FORMATS) as (keyof typeof FORMATS)[])
        .find(key => FORMATS[key] === rule.pattern)
      const example = exampleOf(rule.pattern)
      return fillIn(text.pattern, { field, value: preset ? m.formats[preset]
        : example ? describeExample(example) : rule.pattern })
    }
    case 'range': {
      const minimum = String(rule.minimum ?? '')
      const maximum = String(rule.maximum ?? '')
      if (rule.minimum == null) return fillIn(text.maximum, { field, maximum })
      if (rule.maximum == null) return fillIn(text.minimum, { field, minimum })
      return fillIn(text.between, { field, minimum, maximum })
    }
    case 'compare': return fillIn(text.compare, {
      field, operator: m.comparisons[rule.operator], other: name(rule.other_field),
    })
    case 'required_when': return rule.condition.operator === 'present'
      ? fillIn(text.when_present, { field, other: name(rule.condition.field) })
      : fillIn(text.when_equals, { field, other: name(rule.condition.field),
        value: valueLabel(rule.condition.field, rule.condition.value, options) })
    case 'unique': return fillIn(text.unique, {
      fields: [rule.field, ...rule.with_fields.map(item => item.field)].map(name).join(' + '),
    })
  }
}

