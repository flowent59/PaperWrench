import * as React from 'react'

import type { ChartDefinition, ChartDisplay, ChartRangeKind, ChartSplit } from '@/api/types'
import { Figure } from '@/components/charts/figure'
import type { FieldOptions } from '@/components/scans/fields'
import { inputClass } from '@/components/scans/styles'
import { useScopeReady } from '@/components/scans/use-scope-ready'
import { Button } from '@/components/ui/button'
import { Choice, Step } from '@/components/ui/choice'
import { messages } from '@/i18n/messages'

import {
  allowed, autoName, blankSubject, change, isDrawn, MAX_SOURCES, problem, toDefinition, type ChartDraft,
} from './model'
import { SubjectFields } from './subject'

const DISPLAYS: ChartDisplay[] = ['bars', 'line', 'number', 'share']
const CALCULATIONS = ['sum', 'average', 'last', 'minimum', 'maximum'] as const
const RANGES: ChartRangeKind[] = ['last_12_months', 'this_year', 'year', 'between', 'all']
const GROUPS = ['monthly', 'quarterly', 'yearly'] as const

function Question({ title, children }: { title: string; children: React.ReactNode }) {
  return <fieldset className="min-w-0 space-y-2"><legend className="text-sm font-semibold">{title}</legend>
    <div className="flex flex-wrap items-center gap-2">{children}</div></fieldset>
}

function Tick({ checked, disabled, onChange, children }: {
  checked: boolean; disabled: boolean; onChange: (checked: boolean) => void; children: React.ReactNode
}) {
  return <label className={`flex min-h-9 items-center gap-2 text-sm ${disabled ? 'opacity-50' : ''}`}>
    <input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} />{children}</label>
}

