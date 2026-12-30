/** A started change, until it is over: how far it is, how it went, and the way back. */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'
import { Link } from 'react-router'

import { jobsApi } from '@/api/client'
import type { CreatedPreview, JobView } from '@/api/types'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { isFinished } from '@/pages/jobs/status'

export function useJob(id: number | null) {
  return useQuery({ queryKey: ['job', id], queryFn: () => jobsApi.detail(id as number), enabled: id !== null,
    refetchInterval: query => isFinished(query.state.data?.status ?? 'pending') ? false : 1500 })
}

export function JobProgress({ job }: { job: JobView | undefined }) {
  const m = messages.change
  const stopped = job && ['paused', 'interrupted'].includes(job.status)
  return <div className="space-y-2">
    <p role="status" className="text-sm">{stopped ? m.stopped
      : fillIn(m.progress, { done: formatNumber(job?.processed ?? 0), total: formatNumber(job?.total ?? 0) })}</p>
    <progress className="h-2 w-full" max={Math.max(1, job?.total ?? 1)} value={job?.processed ?? 0} aria-label={m.progressLabel} />
    {stopped && <Link className="text-sm text-primary underline" to={`/jobs/${job.id}`}>{m.details}</Link>}
  </div>
}

/** What changed, and what could not be. */
export function JobOutcome({ job }: { job: JobView }) {
  const m = messages.change
  const written = job.counts.succeeded ?? 0
  const refused = ['conflict', 'permission', 'missing', 'failed', 'ambiguous'].reduce((sum, key) =>
    sum + (job.counts[key as keyof JobView['counts']] ?? 0), 0)
  return <p role="status" className="text-sm">
    <strong>{job.type === 'rollback' ? m.restored(written, formatNumber(written)) : m.done(written, formatNumber(written))}</strong>
    {refused > 0 && <> {m.refused(refused, formatNumber(refused))}{' '}
      <Link className="text-primary underline" to={`/jobs/${job.id}`}>{m.why}</Link></>}
  </p>
}

/** Put every document back as it was, after showing how many can be. */
export function UndoJob({ job, onDone }: { job: JobView; onDone?: () => void }) {
  const m = messages.change
  const cache = useQueryClient()
  const [preview, setPreview] = React.useState<CreatedPreview | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const [undo, setUndo] = React.useState<number | null>(null)
  const started = useJob(undo)
  const finished = started.data !== undefined && isFinished(started.data.status)
  const done = React.useRef(onDone)
  React.useEffect(() => { done.current = onDone })
  React.useEffect(() => {
    if (finished) { void cache.invalidateQueries({ queryKey: ['jobs'] }); done.current?.() }
  }, [finished, cache])

  async function run(action: () => Promise<void>) {
    setBusy(true); setError('')
    try { await action() } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }

  if (undo !== null) return finished && started.data ? <JobOutcome job={started.data} /> : <JobProgress job={started.data} />
  return <div className="space-y-2">
    {preview === null ? <Button variant="outline" disabled={busy}
      onClick={() => void run(async () => setPreview(await jobsApi.rollbackPreview(job.id)))}>
      {busy ? m.checking : m.undo}</Button>
      : preview.changed === 0 ? <p role="status" className="text-sm">{m.nothingToUndo}</p>
      : <div className="space-y-2 rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm">
        <p className="font-semibold">{m.undoAsk(preview.changed, formatNumber(preview.changed))}</p>
        {preview.errors > 0 && <p>{m.undoLeft(preview.errors, formatNumber(preview.errors))}{' '}
          <Link className="text-primary underline" to={`/jobs/${job.id}`}>{m.details}</Link></p>}
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => void run(async () => {
            setUndo((await jobsApi.rollback(job.id, preview, preview.requires_external_race_ack ?? false)).id)
          })}>{m.undoYes}</Button>
          <Button variant="ghost" onClick={() => setPreview(null)}>{m.no}</Button>
        </div>
      </div>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>
}
