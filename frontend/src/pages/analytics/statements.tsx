/** A yearly statement: totals of one year, with the documents that make them. */

import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Download, Printer, RefreshCw } from 'lucide-react'
import * as React from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { analyticsApi } from '@/api/client'
import type { Calculation, ExcludedReason, SavedStatement, StatementDefinition, StatementLine, StatementResult, StatementRow } from '@/api/types'
import { fileName, spreadsheet } from '@/components/charts/csv'
import { dated } from '@/components/charts/documents'
import { formatChange, formatValue, rangeLabel } from '@/components/charts/values'
import { PaperlessLink } from '@/components/documents/paperless-link'
import { useFieldOptions, type FieldOptions } from '@/components/scans/fields'
import { inputClass } from '@/components/scans/styles'
import { Button } from '@/components/ui/button'
import { Choice } from '@/components/ui/choice'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber, labelled } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { download } from '@/lib/download'
import { cn } from '@/lib/utils'
import { dayFirst, periodLabel } from '@/pages/expectations/model'

import { blankSubject, copyName, type Subject } from './model'
import { SubjectFields } from './subject'
import { useSaved } from './use-saved'

const CALCULATIONS = ['sum', 'last', 'average', 'minimum', 'maximum'] as const
const YEARS = 15

/** A longer list scrolls in its own frame. Paper always shows all of it. */
const LONG = 31

interface Draft { name: string; subject: Subject; calculation: Calculation }

const draftOf = (line: StatementLine): Draft => ({ name: line.name, calculation: line.calculation, subject: {
  ...blankSubject(), applies_when: line.source.applies_when, period_field: line.source.period_field,
  fields: line.source.field ? [line.source.field] : [] } })

const autoLine = (line: Draft, index: number) => line.name.trim() || line.subject.fields[0]?.display_name
  || fillIn(messages.statements.lineNumber, { number: index + 1 })

function toLine(line: Draft, index: number): StatementLine {
  const field = line.subject.fields[0] ?? null
  return { name: autoLine(line, index), calculation: field ? line.calculation === 'count' ? 'sum' : line.calculation : 'count',
    source: { applies_when: line.subject.applies_when, period_field: line.subject.period_field, field, divided_by: null } }
}

function StatementEditor({ initial, initialName, options, busy, error, onSave, onCancel }: {
  initial: StatementDefinition | null; initialName: string; options: FieldOptions; busy: boolean; error: string | null
  onSave: (name: string, definition: StatementDefinition) => void; onCancel: () => void
}) {
  const m = messages.statements
  const [name, setName] = React.useState(initialName)
  const [lines, setLines] = React.useState<Draft[]>(() => initial?.lines.map(draftOf)
    ?? [{ name: '', subject: blankSubject(), calculation: 'sum' }])
  const [open, setOpen] = React.useState(initial ? -1 : 0)
  const day = initial ? initial.day_first : dayFirst()
  const set = (index: number, next: Partial<Draft>) =>
    setLines(current => current.map((line, place) => place === index ? { ...line, ...next } : line))

  return <div className="space-y-5">
    <p className="text-sm text-muted-foreground">{m.linesHelp}</p>
    {lines.map((line, index) => <section key={index} aria-label={autoLine(line, index)} className="space-y-4 rounded-lg border p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <label className="block min-w-0 flex-1 basis-60 space-y-1 text-sm">{m.lineName}
          <input className={`${inputClass} block w-full`} maxLength={120} value={line.name} placeholder={autoLine(line, index)}
            onChange={event => set(index, { name: event.target.value })} /></label>
        <div className="flex gap-2">
          {open !== index && <Button variant="outline" size="sm" aria-label={labelled(messages.analytics.change, autoLine(line, index))}
            onClick={() => setOpen(index)}>{messages.analytics.change}</Button>}
          {lines.length > 1 && <Button variant="ghost" size="sm" aria-label={labelled(m.removeLine, autoLine(line, index))}
            onClick={() => { setLines(lines.filter((_, place) => place !== index)); setOpen(-1) }}>{m.removeLine}</Button>}
        </div>
      </div>
      {open === index && <div className="space-y-5 [counter-reset:step]">
        <SubjectFields value={line.subject} onChange={subject => set(index, { subject })} options={options} frequency="yearly"
          dayFirst={day} max={1} />
        {line.subject.fields.length > 0 && <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">{messages.analytics.howCounted}</legend>
          <div className="flex flex-wrap gap-2">{CALCULATIONS.map(item => <Choice key={item} active={line.calculation === item}
            onClick={() => set(index, { calculation: item })}>{messages.analytics.calculations[item]}</Choice>)}</div></fieldset>}
      </div>}
    </section>)}
    <Button variant="outline" disabled={lines.length >= 30} onClick={() => {
      setOpen(lines.length); setLines([...lines, { name: '', subject: blankSubject(), calculation: 'sum' }])
    }}>{m.addLine}</Button>
    <div className="space-y-4 rounded-lg bg-muted/60 p-4 sm:p-5">
      <label className="block space-y-1 text-sm">{messages.analytics.name}
        <input className={`${inputClass} block w-full`} value={name} maxLength={255} placeholder={m.defaultName}
          onChange={event => setName(event.target.value)} /></label>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => onSave(name.trim() || m.defaultName, { version: 1, day_first: day,
          lines: lines.map(toLine) })}>{messages.analytics.keep}</Button>
        <Button variant="outline" disabled={busy} onClick={onCancel}>{messages.system.cancelEdit}</Button>
      </div>
    </div>
  </div>
}