export function ChartEditor({ initial, initialName, options, busy, error, onSave, onCancel }: {
  initial: ChartDraft
  initialName: string
  options: FieldOptions
  busy: boolean
  error: string | null
  onSave: (name: string, definition: ChartDefinition) => void
  onCancel: () => void
}) {
  const m = messages.analytics
  const [first] = React.useState(initial)
  const [draft, setDraft] = React.useState(first)
  const [name, setName] = React.useState(initialName)
  const set = (next: Partial<ChartDraft>) => setDraft(current => change(current, next))
  const ready = useScopeReady(draft.subject.applies_when)
  const otherReady = useScopeReady(draft.other?.applies_when ?? {})
  const possible = allowed(draft)
  // Nothing was asked yet: a first drawing would answer another question.
  const missing = initialName === '' && draft === first ? m.startHere : problem(draft)
  const counting = draft.subject.fields.length === 0
  const definition = React.useMemo(() => toDefinition(draft), [draft])
  const suggested = autoName(draft, options)
  const drawn = isDrawn(draft.display)
  const { range } = draft
  const further = draft.other !== null || draft.compare_years || draft.cumulative || draft.target !== null
    || draft.subject.divided_by !== null
  const divisors = options.fields.filter(field => ['integer', 'float', 'monetary'].includes(field.field_type)
    && !draft.subject.fields.some(item => item.field_id === field.custom_field_id))
  const currencies = [...new Set([draft.target?.currency ?? '', 'EUR', 'CHF', 'USD', 'GBP', 'CAD'])].filter(Boolean)
  const money = draft.subject.fields.some(field => options.fields.some(item =>
    item.custom_field_id === field.field_id && item.field_type === 'monetary'))

  return <div className="space-y-5 [counter-reset:step]">
    <SubjectFields value={draft.subject} onChange={subject => set({ subject })} options={options}
      frequency={draft.group_by} dayFirst={draft.day_first} max={draft.other ? MAX_SOURCES - 1 : MAX_SOURCES} />
    <Step title={m.howShown}>
      <Question title={m.shape}>{DISPLAYS.map(item => <Choice key={item} active={draft.display === item}
        disabled={item === 'share' && !possible.share} onClick={() => set({ display: item })}>{m.displays[item]}</Choice>)}</Question>
      {!counting && <Question title={m.howCounted}>{CALCULATIONS.map(item => <Choice key={item} active={draft.calculation === item}
        onClick={() => set({ calculation: item })}>{m.calculations[item]}</Choice>)}</Question>}
      {drawn && <Question title={m.groupBy}>{GROUPS.map(item => <Choice key={item} active={draft.group_by === item}
        onClick={() => set({ group_by: item })}>{m.groups[item]}</Choice>)}</Question>}
      <Question title={m.period}>
        {RANGES.map(item => <Choice key={item} active={range.kind === item} onClick={() => set({ range:
          item === 'year' ? { kind: item, year: new Date().getFullYear() - 1 }
            : item === 'between' ? { kind: item, start: `${new Date().getFullYear() - 1}-01-01`, end: `${new Date().getFullYear()}-12-31` }
              : { kind: item } })}>{m.ranges[item]}</Choice>)}
        {range.kind === 'year' && <input type="number" min={1900} max={2100} aria-label={m.ranges.year} className={`${inputClass} w-28`}
          value={range.year ?? ''} onChange={event => set({ range: { kind: 'year',
            year: event.target.value ? Math.trunc(Number(event.target.value)) : null } })} />}
        {range.kind === 'between' && <>
          <input type="date" aria-label={m.start} className={inputClass} value={range.start ?? ''}
            onChange={event => set({ range: { ...range, start: event.target.value || null } })} />
          <input type="date" aria-label={m.end} className={inputClass} value={range.end ?? ''}
            onChange={event => set({ range: { ...range, end: event.target.value || null } })} /></>}
      </Question>
      {possible.split && <Question title={draft.display === 'share' ? m.shareBy : m.splitBy}>
        {([null, 'correspondent', 'document_type'] as (ChartSplit | null)[]).filter(item => item !== null || draft.display !== 'share')
          .map(item => <Choice key={item ?? 'none'} active={draft.split_by === item} onClick={() => set({ split_by: item })}>
            {item === null ? m.noSplit : m.splits[item]}</Choice>)}</Question>}
      <details className="rounded-lg border" open={further || undefined}>
        <summary className="cursor-pointer px-4 py-2.5 text-sm text-muted-foreground focus-ring">{m.compare}</summary>
        <div className="space-y-4 border-t p-4">
          <Tick checked={draft.compare_years} disabled={!possible.years} onChange={compare_years => set({ compare_years })}>{m.compareYears}</Tick>
          <Tick checked={draft.cumulative} disabled={!possible.cumulative} onChange={cumulative => set({ cumulative })}>{m.cumulative}</Tick>
          {!counting && divisors.length > 0 && <label className="flex flex-wrap items-center gap-2 text-sm">{m.divideBy}
            <select className={inputClass} value={draft.subject.divided_by?.field_id ?? ''} onChange={event => {
              const field = divisors.find(item => String(item.custom_field_id) === event.target.value)
              set({ subject: { ...draft.subject, divided_by: field ? { source: 'custom_field',
                field_id: field.custom_field_id as number, display_name: field.label } : null } })
            }}>
              <option value="">{m.noDivision}</option>
              {divisors.map(field => <option key={field.key} value={field.custom_field_id ?? ''}>{field.label}</option>)}
            </select></label>}
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label className="flex flex-wrap items-center gap-2">{m.target}
              <input type="number" step="any" className={`${inputClass} w-32`} value={draft.target?.value ?? ''}
                onChange={event => set({ target: event.target.value === '' ? null
                  : { value: event.target.value, currency: money ? draft.target?.currency ?? 'EUR' : null } })} /></label>
            {money && draft.target && <select aria-label={m.currency} className={inputClass} value={draft.target.currency ?? 'EUR'}
              onChange={event => set({ target: draft.target && { ...draft.target, currency: event.target.value } })}>
              {currencies.map(item => <option key={item}>{item}</option>)}</select>}
          </div>
          {draft.other === null
            ? <Button variant="outline" className="h-auto min-h-9 whitespace-normal" disabled={draft.subject.fields.length >= MAX_SOURCES || draft.display === 'share'}
              onClick={() => set({ other: blankSubject() })}>{m.addOther}</Button>
            : <section aria-label={m.other} className="space-y-4 rounded-lg bg-muted/60 p-3 [counter-reset:step] sm:p-4">
              <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">{m.other}</h3>
                <Button variant="ghost" size="sm" onClick={() => set({ other: null })}>{m.removeOther}</Button></div>
              <SubjectFields value={draft.other} onChange={other => set({ other })} options={options} frequency={draft.group_by}
                dayFirst={draft.day_first} max={counting ? 0 : Math.max(1, MAX_SOURCES - draft.subject.fields.length)} />
            </section>}
        </div>
      </details>
    </Step>
    <Step title={m.preview}>
      {missing ? <p role="status" className="text-sm">{missing}</p>
        : ready && otherReady ? <Figure definition={definition} name={name.trim() || suggested} compact />
          : <p role="status" className="text-sm">{m.computing}</p>}
    </Step>
    <div className="space-y-4 rounded-lg bg-muted/60 p-4 sm:p-5">
      <label className="block space-y-1 text-sm">{m.name}
        <input className={`${inputClass} block w-full`} value={name} maxLength={255} placeholder={suggested}
          onChange={event => setName(event.target.value)} /></label>
      <p className="text-sm text-muted-foreground">{m.keepHelp}</p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || missing !== null || !ready || !otherReady}
          onClick={() => onSave(name.trim() || suggested, definition)}>{m.keep}</Button>
        <Button variant="outline" disabled={busy} onClick={onCancel}>{messages.system.cancelEdit}</Button>
      </div>
    </div>
  </div>
}
