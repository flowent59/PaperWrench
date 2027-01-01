/** Coverage grid: one row per group, one column per period. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'
import { Link } from 'react-router'

import { expectationsApi } from '@/api/client'
import type { CoverageCell, CoveragePage, CoverageState, GroupValue } from '@/api/types'
import { PaperlessLink } from '@/components/documents/paperless-link'
import { Pager } from '@/components/scans/pager'
import { inputClass } from '@/components/scans/styles'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatDateValue, formatNumber, labelled } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { periodLabel } from './model'

const m = messages.expectations

/** Never colour alone: each state has its own symbol and its own name. */
const LOOK: Record<CoverageState, { symbol: string; className: string }> = {
  covered: { symbol: '✓', className: 'bg-success/15' },
  missing: { symbol: '✗', className: 'bg-destructive/15 font-bold' },
  undetermined: { symbol: '?', className: 'bg-warning/15' },
  upcoming: { symbol: '…', className: 'bg-muted' },
  excused: { symbol: '–', className: 'bg-muted' },
}
const ORDER = Object.keys(LOOK) as CoverageState[]
/** Period key under which the server files documents without a readable date. */
const UNDATED = '?'

function groupLabel(row: { value: GroupValue | null; label: string | null }): string {
  if (row.value === null) return m.allDocuments
  return row.label ?? fillIn(m.unknownGroup, { value: row.value })
}

interface Selection {
  group: { index: number; value: GroupValue | null } | null
  period: string
  title: string
  cell: CoverageCell | null
}

function Details({ expectationId, selection, due, onClose }: {
  expectationId: number; selection: Selection; due: string | undefined; onClose: () => void
}) {
  const queryClient = useQueryClient()
  const heading = React.useRef<HTMLHeadingElement>(null)
  const [reason, setReason] = React.useState('')
  const { cell, group } = selection
  React.useEffect(() => { heading.current?.focus() }, [])
  const documents = useQuery({
    queryKey: ['coverage-documents', expectationId, group?.index ?? null, selection.period],
    queryFn: () => expectationsApi.documents(expectationId, group?.index ?? null, selection.period),
    enabled: cell === null || cell.count > 0,
  })
  const except = useMutation({
    mutationFn: () => {
      const value = group?.value ?? null
      return cell?.state === 'excused'
        ? expectationsApi.cancelExcuse(expectationId, value, selection.period)
        : expectationsApi.excuse(expectationId, value, selection.period, reason)
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['coverage', expectationId] })
      onClose()
    },
  })
  const data = documents.data
  return <section className="space-y-3 rounded-md border p-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 ref={heading} tabIndex={-1} className="font-semibold">{selection.title}</h3>
      <Button size="sm" variant="outline" onClick={onClose}>{m.close}</Button>
    </div>
    {due && cell?.count === 0 && <p>{fillIn(m.due, { date: formatDateValue(`${due}T00:00:00`) })}</p>}
    {cell?.reason && <p>{fillIn(m.reasonShown, { reason: cell.reason })}</p>}
    {documents.isError && <p role="alert">{errorMessage(documents.error)}</p>}
    {documents.isLoading && <p>{messages.scans.loading}</p>}
    {cell?.count === 0 && <p>{m.noDocuments}</p>}
    {data && <>
      <ul className="space-y-1">{data.items.map(item => <li key={item.document_id}>
        {item.available ? <>
          <Link className="underline" to={`/documents/${item.document_id}`}>
            {item.title}</Link>{' '}
          <span className="text-muted-foreground">{fillIn(m.dateValue, {
            value: item.period_value == null || item.period_value === ''
              ? m.noDate : String(item.period_value),
          })}</span>{' '}
          <PaperlessLink documentId={item.document_id} title={item.title} />
        </> : messages.scans.unavailable}
      </li>)}</ul>
      {data.items.length < data.total && <p>{fillIn(m.more, {
        shown: data.items.length, total: formatNumber(data.total),
      })}</p>}
    </>}
    {except.isError && <p role="alert" className="text-destructive">{errorMessage(except.error)}</p>}
    {cell?.state === 'excused' && <Button variant="outline" disabled={except.isPending}
      onClick={() => except.mutate()}>{m.cancelExcuse}</Button>}
    {cell && cell.state !== 'excused' && cell.count === 0 && <div className="flex flex-wrap items-end gap-3">
      <label className="flex min-w-0 flex-col gap-1">{m.reason}
        <input className={inputClass} value={reason} maxLength={500}
          onChange={event => setReason(event.target.value)} />
      </label>
      <Button variant="outline" disabled={except.isPending} onClick={() => except.mutate()}>{m.excuse}</Button>
    </div>}
  </section>
}

/** Without groups there is one line: a calendar reads better than a table. */
function Calendar({ data, row, label, onSelect }: {
  data: CoveragePage; row: CoveragePage['rows'][number]; label: string; onSelect: (selection: Selection) => void
}) {
  return <ul aria-label={label} className="grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-2">
    {row.cells.map(cell => {
      const title = labelled(periodLabel(cell.period), m.states[cell.state])
      return <li key={cell.period}><button type="button" aria-label={title}
        className={cn('flex min-h-14 w-full flex-col justify-center rounded-lg border px-3 py-2 text-left text-sm focus-ring',
          LOOK[cell.state].className, cell.state === 'missing' ? 'border-destructive' : 'border-input')}
        onClick={() => onSelect({ group: row, period: cell.period, title, cell })}>
        <strong>{periodLabel(cell.period)}</strong>
        <span><span aria-hidden="true">{LOOK[cell.state].symbol} </span>{m.states[cell.state]}
          {cell.count > 1 && ` (${cell.count})`}</span></button></li>
    })}
    {data.undated > 0 && row.undated > 0 && <li><Button variant="outline" className="h-full min-h-14 w-full whitespace-normal"
      onClick={() => onSelect({ group: row, period: UNDATED, cell: null, title: m.undatedColumn })}>
      {m.undatedColumn} ({row.undated})</Button></li>}
  </ul>
}

