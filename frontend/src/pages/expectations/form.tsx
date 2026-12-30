import * as React from 'react'

import type { Expectation, ExpectationInput, FieldCapability, FieldRef, GroupValue } from '@/api/types'
import { DocumentPicker } from '@/components/document-picker'
import { describeQuery } from '@/components/document-picker/model'
import { FieldSelect } from '@/components/scans/field-select'
import { fieldFor, type FieldOptions } from '@/components/scans/fields'
import { inputClass } from '@/components/scans/styles'
import { useScopeReady } from '@/components/scans/use-scope-ready'
import { Button } from '@/components/ui/button'
import { Choice, Step } from '@/components/ui/choice'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { blankExpectation, dayFirst, problem } from './model'
import { PeriodChoice } from './period-choice'

const PERIOD_TYPES = ['date', 'datetime', 'text', 'long_text', 'select']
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

export function ExpectationForm({ selected, onSave, onDelete, onCancel, options, busy }: {
  selected: Expectation | null
  onSave: (draft: ExpectationInput) => void
  onDelete: () => void
  onCancel: () => void
  options: FieldOptions
  busy: boolean
}) {
  const m = messages.expectations
  const [draft, setDraft] = React.useState<ExpectationInput>(() => selected
    ? { name: selected.name, definition: { ...selected.definition,
      day_first: selected.definition.day_first ?? dayFirst() } } : blankExpectation())
  const { definition } = draft
  const set = (change: Partial<ExpectationInput['definition']>) =>
    setDraft({ ...draft, definition: { ...definition, ...change } })
  const scopeReady = useScopeReady(definition.applies_when)
  const missing = problem(draft)
  const groupField = definition.group_by ? fieldFor(definition.group_by, options.fields) : undefined
  const autoName = fillIn(m.autoName[definition.frequency], {
    documents: describeQuery(definition.applies_when, options) }).slice(0, 255)
  const special = definition.group_by !== null || definition.end !== null

  return <div className="space-y-5">
    <Step number={1} title={m.which}>
      <DocumentPicker title={null} query={definition.applies_when} onChange={applies_when => set({ applies_when })} />
    </Step>
    <Step number={2} title={m.howOften}>
      <div className="flex flex-wrap gap-2">{FREQUENCIES.map(item => <Choice key={item}
        active={definition.frequency === item} onClick={() => set({ frequency: item })}>{m.frequencies[item]}</Choice>)}</div>
      <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm">{m.start}
        <input type="date" className={inputClass} value={definition.start}
          onChange={event => set({ start: event.target.value })} />
      </label>
      <details className="rounded-lg border" open={special || undefined}>
        <summary className="cursor-pointer px-4 py-2.5 text-sm text-muted-foreground focus-ring">{m.advanced}</summary>
        <div className="space-y-4 border-t p-4">
          <div className="grid gap-4 text-sm sm:grid-cols-2">
            <label className="flex min-w-0 flex-col gap-1">{m.otherPeriodField}
              <FieldSelect value={definition.period_field}
                fields={options.fields.filter(field => PERIOD_TYPES.includes(field.field_type))}
                onChange={next => { if (next) set({ period_field: next }) }} />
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
        </div>
      </details>
    </Step>
    <PeriodChoice number={3} definition={definition} options={options} ready={scopeReady}
      onChange={period_field => set({ period_field })} />
    <div className="space-y-4 rounded-lg bg-muted/60 p-4 sm:p-5">
      <label className="block space-y-1 text-sm">{m.name}
        <input className={`${inputClass} block w-full`} value={draft.name} maxLength={255} placeholder={autoName}
          onChange={event => setDraft({ ...draft, name: event.target.value })} />
      </label>
      {missing && <p role="status" className="text-sm">{missing}</p>}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || missing !== null || !scopeReady}
          onClick={() => onSave({ ...draft, name: draft.name.trim() || autoName })}>{m.save}</Button>
        <Button variant="outline" disabled={busy} onClick={onCancel}>{messages.system.cancelEdit}</Button>
        {selected && <Button variant="ghost" disabled={busy} onClick={onDelete}>{m.delete}</Button>}
      </div>
    </div>
  </div>
}
