/** A started change, until it is over: how far it is, how it went, and the way back. */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'
import { Link } from 'react-router'

import { ApiError, jobsApi, previewsApi } from '@/api/client'
import { useCustomFields } from '@/api/queries'
import type { CreatedPreview, JobView } from '@/api/types'
import { useFieldOptions } from '@/components/scans/fields'
import { Pager } from '@/components/scans/pager'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { isFinished } from '@/pages/jobs/status'

import { ChangeList } from './rows'

export function useJob(id: number | null) {
  return useQuery({ queryKey: ['job', id], queryFn: () => jobsApi.detail(id as number), enabled: id !== null,
    refetchInterval: query => isFinished(query.state.data?.status ?? 'pending') ? false : 1500 })
}

export function JobProgress({ job, linked = true }: { job: JobView | undefined; linked?: boolean }) {
  const m = messages.change
  const stopped = job && ['paused', 'interrupted'].includes(job.status)
  return <div className="space-y-2">
    <p role="status" className="text-sm">{stopped ? m.stopped
      : fillIn(m.progress, { done: formatNumber(job?.processed ?? 0), total: formatNumber(job?.total ?? 0) })}</p>
    <progress className="h-2 w-full" max={Math.max(1, job?.total ?? 1)} value={job?.processed ?? 0} aria-label={m.progressLabel} />
    {stopped && linked && <Link className="text-sm text-primary underline" to={`/jobs/${job.id}`}>{m.details}</Link>}
  </div>
}

/** What changed, and what could not be. */
export function JobOutcome({ job, linked = true }: {
  job: JobView
  /** The page of this change already says why. */
  linked?: boolean
}) {
  const m = messages.change
  const written = job.counts.succeeded ?? 0
  const said = { transform: m.done, edit: m.done, rollback: m.restored, trash: m.trashed, restore: m.putBack }[job.type]
  const refused = ['conflict', 'permission', 'missing', 'failed', 'ambiguous'].reduce((sum, key) =>
    sum + (job.counts[key as keyof JobView['counts']] ?? 0), 0)
  return <p role="status" className="text-sm">
    <strong>{written === 0 ? messages.jobs.nothingDone : said(written, formatNumber(written))}</strong>
    {refused > 0 && <> {m.refused(refused, formatNumber(refused))}{' '}
      {linked && <Link className="text-primary underline" to={`/jobs/${job.id}`}>{m.why}</Link>}</>}
  </p>
}