function Grid({ data, label, onSelect }: { data: CoveragePage; label: string; onSelect: (selection: Selection) => void }) {
  return <div className="overflow-x-auto focus-ring" tabIndex={0} role="region" aria-label={label}>
    <table className="text-sm">
      <thead><tr className="border-b">
        <th scope="col" className="sticky left-0 bg-card p-2 text-left">{m.group}</th>
        {data.periods.map(period => <th scope="col" key={period.key}
          className="whitespace-nowrap p-2 text-xs font-medium">{periodLabel(period.key)}</th>)}
        {data.undated > 0 && <th scope="col" className="p-2 text-xs font-medium">{m.undatedColumn}</th>}
      </tr></thead>
      <tbody>{data.rows.map(row => <tr key={row.index} className="border-b last:border-0">
        <th scope="row" className="sticky left-0 max-w-40 break-words bg-card p-2 text-left font-medium">
          {groupLabel(row)}</th>
        {row.cells.map(cell => {
          const names = { group: groupLabel(row), period: periodLabel(cell.period) }
          const label = fillIn(m.cell, { ...names, state: m.states[cell.state] })
          return <td key={cell.period} className="p-1 text-center">
            <button type="button" title={label}
              aria-label={cell.count > 0 ? `${label}, ${m.count(cell.count)}` : label}
              className={cn('h-8 min-w-10 rounded px-1 focus-ring', LOOK[cell.state].className)}
              onClick={() => onSelect({ group: row, period: cell.period, title: label, cell })}>
              {LOOK[cell.state].symbol}{cell.count > 1 && ` ${cell.count}`}</button>
          </td>
        })}
        {data.undated > 0 && <td className="p-1 text-center">
          {row.undated > 0 && <Button size="sm" variant="outline"
            aria-label={`${groupLabel(row)}, ${fillIn(m.undated, { count: row.undated })}`}
            onClick={() => onSelect({ group: row, period: UNDATED, cell: null,
              title: `${groupLabel(row)}, ${m.undatedColumn}` })}>{row.undated}</Button>}
        </td>}
      </tr>)}</tbody>
    </table>
  </div>
}

export function Coverage({ expectationId, name, onAddGroup, busy }: {
  expectationId: number
  name: string
  onAddGroup: (value: GroupValue) => void
  busy: boolean
}) {
  const [page, setPage] = React.useState(1)
  const [selection, setSelection] = React.useState<Selection | null>(null)
  const coverage = useQuery({
    queryKey: ['coverage', expectationId, page],
    queryFn: () => expectationsApi.coverage(expectationId, page),
    placeholderData: previous => previous,
  })
  const data = coverage.data
  if (coverage.isError) return <p role="alert">{errorMessage(coverage.error)}</p>
  if (!data) return <p>{messages.scans.loading}</p>
  const missing = data.totals.missing ?? 0
  const toCheck = data.totals.undetermined ?? 0
  const verdict = [missing > 0 ? m.verdict(missing, formatNumber(missing)) : '',
    toCheck > 0 ? m.verdictToCheck(toCheck, formatNumber(toCheck)) : ''].filter(Boolean).join(' ')
  const [only] = data.rows
  const label = fillIn(m.calendar, { name })

  return <div className="space-y-4">
    {data.outdated && <p role="status" className="text-sm text-warning">{messages.scans.outdated}</p>}
    <p className="font-medium">{verdict || `✓ ${m.allThere}`}</p>
    {only && only.value === null ? <Calendar data={data} row={only} label={label} onSelect={setSelection} />
      : <>
        <ul className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
          {ORDER.filter(state => (data.totals[state] ?? 0) > 0).map(state => <li key={state} className="flex items-center gap-2">
            <span aria-hidden="true" className={cn('inline-flex h-6 min-w-8 items-center justify-center rounded',
              LOOK[state].className)}>{LOOK[state].symbol}</span>
            {m.states[state]} ({formatNumber(data.totals[state] ?? 0)})
          </li>)}
        </ul>
        <Grid data={data} label={label} onSelect={setSelection} />
      </>}
    <Pager page={page} pages={data.page_count} onChange={next => { setPage(next); setSelection(null) }} />
    {selection && <Details key={`${selection.group?.index}-${selection.period}`} expectationId={expectationId}
      selection={selection} due={data.periods.find(period => period.key === selection.period)?.due}
      onClose={() => setSelection(null)} />}
    <ul className="space-y-1 text-sm">
      {toCheck > 0 && <li>{m.undetermined}</li>}
      {data.undated > 0 && <li>{fillIn(m.undated, { count: formatNumber(data.undated) })}</li>}
      {data.ungrouped > 0 && <li>{fillIn(m.ungrouped, { count: formatNumber(data.ungrouped) })}</li>}
      {data.out_of_range > 0 && <li>{fillIn(m.outOfRange, { count: formatNumber(data.out_of_range) })}</li>}
    </ul>
    {data.other_groups.length > 0 && <section className="space-y-2 text-sm">
      <h3 className="font-semibold">{m.otherGroups}</h3>
      <ul className="space-y-1">{data.other_groups.map(group => <li key={group.value}
        className="flex flex-wrap items-center gap-2">
        <span>{groupLabel(group)}, {m.count(group.count)}</span>
        <Button size="sm" variant="outline" disabled={busy} aria-label={labelled(m.addGroup, groupLabel(group))}
          onClick={() => onAddGroup(group.value)}>{m.addGroup}</Button>
      </li>)}</ul>
    </section>}
  </div>
}