/** Every line with its documents, then what is missing. The totals are those of the page. */
export function statementRows(result: StatementResult): (string | number | null)[][] {
  const m = messages.analytics, s = messages.statements
  return [[s.line, s.kind, m.document, m.date, m.correspondent, m.value, m.currency], ...result.rows.flatMap(row => [
    ...row.totals.map(item => [row.name, s.total, '', String(result.year), '', Number(item.total), item.unit.currency ?? '']),
    ...row.documents.map(item => [row.name, s.counted, item.title, dated(item.dated), item.correspondent,
      item.value === null ? null : Number(item.value), item.unit?.currency ?? '']),
    ...Object.entries(row.to_check).flatMap(([reason, items]) => items.map(item =>
      [row.name, m.excluded[reason as ExcludedReason], item.title, dated(item.dated), item.correspondent, null, ''])),
    ...row.missing.flatMap(item => item.periods.map(period =>
      [row.name, s.missingDocument, [item.expectation, item.group].filter(Boolean).join(' · '), periodLabel(period), '', null, ''])),
  ])]
}

function Row({ row, result }: { row: StatementRow; result: StatementResult }) {
  const m = messages.statements
  const before = rangeLabel({ start: result.previous_start, end: result.previous_end })
  return <section aria-label={row.name} className="space-y-3 rounded-lg border bg-card p-4 shadow-sm print:rounded-none print:border-0 print:border-t print:px-0 print:shadow-none">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <h2 className="min-w-0 break-words text-lg font-semibold">{row.name}</h2>
      <div className="space-y-1 text-right">
        {row.totals.length === 0 && <p className="text-sm">{messages.analytics.noDocument}</p>}
        {row.totals.map(item => <div key={item.key}>
          <p className="text-xl font-semibold">{formatValue(item.total, item.unit)}</p>
          {item.change && <p className="text-xs text-muted-foreground">{fillIn(result.under_way ? m.thanSameDays : m.thanBefore, {
            change: formatChange(item.change, item.unit), year: result.year - 1, range: before })}</p>}
        </div>)}
      </div>
    </div>
    {row.incomplete && <div className="space-y-1 rounded-md border border-warning/40 bg-warning/5 p-3 text-sm">
      <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" />{m.incomplete}</p>
      {row.missing.map(item => <p key={`${item.expectation}-${item.group}`}>{fillIn(m.missing, {
        name: [item.expectation, item.group].filter(Boolean).join(' · '), periods: item.periods.map(periodLabel).join(', ') })}</p>)}
      {Object.entries(row.to_check).map(([reason, items]) => <React.Fragment key={reason}>
        <details className="print:hidden">
        <summary className="cursor-pointer focus-ring">{fillIn(messages.analytics.excludedCount, {
          reason: messages.analytics.excluded[reason as ExcludedReason], count: formatNumber(items.length) })}</summary>
        <ul className="mt-1 space-y-0.5">{items.slice(0, 100).map(item => <li key={item.document_id}>
          <Link className="text-primary underline focus-ring" to={`/documents/${item.document_id}`}>{item.title}</Link>{' '}
          <PaperlessLink documentId={item.document_id} title={item.title} className="text-xs" /></li>)}</ul></details>
        <p className="hidden print:block">{fillIn(messages.analytics.excludedCount, { reason: messages.analytics.excluded[reason as ExcludedReason],
          count: items.slice(0, 100).map(item => item.title).join(', ') })}</p></React.Fragment>)}
    </div>}
    {row.documents.length > 0 && <div className={cn('overflow-x-auto print:max-h-none print:overflow-visible',
      row.documents.length > LONG && 'max-h-[32rem] overflow-y-auto')} tabIndex={0} role="region"
      aria-label={labelled(m.supporting, row.name)}><table className="w-full text-sm">
      <thead><tr className="border-b text-left text-muted-foreground">
        <th scope="col" className="py-1.5 pr-3 font-normal">{messages.analytics.date}</th>
        <th scope="col" className="px-3 py-1.5 font-normal">{messages.analytics.document}</th>
        <th scope="col" className="py-1.5 pl-3 text-right font-normal">{messages.analytics.value}</th></tr></thead>
      <tbody>{row.documents.map(item => <tr key={item.document_id} className="border-b last:border-0">
        <td className="whitespace-nowrap py-1.5 pr-3">{dated(item.dated)}</td>
        <td className="break-words px-3 py-1.5"><Link className="text-primary underline focus-ring print:text-foreground print:no-underline"
          to={`/documents/${item.document_id}`}>{item.title}</Link>
          <span className="block print:hidden"><PaperlessLink documentId={item.document_id} title={item.title} className="text-xs" /></span></td>
        <td className="tabular whitespace-nowrap py-1.5 pl-3 text-right">{item.value !== null && item.unit
          && item.unit.kind !== 'documents' ? formatValue(item.value, item.unit) : ''}</td></tr>)}</tbody></table></div>}
  </section>
}

