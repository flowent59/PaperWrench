/** One panel per kind of field: tick, choose a period, or type a value. */

import * as React from 'react'

import type { FieldCapability } from '@/api/types'
import type { FieldOptions } from '@/components/scans/fields'
import { inputClass } from '@/components/scans/styles'
import { Button } from '@/components/ui/button'
import { formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { cn } from '@/lib/utils'
import { findOperator } from '@/pages/explorer/filter-builder/model'
import { PERIODS } from '@/pages/explorer/filter-builder/periods'

import { canBeFilled, canBeUnfilled, panelFor, toggleValue, type Choice, type TagMode } from './model'

const LONG_LIST = 12

function Tick({ label, count, checked, type = 'checkbox', name, onChange }: {
  label: string; count?: number | null; checked: boolean; type?: 'checkbox' | 'radio'
  name?: string; onChange: () => void
}) {
  return <label className={cn('flex min-h-11 cursor-pointer items-center gap-2.5 rounded-lg border bg-background px-3 py-2 text-sm focus-within:ring-2 focus-within:ring-ring',
    checked ? 'border-primary bg-primary/10 font-semibold' : 'border-input')}>
    <input type={type} name={name} checked={checked} onChange={onChange} className="shrink-0" />
    <span className="min-w-0 flex-1 break-words">{label}</span>
    {count != null && <span aria-hidden="true" className="font-normal text-muted-foreground">{formatNumber(count)}</span>}
  </label>
}

const GRID = 'grid gap-2 sm:grid-cols-2 lg:grid-cols-3'

interface PanelProps {
  field: FieldCapability
  choice: Choice | null
  onChange: (choice: Choice | null) => void
  options: FieldOptions
}

/** "Rempli" and "Vide", for every field that can say so. */
function Presence({ field, choice, onChange, filled = true }: PanelProps & { filled?: boolean }) {
  const m = messages.picker
  const pick = (kind: 'filled' | 'unfilled') => onChange(choice?.kind === kind ? null : { kind })
  return <>
    {filled && canBeFilled(field) && <Tick label={m.filled} checked={choice?.kind === 'filled'} onChange={() => pick('filled')} />}
    {canBeUnfilled(field) && <Tick label={m.withoutValue(field.key, m.unfilled)}
      checked={choice?.kind === 'unfilled'} onChange={() => pick('unfilled')} />}
  </>
}

function ValuesPanel(props: PanelProps) {
  const m = messages.picker
  const { field, choice, onChange, options } = props
  const [search, setSearch] = React.useState('')
  const group = React.useId()
  const chosen = choice?.kind === 'values' ? choice : null
  const known = field.field_type === 'select'
    ? field.select_options.map(option => ({ id: option.id as number | string, name: option.label, count: null }))
    : (options.references[field.reference_kind ?? ''] ?? [])
      .map(item => ({ id: item.id as number | string, name: item.name, count: item.document_count ?? null }))
  const gone = (chosen?.values ?? []).filter(value => !known.some(item => item.id === value))
    .map(value => ({ id: value, name: `#${value}`, count: null }))
  const all = [...known, ...gone].sort((a, b) => a.name.localeCompare(b.name))
  const wanted = search.trim().toLocaleLowerCase()
  const shown = all.filter(item => item.name.toLocaleLowerCase().includes(wanted) || chosen?.values.includes(item.id))
  const modes = (['has_any_of', 'has_all_of', 'has_none_of'] as TagMode[]).filter(mode => findOperator(field, mode))

  return <div className="space-y-3">
    {all.length > LONG_LIST && <input type="search" className={`${inputClass} w-full`} placeholder={m.find}
      aria-label={m.find} value={search} onChange={event => setSearch(event.target.value)} />}
    {all.length === 0 && <p className="text-sm">{m.noValue}</p>}
    {all.length > 0 && shown.length === 0 && <p role="status" className="text-sm">{m.nothingFound}</p>}
    <div className="max-h-80 overflow-y-auto p-0.5"><div className={GRID}>
      {shown.map(item => <Tick key={item.id} label={item.name} count={item.count}
        checked={chosen?.values.includes(item.id) ?? false} onChange={() => onChange(toggleValue(choice, item.id))} />)}
      <Presence {...props} filled={field.field_type === 'select'} />
    </div></div>
    {field.field_type === 'tag_set' && chosen && modes.length > 1 && <fieldset className="space-y-1 text-sm">
      <legend>{m.tagModeLabel}</legend>
      <div className="flex flex-wrap gap-x-5 gap-y-1">{modes.map(mode =>
        <label key={mode} className="flex items-center gap-2"><input type="radio" name={group}
          checked={(chosen.tagMode ?? 'has_any_of') === mode}
          onChange={() => onChange({ ...chosen, tagMode: mode })} />{m.tagMode(mode, mode)}</label>)}</div>
    </fieldset>}
  </div>
}

function Bounds({ field, choice, onChange }: PanelProps) {
  const m = messages.picker
  const date = panelFor(field) === 'date'
  const range = choice?.kind === 'range' ? choice : { kind: 'range' as const, min: null, max: null }
  const [text, setText] = React.useState({ min: String(range.min ?? ''), max: String(range.max ?? '') })
  const parse = (value: string): string | number | null => {
    const clean = value.trim().replace(/\s/gu, '').replace(',', '.')
    if (clean === '') return null
    if (date) return clean
    if (!/^-?\d+(\.\d+)?$/u.test(clean)) return null
    return field.field_type === 'monetary' ? clean : Number(clean)
  }
  const change = (side: 'min' | 'max', value: string) => {
    const next = { ...text, [side]: value }
    setText(next)
    const min = parse(next.min)
    const max = parse(next.max)
    onChange(min === null && max === null ? null : { kind: 'range', min, max })
  }
  const min = parse(text.min)
  const max = parse(text.max)
  const reversed = min !== null && max !== null && (date ? min > max : Number(min) > Number(max))
  return <div className="flex flex-wrap items-end gap-3 text-sm">
    {(['min', 'max'] as const).map(side => <label key={side} className="space-y-1">
      <span className="block">{date ? side === 'min' ? m.from : m.to : m[side]}</span>
      <input type={date ? 'date' : 'text'} inputMode={date ? undefined : 'decimal'} className={inputClass}
        aria-invalid={reversed} value={text[side]} onChange={event => change(side, event.target.value)} />
    </label>)}
    {reversed && <p role="alert" className="w-full text-destructive">{m.badRange}</p>}
  </div>
}

function DatePanel(props: PanelProps) {
  const m = messages.picker
  const { field, choice, onChange } = props
  // A period replaces the typed dates, which must then leave their boxes.
  const typed = choice?.kind === 'range' ? 'range' : choice === null ? 'none' : 'other'
  const [last, setLast] = React.useState(typed)
  const [round, setRound] = React.useState(0)
  if (typed !== last) {
    setLast(typed)
    if (typed === 'other') setRound(round + 1)
  }
  return <div className="space-y-3">
    <div className={GRID}>
      {findOperator(field, 'in_period') && PERIODS.map(period => {
        const checked = choice?.kind === 'period' && choice.period === period
        return <Tick key={period} label={m.period(period, period)} checked={checked}
          onChange={() => onChange(checked ? null : { kind: 'period', period })} />
      })}
      <Presence {...props} filled={field.source === 'custom_field'} />
    </div>
    <p className="text-sm font-medium">{m.exactDates}</p>
    <Bounds key={round} {...props} />
  </div>
}

function TextPanel({ choice, onChange, ...props }: PanelProps) {
  const m = messages.picker
  const current = choice?.kind === 'text' ? choice : null
  const [text, setText] = React.useState(current?.text ?? '')
  const [exact, setExact] = React.useState(current?.exact ?? false)
  const apply = (value: string, whole: boolean) =>
    onChange(value.trim() === '' ? null : { kind: 'text', text: value.trim(), exact: whole })
  return <div className="space-y-3">
    <div className="flex flex-wrap items-end gap-2">
      <label className="min-w-0 flex-1 space-y-1 text-sm"><span className="block">{m.textLabel}</span>
        <input className={`${inputClass} w-full`} value={text} onChange={event => setText(event.target.value)}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); apply(text, exact) } }}
          onBlur={() => { if (text.trim() !== (current?.text ?? '')) apply(text, exact) }} /></label>
      <Button type="button" variant="outline" onClick={() => apply(text, exact)}>{m.apply}</Button>
    </div>
    {findOperator(props.field, 'equals') && <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={exact} onChange={event => {
        setExact(event.target.checked); if (text.trim()) apply(text, event.target.checked)
      }} />{m.exactLabel}</label>}
    <div className={GRID}><Presence choice={choice} onChange={onChange} {...props} /></div>
  </div>
}

export function FieldPanel(props: PanelProps) {
  const m = messages.picker
  const { choice, onChange, field } = props
  switch (panelFor(field)) {
    case 'values': return <ValuesPanel {...props} />
    case 'date': return <DatePanel {...props} />
    case 'text': return <TextPanel {...props} />
    case 'range': return <div className="space-y-3">
      <Bounds {...props} />
      <div className={GRID}><Presence {...props} /></div>
    </div>
    case 'boolean': return <div className={GRID}>
      {[true, false].map(value => <Tick key={String(value)} label={value ? m.yes : m.no}
        checked={choice?.kind === 'boolean' && choice.value === value}
        onChange={() => onChange(choice?.kind === 'boolean' && choice.value === value ? null : { kind: 'boolean', value })} />)}
      <Presence {...props} filled={false} />
    </div>
    default: return <div className={GRID}><Presence {...props} /></div>
  }
}
