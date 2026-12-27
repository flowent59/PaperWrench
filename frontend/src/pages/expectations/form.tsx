import * as React from 'react'

import type { Expectation, ExpectationInput, FieldCapability, FieldRef, GroupValue } from '@/api/types'
import { FieldSelect } from '@/components/scans/field-select'
import { fieldFor, type FieldOptions } from '@/components/scans/fields'
import { ScopeEditor } from '@/components/scans/scope-editor'
import { inputClass } from '@/components/scans/styles'
import { useScopeReady } from '@/components/scans/use-scope-ready'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { problem } from './model'

const GROUP_TYPES = ['text', 'select', 'reference', 'integer']
const FREQUENCIES = ['monthly', 'quarterly', 'yearly'] as const

function GroupLines({ field, value, onChange }: {
  field: FieldCapability; value: GroupValue[]; onChange: (value: GroupValue[]) => void
}) {
  const m = messages.expectations
  const integers = field.field_type === 'integer'
  const [text, setText] = React.useState(() => value.join('\n'))
  const lines = [...new Set(text.split('\n').map(line => line.trim()).filter(Boolean))]
  const invalid = integers && lines.some(line => !/^-?\d+$/u.test(line))
  return <label className="block space-y-1 text-sm">{m.groupsLines}
    <textarea className={`${inputClass} block h-28 w-full py-2`} value={text} aria-invalid={invalid}
      onChange={event => {
        setText(event.target.value)
        const next = [...new Set(event.target.value.split('\n').map(line => line.trim()).filter(Boolean))]
        if (!integers) onChange(next)
        else onChange(next.every(line => /^-?\d+$/u.test(line)) ? next.map(Number) : [])
      }} />
    {invalid && <span role="alert" className="text-destructive">{m.chooseInteger}</span>}
  </label>
}

function GroupPicker({ field, value, onChange, options }: {
  field: FieldCapability; value: GroupValue[]
  onChange: (value: GroupValue[]) => void; options: FieldOptions
}) {
  const m = messages.expectations
  const known: { value: GroupValue; label: string }[] = field.field_type === 'select'
    ? field.select_options.map(option => ({ value: option.id, label: option.label }))
    : (options.references[field.reference_kind ?? ''] ?? [])
      .map(option => ({ value: option.id, label: option.name }))
  const gone = value.filter(item => !known.some(choice => choice.value === item))
    .map(item => ({ value: item, label: fillIn(m.unknownGroup, { value: item }) }))
  return <div className="max-h-56 space-y-1 overflow-y-auto rounded-md border p-3 text-sm">
    {[...known, ...gone].map(choice => <label key={choice.value} className="flex items-center gap-2">
      <input type="checkbox" checked={value.includes(choice.value)}
        onChange={event => onChange(event.target.checked
          ? [...value, choice.value] : value.filter(item => item !== choice.value))} />
      {choice.label}
    </label>)}
  </div>
}

export function ExpectationForm({ selected, draft, onChange, onSave, onDelete, options, busy }: {
  selected: Expectation | null
  draft: ExpectationInput
  onChange: (draft: ExpectationInput) => void
  onSave: () => void
  onDelete: () => void
  options: FieldOptions
  busy: boolean
}) {
  const m = messages.expectations
  const { definition } = draft
  const set = (change: Partial<ExpectationInput['definition']>) =>
    onChange({ ...draft, definition: { ...definition, ...change } })
  const scopeReady = useScopeReady(definition.applies_when)
  const missing = problem(draft)
  const groupField = definition.group_by ? fieldFor(definition.group_by, options.fields) : undefined

  return <Card><CardContent className="space-y-5 pt-6">
    <h2 className="text-lg font-semibold">{selected ? m.edit : m.create}</h2>
    <label className="block space-y-1 text-sm">{m.name}
      <input className={`${inputClass} block w-full`} value={draft.name} maxLength={255}
        placeholder={m.namePlaceholder}
        onChange={event => onChange({ ...draft, name: event.target.value })} />
    </label>
    <div className="grid gap-4 text-sm sm:grid-cols-2">
      <label className="flex min-w-0 flex-col gap-1">{m.frequency}
        <select className={inputClass} value={definition.frequency}
          onChange={event => set({ frequency: event.target.value as (typeof FREQUENCIES)[number] })}>
          {FREQUENCIES.map(item => <option key={item} value={item}>{m.frequencies[item]}</option>)}
        </select>
      </label>
      <label className="flex min-w-0 flex-col gap-1">{m.periodField}
        <FieldSelect value={definition.period_field}
          fields={options.fields.filter(field => ['date', 'datetime'].includes(field.field_type))}
          onChange={next => { if (next) set({ period_field: next }) }} />
      </label>
      <label className="flex min-w-0 flex-col gap-1">{m.start}
        <input type="date" className={inputClass} value={definition.start}
          onChange={event => set({ start: event.target.value })} />
      </label>
      <label className="flex min-w-0 flex-col gap-1">{m.end}
        <input type="date" className={inputClass} value={definition.end ?? ''}
          min={definition.start || undefined}
          onChange={event => set({ end: event.target.value || null })} />
      </label>
      <label className="flex min-w-0 flex-col gap-1">{m.grace}
        <input type="number" min={0} max={366} step={1} className={inputClass} value={definition.grace_days}
          onChange={event => set({
            grace_days: Math.min(366, Math.max(0, Math.trunc(Number(event.target.value)))),
          })} />
        <span className="text-xs text-muted-foreground">
          {fillIn(m.graceHelp, { timezone: definition.timezone })}</span>
      </label>
      <label className="flex min-w-0 flex-col gap-1">{m.groupBy}
        <FieldSelect value={definition.group_by} empty={m.noGroup}
          fields={options.fields.filter(field => GROUP_TYPES.includes(field.field_type))}
          onChange={(next: FieldRef | null) => set({ group_by: next, expected_groups: [] })} />
      </label>
    </div>
    {groupField && <fieldset className="min-w-0 space-y-2">
      <legend className="font-semibold">{m.groups}</legend>
      <p className="text-sm text-muted-foreground">{m.groupsHelp}</p>
      {['text', 'integer'].includes(groupField.field_type)
        ? <GroupLines key={groupField.key} field={groupField} value={definition.expected_groups}
          onChange={expected_groups => set({ expected_groups })} />
        : <GroupPicker field={groupField} value={definition.expected_groups} options={options}
          onChange={expected_groups => set({ expected_groups })} />}
    </fieldset>}
    <ScopeEditor query={definition.applies_when} options={options}
      onChange={applies_when => set({ applies_when })} />
    {missing && <p role="status" className="text-sm">{missing}</p>}
    <div className="flex flex-wrap gap-2">
      <Button disabled={busy || missing !== null || !scopeReady} onClick={onSave}>{m.save}</Button>
      {selected && <Button variant="outline" disabled={busy} onClick={onDelete}>{m.delete}</Button>}
    </div>
  </CardContent></Card>
}