function Statement({ statement }: { statement: SavedStatement }) {
  const m = messages.statements
  const cache = useQueryClient()
  const now = new Date().getFullYear()
  const [year, setYear] = React.useState(now - 1)
  const [error, setError] = React.useState<unknown>(null)
  const key = ['statement', statement.definition, year]
  const found = useQuery({ queryKey: key, queryFn: () => analyticsApi.statement(statement.definition, year),
    placeholderData: keepPreviousData, retry: false })
  const result = found.data
  const settled = result !== undefined && !found.isPlaceholderData
  return <div className="space-y-5">
    <div className="flex flex-wrap items-center gap-3 print:hidden">
      <label className="flex items-center gap-2 text-sm">{m.year}
        <select className={inputClass} value={year} onChange={event => setYear(Number(event.target.value))}>
          {Array.from({ length: YEARS }, (_, index) => now - index).map(item => <option key={item}>{item}</option>)}</select></label>
      <Button size="sm" disabled={!settled} onClick={() => window.print()}><Printer className="h-3.5 w-3.5" aria-hidden="true" />{m.print}</Button>
      <Button variant="outline" size="sm" disabled={!settled} onClick={() => { if (result) download(spreadsheet(statementRows(result)),
        fileName(`${statement.name} ${result.year}`)) }}><Download className="h-3.5 w-3.5" aria-hidden="true" />{m.export}</Button>
      <Button variant="ghost" size="sm" disabled={!settled} onClick={() => void (async () => {
        setError(null)
        try { cache.setQueryData(key, await analyticsApi.statement(statement.definition, year, true)) } catch (cause) { setError(cause) }
      })()}><RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />{messages.analytics.refresh}</Button>
    </div>
    {found.isError && <p role="alert">{errorMessage(found.error)}</p>}
    {error !== null && <p role="alert">{errorMessage(error)}</p>}
    {!result && !found.isError && <p role="status">{messages.analytics.computing}</p>}
    {result && <div className={found.isPlaceholderData ? 'space-y-4 opacity-60' : 'space-y-4'}>
      <p className="hidden text-lg font-semibold print:block">{fillIn(m.printed, { name: statement.name, year: result.year })}</p>
      {result.under_way && <p role="status" className="text-sm">{m.underWay}</p>}
      {result.rows.map((row, index) => <Row key={index} row={row} result={result} />)}
      <p className="text-xs text-muted-foreground">{m.reminder}</p></div>}
  </div>
}

