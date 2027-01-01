/** One chart: its figures, what changed, what was left out, and the documents behind each number. */

import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { Download, RefreshCw } from 'lucide-react'
import * as React from 'react'

import { analyticsApi } from '@/api/client'
import type { ChartDefinition, ChartResult, ChartSelection, ChartSeries, ExcludedReason } from '@/api/types'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { download } from '@/lib/download'
import { cn } from '@/lib/utils'
import { periodLabel } from '@/pages/expectations/model'

import { fileName, spreadsheet } from './csv'
import { dated, FigureDocuments } from './documents'
import { Plot, targetFits } from './plot'
import {
  colour, formatChange, formatPercent, formatValue, panels, previousLabel, rangeLabel, seriesLabel, slotLabel, unitKey,
} from './values'

const REASONS: ExcludedReason[] = ['no_value', 'invalid_value', 'no_divisor', 'no_period', 'out_of_range']

type Open = { selection: ChartSelection; title: string }
type Show = (selection: ChartSelection, title: string) => void

function Headline({ series, precise }: { series: ChartSeries; precise: boolean }) {
  const m = messages.analytics
  const index = series.points.reduce((last, point, place) => point.count > 0 ? place : last, -1)
  const point = series.points[index]
  if (!point || point.value === null) return null
  const before = series.points[index - 1]
  return <p className="text-sm">
    <span className="text-muted-foreground">{periodLabel(point.period)}</span>{' '}
    <strong className="text-lg">{formatValue(point.value, series.unit, precise)}</strong>
    {point.change && before && <span className="text-muted-foreground">{' '}
      {fillIn(m.than, { change: formatChange(point.change, series.unit, precise), period: periodLabel(before.period) })}</span>}
  </p>
}

function Numbers({ definition, result, show }: { definition: ChartDefinition; result: ChartResult; show: Show }) {
  const m = messages.analytics
  return <ul className="flex flex-wrap gap-x-10 gap-y-4">{result.series.map(item => {
    const precise = definition.sources[item.source]?.divided_by != null
    const label = seriesLabel(item, definition.sources)
    return <li key={item.key} className="min-w-0 space-y-1">
      <p className="break-words text-sm text-muted-foreground">{label}</p>
      <p className="break-words text-4xl font-semibold sm:text-5xl">{formatValue(item.total, item.unit, precise)}</p>
      {item.change && <p className="text-sm">{formatChange(item.change, item.unit, precise)}{' '}
        <span className="text-muted-foreground">{previousLabel(definition.range, result)}</span></p>}
      {targetFits(definition.target, item.unit) && <p className="text-sm text-muted-foreground">
        {fillIn(m.targetShown, { value: formatValue(definition.target.value, item.unit, precise) })}</p>}
      <Button variant="link" size="sm" className="h-auto px-0 underline" onClick={() => show({ series: item.key }, label)}>
        {m.documents(item.count, formatNumber(item.count))}</Button>
    </li>
  })}</ul>
}

function Shares({ definition, series, show }: { definition: ChartDefinition; series: ChartSeries[]; show: Show }) {
  const m = messages.analytics
  const largest = Math.max(...series.map(item => Math.abs(Number(item.total)))) || 1
  const total = series.reduce((sum, item) => sum + Number(item.total), 0)
  return <div className="space-y-3">
    <p className="text-sm text-muted-foreground">{fillIn(m.inAll, { value: formatValue(total, (series[0] as ChartSeries).unit) })}</p>
    <ul className="space-y-3">{series.map(item => {
      const label = seriesLabel(item, definition.sources)
      return <li key={item.key}>
        <button type="button" className="block w-full rounded-sm text-left focus-ring" onClick={() => show({ series: item.key }, label)}>
          <span className="mb-1 flex flex-wrap justify-between gap-x-3 text-sm">
            <span className="min-w-0 break-words">{label}</span>
            <span className="tabular">{formatValue(item.total, item.unit)}
              {item.share !== null && <span className="text-muted-foreground"> · {formatPercent(item.share, false)}</span>}</span>
          </span>
          <span aria-hidden="true" className="block h-3"><span className="block h-full rounded-r" style={{
            width: `${Math.abs(Number(item.total)) / largest * 100}%`,
            background: item.others ? 'hsl(var(--muted-foreground))' : 'var(--series-1)' }} /></span>
        </button></li>
    })}</ul>
  </div>
}

