/** Several saved charts side by side. */

import { ArrowDown, ArrowUp, X } from 'lucide-react'
import * as React from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'

import { analyticsApi } from '@/api/client'
import type { SavedBoard, SavedChart } from '@/api/types'
import { Figure } from '@/components/charts/figure'
import { inputClass } from '@/components/scans/styles'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { labelled } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { copyName } from './model'
import { useSaved } from './use-saved'

function BoardEditor({ board, charts, busy, onSave, onCancel }: {
  board: SavedBoard; charts: SavedChart[]; busy: boolean
  onSave: (name: string, charts: number[]) => void; onCancel: () => void
}) {
  const m = messages.analytics
  const [name, setName] = React.useState(board.name)
  const [chosen, setChosen] = React.useState(board.definition.charts)
  const left = charts.filter(item => !chosen.includes(item.id))
  function move(index: number, by: number) {
    const next = [...chosen]
    const [item] = next.splice(index, 1)
    next.splice(index + by, 0, item as number)
    setChosen(next)
  }
  return <section aria-label={m.arrange} className="space-y-4 rounded-lg border bg-card p-4 shadow-sm sm:p-5">
    <label className="block space-y-1 text-sm">{m.name}
      <input className={`${inputClass} block w-full`} value={name} maxLength={255} onChange={event => setName(event.target.value)} /></label>
    {chosen.length > 0 && <ol className="divide-y rounded-lg border text-sm">{chosen.map((id, index) => {
      const label = charts.find(item => item.id === id)?.name ?? ''
      return <li key={id} className="flex items-center gap-2 px-3 py-1.5">
        <span className="min-w-0 flex-1 break-words">{label}</span>
        <Button variant="ghost" size="icon" disabled={index === 0} aria-label={labelled(m.moveUp, label)} onClick={() => move(index, -1)}>
          <ArrowUp className="h-4 w-4" aria-hidden="true" /></Button>
        <Button variant="ghost" size="icon" disabled={index === chosen.length - 1} aria-label={labelled(m.moveDown, label)} onClick={() => move(index, 1)}>
          <ArrowDown className="h-4 w-4" aria-hidden="true" /></Button>
        <Button variant="ghost" size="icon" aria-label={labelled(m.takeOff, label)} onClick={() => setChosen(chosen.filter(item => item !== id))}>
          <X className="h-4 w-4" aria-hidden="true" /></Button></li>
    })}</ol>}
    {left.length > 0 && <div className="space-y-2"><h2 className="text-sm font-semibold">{m.addCharts}</h2>
      <div className="flex flex-wrap gap-2">{left.map(item => <Button key={item.id} variant="outline" className="h-auto min-h-9 whitespace-normal"
        disabled={chosen.length >= 24} onClick={() => setChosen([...chosen, item.id])}>{item.name}</Button>)}</div></div>}
    <div className="flex flex-wrap gap-2">
      <Button disabled={busy || name.trim() === ''} onClick={() => onSave(name.trim(), chosen)}>{m.keep}</Button>
      <Button variant="outline" disabled={busy} onClick={onCancel}>{messages.system.cancelEdit}</Button>
    </div>
  </section>
}

export function BoardPage() {
  const m = messages.analytics
  const { boardId } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const { charts, boards, listing, busy, error, setError, run } = useSaved()
  const [editing, setEditing] = React.useState((location.state as { edit?: boolean } | null)?.edit === true)
  const board = boards.find(item => String(item.id) === boardId)

  if (listing.isError) return <p role="alert">{errorMessage(listing.error)}</p>
  if (listing.isPending) return <p role="status">{messages.scans.loading}</p>
  if (!board) return <p role="alert">{m.goneBoard}</p>
  const shown = board.definition.charts.flatMap(id => charts.find(item => item.id === id) ?? [])

  return <div className="mx-auto max-w-6xl space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <h1 className="min-w-0 break-words text-2xl font-semibold">{board.name}</h1>
      {!editing && <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={() => setEditing(true)}>{m.arrange}</Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void (async () => {
          const copy = await run(() => analyticsApi.create({ kind: 'board', definition: board.definition,
            name: copyName(board.name, boards.map(item => item.name)) }))
          if (copy) await navigate(`/analytics/boards/${copy.id}`)
        })()}>{m.duplicate}</Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => {
          if (window.confirm(m.confirmDeleteBoard)) void run(() => analyticsApi.remove(board.id).then(() => true)).then(done => done && navigate('/analytics'))
        }}>{m.delete}</Button>
      </div>}
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {editing && <BoardEditor key={board.id} board={board} charts={charts} busy={busy}
      onCancel={() => { setError(null); setEditing(false) }}
      onSave={(name, ids) => void (async () => {
        if (await run(() => analyticsApi.update(board.id, { kind: 'board', name, definition: { version: 1, charts: ids } }))) setEditing(false)
      })()} />}
    {shown.length === 0 && !editing && <p>{m.emptyBoard}</p>}
    <div className="grid gap-5 lg:grid-cols-2">{shown.map(item => <section key={item.id} aria-label={item.name}
      className="min-w-0 space-y-3 rounded-lg border bg-card p-4 shadow-sm">
      <h2 className="break-words font-semibold"><Link className="hover:underline focus-ring" to={`/analytics/charts/${item.id}`}>{item.name}</Link></h2>
      <Figure definition={item.definition} name={item.name} compact />
    </section>)}</div>
  </div>
}
