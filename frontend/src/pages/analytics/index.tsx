/** Analyses: the charts and boards a person keeps. Nothing is calculated until one is opened. */

import { ChartColumn, ChartLine, ChartPie, Hash, LayoutDashboard } from 'lucide-react'
import { Link, useNavigate } from 'react-router'

import { analyticsApi } from '@/api/client'
import type { ChartDefinition, ChartDisplay } from '@/api/types'
import { useFieldOptions } from '@/components/scans/fields'
import { Button, buttonVariants } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { isAdditive, autoName, copyName, fromDefinition, isDrawn, MODELS } from './model'
import { useSaved } from './use-saved'

const ICONS: Record<ChartDisplay, typeof ChartLine> = { line: ChartLine, bars: ChartColumn, number: Hash, share: ChartPie }
const TILE = 'flex h-full flex-col gap-2 rounded-lg border bg-card p-4 shadow-sm hover:border-primary focus-ring'

function describe(definition: ChartDefinition, options: ReturnType<typeof useFieldOptions>): string {
  const m = messages.analytics
  return [autoName(fromDefinition(definition), options),
    isAdditive(definition.calculation) ? '' : m.calculations[definition.calculation],
    isDrawn(definition.display) ? '' : m.displays[definition.display]].filter(Boolean).join(' · ')
}

function Models() {
  const m = messages.analytics
  return <ul className="grid gap-3 sm:grid-cols-3">{MODELS.map(model => <li key={model}>
    <Link to={`/analytics/charts/new?model=${model}`} className={TILE}>
      <strong className="break-words">{m.models[model]}</strong>
      <span className="text-sm text-muted-foreground">{m.modelHelp[model]}</span></Link></li>)}</ul>
}

export function AnalyticsPage() {
  const m = messages.analytics
  const navigate = useNavigate()
  const options = useFieldOptions()
  const { charts, boards, listing, busy, error, run } = useSaved()

  async function newBoard() {
    const used = boards.map(item => item.name)
    const name = used.includes(m.newBoardName) ? copyName(m.newBoardName, used) : m.newBoardName
    const saved = await run(() => analyticsApi.create({ kind: 'board', name, definition: { version: 1, charts: [] } }))
    if (saved) await navigate(`/analytics/boards/${saved.id}`, { state: { edit: true } })
  }

  return <div className="mx-auto max-w-6xl space-y-8">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">{m.title}</h1>
        <p className="text-sm text-muted-foreground">{m.subtitle}</p>
      </div>
      {charts.length > 0 && <Link className={buttonVariants()} to="/analytics/charts/new">{m.newChart}</Link>}
    </div>
    {listing.isPending && <p role="status">{messages.scans.loading}</p>}
    {listing.isError && <p role="alert">{errorMessage(listing.error)}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {listing.data && charts.length > 0 && <>
      <section aria-label={m.charts} className="space-y-3">
        <h2 className="text-lg font-semibold">{m.charts}</h2>
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{charts.map(item => {
          const Icon = ICONS[item.definition.display]
          return <li key={item.id}><Link to={`/analytics/charts/${item.id}`} aria-label={item.name} className={TILE}>
            <span className="flex items-start gap-2"><Icon className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
              <strong className="min-w-0 break-words">{item.name}</strong></span>
            {options.fields.length > 0 && <span className="break-words text-sm text-muted-foreground">{describe(item.definition, options)}</span>}
          </Link></li>
        })}</ul>
      </section>
      <section aria-label={m.boards} className="space-y-3">
        <h2 className="text-lg font-semibold">{m.boards}</h2>
        <p className="text-sm text-muted-foreground">{m.boardsHelp}</p>
        {boards.length > 0 && <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{boards.map(item => <li key={item.id}>
          <Link to={`/analytics/boards/${item.id}`} aria-label={item.name} className={TILE}>
            <span className="flex items-start gap-2"><LayoutDashboard className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
              <strong className="min-w-0 break-words">{item.name}</strong></span>
            <span className="text-sm text-muted-foreground">
              {m.chartCount(item.definition.charts.length, formatNumber(item.definition.charts.length))}</span>
          </Link></li>)}</ul>}
        <Button variant="outline" disabled={busy} onClick={() => void newBoard()}>{m.newBoard}</Button>
      </section>
    </>}
    {listing.data && <section aria-label={m.startFrom} className="space-y-3">
      <h2 className="text-lg font-semibold">{charts.length === 0 ? m.first : m.startFrom}</h2>
      <Models />
      {charts.length === 0 && <p><Link className="text-sm text-primary underline focus-ring" to="/analytics/charts/new">{m.fromScratch}</Link></p>}
    </section>}
    <p className="text-xs text-muted-foreground">{m.onlyQuestions}</p>
  </div>
}