export function StatementsPage() {
  const m = messages.statements
  const { statementId } = useParams()
  const navigate = useNavigate()
  const options = useFieldOptions()
  const { statements, listing, busy, error, setError, run } = useSaved()
  const [editing, setEditing] = React.useState<SavedStatement | 'new' | null>(null)
  const chosen = statements.find(item => String(item.id) === statementId)
  const close = () => { setError(null); setEditing(null) }

  if (editing !== null) return <div className="mx-auto max-w-4xl space-y-5">
    <h1 className="text-2xl font-semibold">{editing === 'new' ? m.new : m.edit}</h1>
    <StatementEditor initial={editing === 'new' ? null : editing.definition} initialName={editing === 'new' ? '' : editing.name}
      options={options} busy={busy} error={error} onCancel={close}
      onSave={(name, definition) => void (async () => {
        const data = { kind: 'statement' as const, name, definition }
        const saved = await run(() => editing === 'new' ? analyticsApi.create(data) : analyticsApi.update(editing.id, data))
        if (saved) { close(); await navigate(`/analytics/statements/${saved.id}`) }
      })()} />
  </div>
  if (listing.isError) return <p role="alert">{errorMessage(listing.error)}</p>
  if (listing.isPending) return <p role="status">{messages.scans.loading}</p>

  if (statementId !== undefined) {
    if (!chosen) return <p role="alert">{m.gone}</p>
    return <div className="mx-auto max-w-5xl space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 print:hidden">
        <h1 className="min-w-0 break-words text-2xl font-semibold">{chosen.name}</h1>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => setEditing(chosen)}>{messages.analytics.change}</Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void (async () => {
            const copy = await run(() => analyticsApi.create({ kind: 'statement', definition: chosen.definition,
              name: copyName(chosen.name, statements.map(item => item.name)) }))
            if (copy) await navigate(`/analytics/statements/${copy.id}`)
          })()}>{messages.analytics.duplicate}</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => {
            if (window.confirm(m.confirmDelete)) void run(() => analyticsApi.remove(chosen.id).then(() => true)).then(done => done && navigate('/analytics/statements'))
          }}>{messages.analytics.delete}</Button>
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Statement key={chosen.id} statement={chosen} />
    </div>
  }

  return <div className="mx-auto max-w-6xl space-y-6">
    <div className="space-y-1"><h1 className="text-2xl font-semibold">{m.title}</h1>
      <p className="text-sm text-muted-foreground">{m.subtitle}</p></div>
    {statements.length === 0 ? <p>{m.none}</p> : <ul className="grid gap-3 sm:grid-cols-2">{statements.map(item => <li key={item.id}>
      <Link to={`/analytics/statements/${item.id}`} aria-label={item.name}
        className="flex h-full flex-col gap-2 rounded-lg border bg-card p-4 shadow-sm hover:border-primary focus-ring">
        <strong className="break-words">{item.name}</strong>
        <span className="break-words text-sm text-muted-foreground">{item.definition.lines.map(line => line.name).join(', ')}</span>
      </Link></li>)}</ul>}
    <Button onClick={() => setEditing('new')}>{m.new}</Button>
  </div>
}