function Table({ definition, result, series, show }: {
  definition: ChartDefinition; result: ChartResult; series: ChartSeries[]; show: Show
}) {
  const m = messages.analytics
  const years = definition.compare_years
  const gaps = result.gaps.find(item => unitKey(item.unit) === unitKey((series[0] as ChartSeries).unit))
  const names = series.map(item => seriesLabel(item, definition.sources))
  return <div className="overflow-x-auto"><table className="w-full text-sm">
    <thead><tr className="border-b text-left">
      <th scope="col" className="py-2 pr-4 font-semibold">{m.period}</th>
      {names.map((name, index) => <th key={series[index]?.key} scope="col" className="px-2 py-2 text-right font-semibold">{name}</th>)}
      {gaps && <th scope="col" className="py-2 pl-2 text-right font-semibold">{m.gap}</th>}
    </tr></thead>
    <tbody>{result.slots.map((slot, row) => <tr key={slot.key} className="border-b last:border-0">
      <th scope="row" className="whitespace-nowrap py-2 pr-4 text-left font-normal">{slotLabel(slot, years)}
        {slot.current && <span className="text-muted-foreground"> ({m.underWay})</span>}</th>
      {series.map((item, index) => {
        const point = item.points[row]
        const precise = definition.sources[item.source]?.divided_by != null
        return <td key={item.key} className="tabular px-2 py-2 text-right">
          {!point || point.value === null ? <span className="text-muted-foreground">{m.noDocument}</span> : <>
            {point.count === 0 ? formatValue(point.value, item.unit, precise)
              : <button type="button" className="rounded-sm underline focus-ring"
                aria-label={fillIn(m.cell, { series: names[index] ?? '', period: periodLabel(point.period),
                  value: formatValue(point.value, item.unit, precise) })}
                onClick={() => show({ series: item.key, period: point.period }, `${names[index]} · ${periodLabel(point.period)}`)}>
                {formatValue(point.value, item.unit, precise)}</button>}
            {point.change && <span className="block text-xs text-muted-foreground">{formatChange(point.change, item.unit, precise)}</span>}
          </>}</td>
      })}
      {gaps && <td className="tabular py-2 pl-2 text-right">{gaps.values[row]?.value != null
        ? formatValue(gaps.values[row].value as string, gaps.unit)
        : gaps.values[row]?.only != null ? <span className="text-muted-foreground">
          {fillIn(m.onlyOne, { name: names[series.findIndex(item => item.source === gaps.values[row]?.only)] ?? '' })}</span> : null}</td>}
    </tr>)}</tbody>
  </table></div>
}

/** What the chart shows, one line per period and series. */
export function figureRows(definition: ChartDefinition, result: ChartResult): (string | number | null)[][] {
  const m = messages.analytics
  const unit = (item: ChartSeries) => item.unit.currency ?? ''
  const label = (item: ChartSeries) => seriesLabel(item, definition.sources)
  if (result.slots.length === 0) return [[m.series, m.value, m.currency, m.documentCount], ...result.series.map(item =>
    [label(item), Number(item.total), unit(item), item.count])]
  return [[m.period, m.series, m.value, m.currency, m.documentCount], ...result.series.flatMap(item => item.points.map(point =>
    [periodLabel(point.period), label(item), point.value === null ? null : Number(point.value), unit(item), point.count]))]
}

