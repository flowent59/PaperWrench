/** One saved chart, or a new one. */

import * as React from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router'

import { analyticsApi } from '@/api/client'
import { Figure } from '@/components/charts/figure'
import { useFieldOptions } from '@/components/scans/fields'
import { inputClass } from '@/components/scans/styles'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { messages } from '@/i18n/messages'

import { ChartEditor } from './editor'
import { blankDraft, copyName, fromDefinition } from './model'
import { useSaved } from './use-saved'

export function ChartPage() {
  const m = messages.analytics
  const { chartId } = useParams()
  const navigate = useNavigate()
  const [search] = useSearchParams()
  const options = useFieldOptions()
  const { charts, boards, listing, busy, error, setError, run } = useSaved()
  const [editing, setEditing] = React.useState(false)
  const [added, setAdded] = React.useState<string | null>(null)
  const chart = charts.find(item => String(item.id) === chartId)

  if (chartId === undefined) return <div className="mx-auto max-w-4xl space-y-5">
    <h1 className="text-2xl font-semibold">{m.createTitle}</h1>
    {options.error !== null && <p role="alert">{errorMessage(options.error)}</p>}
    <ChartEditor initial={blankDraft(search.get('model'))} initialName="" options={options} busy={busy} error={error}
      onCancel={() => void navigate('/analytics')}
      onSave={(name, definition) => void (async () => {
        const saved = await run(() => analyticsApi.create({ kind: 'chart', name, definition }))
        if (saved) await navigate(`/analytics/charts/${saved.id}`, { replace: true })
      })()} />
  </div>
  if (listing.isError) return <p role="alert">{errorMessage(listing.error)}</p>
  if (listing.isPending) return <p role="status">{messages.scans.loading}</p>
  if (!chart) return <p role="alert">{m.goneChart}</p>

  if (editing) return <div className="mx-auto max-w-4xl space-y-5">
    <h1 className="text-2xl font-semibold">{m.editTitle}</h1>
    <ChartEditor initial={fromDefinition(chart.definition)} initialName={chart.name} options={options} busy={busy} error={error}
      onCancel={() => { setError(null); setEditing(false) }}
      onSave={(name, definition) => void (async () => {
        if (await run(() => analyticsApi.update(chart.id, { kind: 'chart', name, definition }))) setEditing(false)
      })()} />
  </div>

  const free = boards.filter(board => !board.definition.charts.includes(chart.id))
  return <div className="mx-auto max-w-5xl space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <h1 className="min-w-0 break-words text-2xl font-semibold">{chart.name}</h1>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={() => setEditing(true)}>{m.change}</Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void (async () => {
          const copy = await run(() => analyticsApi.create({ kind: 'chart', definition: chart.definition,
            name: copyName(chart.name, charts.map(item => item.name)) }))
          if (copy) await navigate(`/analytics/charts/${copy.id}`)
        })()}>{m.duplicate}</Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => {
          if (window.confirm(m.confirmDelete)) void run(() => analyticsApi.remove(chart.id).then(() => true)).then(done => done && navigate('/analytics'))
        }}>{m.delete}</Button>
      </div>
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="rounded-lg border bg-card p-4 shadow-sm sm:p-5">
      <Figure key={chart.id} definition={chart.definition} name={chart.name} /></div>
    {free.length > 0 && <label className="flex flex-wrap items-center gap-2 text-sm">{m.addToBoard}
      <select className={inputClass} value="" disabled={busy} onChange={event => {
        const board = free.find(item => String(item.id) === event.target.value)
        if (board) void run(() => analyticsApi.update(board.id, { kind: 'board', name: board.name,
          definition: { version: 1, charts: [...board.definition.charts, chart.id] } })).then(saved => setAdded(saved ? board.name : null))
      }}>
        <option value="">{m.chooseBoard}</option>
        {free.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>}
    {added && <p role="status" className="text-sm">{m.added}</p>}
  </div>
}