/** Prepare on the server, show what would change, then do it on a plain "yes". */
function ReviewedJob({ action, prepare, confirm, nothing, ask, left, yes, onDone }: {
  action: string
  prepare: () => Promise<CreatedPreview>
  confirm: (preview: CreatedPreview, race: boolean) => Promise<JobView>
  nothing: string
  ask: (count: number, shown: string) => string
  left: (count: number, shown: string) => string
  yes: string
  /** The new Job reached its final state. */
  onDone?: (() => void) | undefined
}) {
  const m = messages.change
  const cache = useQueryClient()
  const options = useFieldOptions()
  const fields = useCustomFields().data ?? []
  const [preview, setPreview] = React.useState<CreatedPreview | null>(null)
  const [page, setPage] = React.useState(1)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const [uncertain, setUncertain] = React.useState(false)
  const [jobId, setJobId] = React.useState<number | null>(null)
  const job = useJob(jobId)
  const finished = job.data !== undefined && isFinished(job.data.status)
  const rows = useQuery({ queryKey: ['preview', preview?.id, page, ''],
    queryFn: () => previewsApi.page(preview!.id, page, ''),
    enabled: preview !== null && jobId === null, retry: false, gcTime: 0 })
  const retained = React.useRef<string | null>(null)
  const alive = React.useRef(true)
  const done = React.useRef(onDone)
  const release = () => {
    if (retained.current) void previewsApi.discard(retained.current).catch(() => {})
    retained.current = null
  }
  React.useEffect(() => { done.current = onDone })
  React.useEffect(() => {
    alive.current = true
    return () => { alive.current = false; release() }
  }, [])
  React.useEffect(() => {
    if (!finished) return
    for (const name of ['jobs', 'job', 'documents', 'job-rollbacks']) void cache.invalidateQueries({ queryKey: [name] })
    done.current?.()
  }, [finished, cache])

  async function start() {
    setBusy(true); setError('')
    try {
      const result = await prepare()
      retained.current = result.id
      if (!alive.current) { release(); return }
      setPage(1); setPreview(result)
    } catch (cause) { if (alive.current) setError(errorMessage(cause)) }
    finally { if (alive.current) setBusy(false) }
  }

  async function apply() {
    if (!preview) return
    setBusy(true); setError('')
    try {
      const created = await confirm(preview, preview.requires_external_race_ack ?? false)
      retained.current = null
      if (alive.current) setJobId(created.id)
    } catch (cause) {
      if (!alive.current) return
      setError(errorMessage(cause))
      if (!(cause instanceof ApiError) || cause.status >= 500) setUncertain(true)
      else if (cause.code === 'PREVIEW_STALE') { release(); setPreview(null) }
    } finally { if (alive.current) setBusy(false) }
  }

  if (jobId !== null) return finished && job.data ? <JobOutcome job={job.data} /> : <JobProgress job={job.data} />
  return <div className="min-w-0 space-y-2">
    {uncertain ? <p role="alert" className="text-sm">{messages.jobs.uncertainApply}</p>
      : preview === null ? <Button variant="outline" disabled={busy} onClick={() => void start()}>
        {busy ? m.checking : action}</Button>
      : <div role="group" aria-label={action} className="space-y-3 rounded-lg border border-primary bg-background p-4 text-sm">
        <p className="font-semibold">{preview.changed === 0 ? nothing : ask(preview.changed, formatNumber(preview.changed))}</p>
        {preview.errors > 0 && <p>{left(preview.errors, formatNumber(preview.errors))}</p>}
        {rows.isError && <p role="alert">{errorMessage(rows.error)}</p>}
        {rows.data && rows.data.items.length > 0 && <ChangeList rows={rows.data.items} options={options} fields={fields} />}
        <Pager page={page} pages={rows.data?.page_count ?? 1} onChange={setPage} />
        {preview.changed > 0 && preview.requires_external_race_ack && <p className="text-muted-foreground">{m.race}</p>}
        <div className="flex flex-wrap gap-2">
          {preview.changed > 0 && <Button disabled={busy || !rows.data} onClick={() => void apply()}>{yes}</Button>}
          <Button variant="ghost" disabled={busy} onClick={() => { release(); setPreview(null) }}>
            {preview.changed > 0 ? m.no : messages.picker.done}</Button>
        </div>
      </div>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>
}

/** Put documents back as they were: all of them, or only some. */
export function UndoJob({ jobId, documentIds, label, onDone }: {
  jobId: number; documentIds?: number[]; label?: string; onDone?: () => void
}) {
  const m = messages.change
  return <ReviewedJob action={label ?? m.undo} nothing={m.nothingToUndo} ask={m.undoAsk} left={m.undoLeft} yes={m.undoYes}
    prepare={() => jobsApi.rollbackPreview(jobId, documentIds)}
    confirm={(preview, race) => jobsApi.rollback(jobId, preview, race)} onDone={onDone} />
}

/** Try again the documents that failed. */
export function RetryJob({ jobId, onDone }: { jobId: number; onDone?: () => void }) {
  const m = messages.change
  return <ReviewedJob action={m.retry} nothing={m.nothingToRetry} ask={m.retryAsk} left={m.retryLeft} yes={m.retryYes}
    prepare={() => jobsApi.retryPreview(jobId)}
    confirm={(preview, race) => jobsApi.retry(jobId, preview, race)} onDone={onDone} />
}