export function Figure({ definition, name, compact = false }: {
  definition: ChartDefinition
  /** Used to name the file, and to describe the drawing. */
  name: string
  /** On a board: the table stays one click away and nothing is exported. */
  compact?: boolean
}) {
  const m = messages.analytics
  const cache = useQueryClient()
  // The level to compare with is only drawn: changing it needs no new calculation.
  const asked = React.useMemo(() => ({ ...definition, target: null }), [definition])
  const key = ['chart', asked]
  const found = useQuery({ queryKey: key, queryFn: () => analyticsApi.compute(asked), placeholderData: keepPreviousData,
    retry: false, staleTime: 60_000 })
  const [open, setOpen] = React.useState<Open | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<unknown>(null)
  const show: Show = (selection, title) => setOpen({ selection, title })

  async function run(action: () => Promise<void>) {
    setBusy(true); setError(null)
    try { await action() } catch (cause) { setError(cause) } finally { setBusy(false) }
  }

  if (found.isError) return <p role="alert" className="text-sm text-destructive">{errorMessage(found.error)}</p>
  // The shape of an earlier answer may not fit the new question.
  if (!found.data || (found.isPlaceholderData && found.data.slots.length > 0 !== ['line', 'bars'].includes(definition.display))) {
    return <p role="status" className="text-sm text-muted-foreground">{m.computing}</p>
  }
  const result = found.data
  const groups = panels(result.series)
  const excluded = REASONS.filter(reason => result.excluded[reason] > 0)
  const drawn = definition.display === 'line' || definition.display === 'bars'
  const years = definition.compare_years

  function pick(series: ChartSeries[], index: number) {
    const slot = result.slots[index]
    const filled = series.filter(item => (item.points[index]?.count ?? 0) > 0)
    const first = filled[0]
    const point = first?.points[index]
    if (!slot || !first || !point) return
    // Several series at once: every document of that period, or the latest year's.
    if (years) {
      const latest = filled[filled.length - 1] as ChartSeries
      const period = latest.points[index]?.period as string
      show({ series: latest.key, period }, periodLabel(period))
    } else if (filled.length > 1) show({ period: point.period }, periodLabel(point.period))
    else show({ series: first.key, period: point.period }, `${seriesLabel(first, definition.sources)} · ${periodLabel(point.period)}`)
  }

  return <div className={cn('min-w-0 space-y-4', found.isPlaceholderData && 'opacity-60')}>
    {result.series.length === 0 ? <p className="text-sm">{result.matched === 0 ? m.noDocuments : m.empty}</p>
      : definition.display === 'number' ? <Numbers definition={definition} result={result} show={show} />
      : groups.map(group => <div key={group.key} className="min-w-0 space-y-3">
        {!drawn ? <Shares definition={definition} series={group.series} show={show} /> : <>
          {group.series.length === 1 && groups.length > 1 && <h3 className="break-words text-sm font-semibold">
            {seriesLabel(group.series[0] as ChartSeries, definition.sources)}</h3>}
          {group.series.length === 1 && !years && <Headline series={group.series[0] as ChartSeries}
            precise={definition.sources[(group.series[0] as ChartSeries).source]?.divided_by != null} />}
          {group.series.length > 1 && <ul aria-label={m.legend} className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {group.series.map((item, index) => <li key={item.key} className="flex min-w-0 items-center gap-2">
              <span aria-hidden="true" className={cn('w-3 shrink-0', definition.display === 'line' ? 'h-0.5' : 'h-3 rounded-sm')}
                style={{ background: colour(group.series, index, years) }} />
              <span className="min-w-0 break-words">{seriesLabel(item, definition.sources)}</span></li>)}</ul>}
          <Plot slots={result.slots} series={group.series} sources={definition.sources} unit={group.unit} years={years}
            lines={definition.display === 'line'} target={definition.target} label={fillIn(m.drawing, { name: groups.length > 1
              ? `${name}, ${group.series.map(item => seriesLabel(item, definition.sources)).join(', ')}` : name })}
            onPick={index => pick(group.series, index)} />
          <details className="rounded-lg border">
            <summary className="cursor-pointer px-4 py-2.5 text-sm text-muted-foreground focus-ring">{m.table}</summary>
            <div className="border-t p-4"><Table definition={definition} result={result} series={group.series} show={show} /></div>
          </details></>}
      </div>)}
    {open && <FigureDocuments definition={asked} selection={open.selection} title={open.title} onClose={() => setOpen(null)} />}
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span>{rangeLabel(result)}</span>
      {excluded.map(reason => <button key={reason} type="button" className="rounded-sm underline focus-ring"
        onClick={() => show({ excluded: reason }, m.excluded[reason])}>
        {fillIn(m.excludedCount, { reason: m.excluded[reason], count: formatNumber(result.excluded[reason]) })}</button>)}
    </div>
    {!compact && result.series.length > 0 && <div className="flex flex-wrap gap-2">
      <Button variant="outline" size="sm" onClick={() => download(spreadsheet(figureRows(definition, result)), fileName(name))}>
        <Download className="h-3.5 w-3.5" aria-hidden="true" />{m.exportFigures}</Button>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void run(async () => {
        const documents = await analyticsApi.documents(asked, {})
        const labels = new Map(result.series.map(item => [item.key, seriesLabel(item, definition.sources)]))
        download(spreadsheet([[m.period, m.series, m.document, m.date, m.correspondent, m.value, m.currency],
          ...documents.map(item => [item.period ? periodLabel(item.period) : '', labels.get(item.series ?? '') ?? '',
            item.title, dated(item.dated), item.correspondent, item.value === null ? null : Number(item.value),
            item.unit?.currency ?? ''])]), fileName(`${name} ${m.document}`))
      })}><Download className="h-3.5 w-3.5" aria-hidden="true" />{m.exportDocuments}</Button>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => void run(async () => {
        cache.setQueryData(key, await analyticsApi.compute(asked, true))
        await cache.invalidateQueries({ queryKey: ['chart-documents'] })
      })}><RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />{m.refresh}</Button>
    </div>}
    {error !== null && <p role="alert" className="text-sm text-destructive">{errorMessage(error)}</p>}
  </div>
}
