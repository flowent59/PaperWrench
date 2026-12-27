/** One schema rule: its field, its kind, and only the inputs this kind needs. */

import type { FieldCapability, FieldType, SchemaRule } from '@/api/types'
import { FieldSelect } from '@/components/scans/field-select'
import { fieldFor, refKey, type FieldOptions } from '@/components/scans/fields'
import { inputClass } from '@/components/scans/styles'
import { Button } from '@/components/ui/button'
import { messages } from '@/i18n/messages'
import { ValueInput } from '@/pages/explorer/filter-builder/value-input'

import {
  comparableFields, comparisonsFor, FORMATS, initialValue, isScalar, kindsFor, literalOperator,
  newRule, type RuleKind,
} from './model'

const MAX_EXTRA_FIELDS = 4

function Literal({ field, label, value, onChange, options }: {
  field: FieldCapability; label: string; value: unknown
  onChange: (value: unknown) => void; options: FieldOptions
}) {
  return <ValueInput field={field} operator={literalOperator(field, label)} value={value}
    referenceOptions={options.references[field.reference_kind ?? ''] ?? []} onChange={onChange} />
}

function typeOf(key: string, fields: FieldCapability[]): FieldType {
  return fields.find(field => field.key === key)?.field_type ?? 'text'
}

function RuleDetails({ rule, field, onChange, options }: {
  rule: SchemaRule; field: FieldCapability
  onChange: (rule: SchemaRule) => void; options: FieldOptions
}) {
  const m = messages.schemas
  const { fields } = options
  switch (rule.kind) {
    case 'required': return null
    case 'equals':
      return <Literal field={field} label={m.equals} value={rule.value} options={options}
        onChange={value => onChange({ ...rule, value })} />
    case 'pattern': {
      const preset = Object.entries(FORMATS).find(([, pattern]) => pattern === rule.pattern)?.[0] ?? ''
      return <>
        <select aria-label={m.commonFormat} className={inputClass} value={preset}
          onChange={event => onChange({ ...rule,
            pattern: FORMATS[event.target.value as keyof typeof FORMATS] ?? '' })}>
          <option value="">{m.customFormat}</option>
          {(Object.keys(FORMATS) as (keyof typeof FORMATS)[]).map(key =>
            <option key={key} value={key}>{m.formats[key]}</option>)}
        </select>
        <label className="w-full space-y-1 text-sm">{m.patternLabel}
          <input className={`${inputClass} block w-full font-mono`} value={rule.pattern} maxLength={500}
            onChange={event => onChange({ ...rule, pattern: event.target.value })} />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={rule.ignore_case}
            onChange={event => onChange({ ...rule, ignore_case: event.target.checked })} />
          {m.ignoreCase}
        </label>
      </>
    }
    case 'range':
      return <>
        <span className="text-sm">{m.minimum}</span>
        <Literal field={field} label={m.minimum} value={rule.minimum} options={options}
          onChange={minimum => onChange({ ...rule, minimum })} />
        <span className="text-sm">{m.maximum}</span>
        <Literal field={field} label={m.maximum} value={rule.maximum} options={options}
          onChange={maximum => onChange({ ...rule, maximum })} />
      </>
    case 'compare':
      return <>
        <select aria-label={m.comparison} className={inputClass} value={rule.operator}
          onChange={event => onChange({ ...rule,
            operator: event.target.value as typeof rule.operator })}>
          {comparisonsFor(field).map(operator =>
            <option key={operator} value={operator}>{m.comparisons[operator]}</option>)}
        </select>
        <FieldSelect aria-label={m.otherField} value={rule.other_field}
          fields={comparableFields(field, fields)}
          onChange={other => { if (other) onChange({ ...rule, other_field: other,
            other_type: typeOf(refKey(other), fields) }) }} />
      </>
    case 'required_when': {
      const { condition } = rule
      const tested = fieldFor(condition.field, fields)
      return <>
        <span className="text-sm">{m.conditionField}</span>
        <FieldSelect aria-label={m.conditionField} value={condition.field}
          fields={fields.filter(item => item.key !== field.key)}
          onChange={next => { if (next) onChange({ ...rule, condition: {
            field: next, field_type: typeOf(refKey(next), fields), operator: 'present' } }) }} />
        <select aria-label={m.conditionOperator} className={inputClass} value={condition.operator}
          onChange={event => {
            const { field: ref, field_type } = condition
            onChange({ ...rule, condition: event.target.value === 'equals' && tested
              ? { field: ref, field_type, operator: 'equals', value: initialValue(tested) }
              : { field: ref, field_type, operator: 'present' } })
          }}>
          <option value="present">{m.isPresent}</option>
          {tested && isScalar(tested.field_type) && <option value="equals">{m.isEqual}</option>}
        </select>
        {tested && condition.operator === 'equals' && <Literal field={tested} label={m.isEqual}
          value={condition.value} options={options}
          onChange={value => onChange({ ...rule, condition: { ...condition, value } })} />}
      </>
    }
    case 'unique': {
      const chosen = [field.key, ...rule.with_fields.map(item => refKey(item.field))]
      const free = (kept?: string) => fields.filter(item =>
        isScalar(item.field_type) && (item.key === kept || !chosen.includes(item.key)))
      return <>
        <span className="text-sm">{m.uniqueWith}</span>
        {[...rule.with_fields, null].slice(0, MAX_EXTRA_FIELDS).map((item, position) =>
          <FieldSelect key={position} aria-label={m.uniqueWith} empty="—"
            value={item?.field ?? null} fields={free(item ? refKey(item.field) : undefined)}
            onChange={next => {
              const others = [...rule.with_fields]
              others.splice(position, 1, ...(next
                ? [{ field: next, field_type: typeOf(refKey(next), fields) }] : []))
              onChange({ ...rule, with_fields: others })
            }} />)}
        <p className="w-full text-xs text-muted-foreground">{m.uniqueHelp}</p>
      </>
    }
  }
}

export function RuleEditor({ rule, index, onChange, onRemove, options }: {
  rule: SchemaRule; index: number
  onChange: (rule: SchemaRule) => void; onRemove: () => void; options: FieldOptions
}) {
  const m = messages.schemas
  const { fields } = options
  const field = fieldFor(rule.field, fields)
  const kinds = field ? kindsFor(field, fields) : [rule.kind]
  return <div className="flex flex-wrap items-center gap-2 rounded-md border p-3">
    <FieldSelect aria-label={m.ruleField(index + 1)} value={rule.field} fields={fields}
      onChange={next => {
        const target = next && fieldFor(next, fields)
        if (target) onChange(newRule(target,
          kindsFor(target, fields).includes(rule.kind) ? rule.kind : 'required', fields))
      }} />
    <select aria-label={m.ruleKind(index + 1)} className={inputClass} value={rule.kind}
      onChange={event => { if (field) onChange(newRule(field, event.target.value as RuleKind, fields)) }}>
      {!kinds.includes(rule.kind) && <option value={rule.kind}>{m[rule.kind]}</option>}
      {kinds.map(kind => <option key={kind} value={kind}>{m[kind]}</option>)}
    </select>
    {field && <RuleDetails rule={rule} field={field} onChange={onChange} options={options} />}
    <Button variant="outline" onClick={onRemove}>{m.removeRule}</Button>
  </div>
}
