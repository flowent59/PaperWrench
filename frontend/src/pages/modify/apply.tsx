/**
 * Check every document, then write.
 *
 * The first button only reads: the server works out each change and keeps it.
 * Nothing is written before the answer to "Modify N documents?".
 */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'

import { ApiError, jobsApi, previewsApi, rulesApi } from '@/api/client'
import type { CreatedPreview, CustomFieldDefinition, Transformation } from '@/api/types'
import { JobOutcome, JobProgress, UndoJob, useJob } from '@/components/change/follow'
import { ChangeList } from '@/components/change/rows'
import { Pager } from '@/components/scans/pager'
import type { FieldOptions } from '@/components/scans/fields'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { isFinished } from '@/pages/jobs/status'

export function ApplyChanges({ transformation, ruleId, options, fields, sample, again, onApplied }: {
  /** `null` when a saved rule says what to do. */
  transformation: Transformation | null
  ruleId?: number
  options: FieldOptions
  fields: CustomFieldDefinition[]
  /** Shown until every document has been checked. */
  sample: React.ReactNode
  /** What to offer once it is done. */
  again?: React.ReactNode
  onApplied: () => void
}) {
  const m = messages.modify
  const cache = useQueryClient()
  const [preview, setPreview] = React.useState<CreatedPreview | null>(null)
  const [spec, setSpec] = React.useState(transformation)
  const [page, setPage] = React.useState(1)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const [uncertain, setUncertain] = React.useState(false)
  const [jobId, setJobId] = React.useState<number | null>(null)
  const retained = React.useRef<string | null>(null)
  const alive = React.useRef(true)
  const job = useJob(jobId)
  const finished = job.data !== undefined && isFinished(job.data.status)
  const rows = useQuery({ queryKey: ['preview', preview?.id, page, 'change'],
    queryFn: () => previewsApi.page(preview!.id, page, 'change'),
    enabled: preview !== null && preview.changed > 0 && jobId === null, retry: false, gcTime: 0 })
  const left = useQuery({ queryKey: ['preview', preview?.id, 1, 'error'],
    queryFn: () => previewsApi.page(preview!.id, 1, 'error'),
    enabled: preview !== null && preview.errors > 0 && jobId === null, retry: false, gcTime: 0 })

  const release = () => {
    if (retained.current) void previewsApi.discard(retained.current).catch(() => {})
    retained.current = null
  }
  React.useEffect(() => {
    alive.current = true
    return () => { alive.current = false; release() }
  }, [])
  React.useEffect(() => {
    if (!preview || jobId !== null) return
    const timer = window.setTimeout(() => { setPreview(null); setError(m.expired) },
      Math.max(0, Date.parse(preview.expires_at) - Date.now()))
    return () => window.clearTimeout(timer)
  }, [preview, jobId, m.expired])
  React.useEffect(() => {
    if (finished) void cache.invalidateQueries({ queryKey: ['documents'] })
  }, [finished, cache])

  async function check() {
    setBusy(true); setError('')
    try {
      let result: CreatedPreview
      if (ruleId !== undefined) {
        const reviewed = await rulesApi.preview(ruleId)
        result = reviewed
        if (alive.current) setSpec(reviewed.transformation)
      } else if (transformation) result = await previewsApi.create(transformation)
      else return
      retained.current = result.id
      if (!alive.current) { release(); return }
      setPage(1); setPreview(result)
    } catch (cause) { if (alive.current) setError(errorMessage(cause, messages.preview.failure)) }
    finally { if (alive.current) setBusy(false) }
  }

  async function apply() {
    if (!preview || !spec) return
    setBusy(true); setError('')
    try {
      const race = preview.requires_external_race_ack ?? spec.operations.some(item => item.field.source === 'custom_field')
      const created = ruleId === undefined ? await jobsApi.create(preview, spec, race, preview.errors > 0)
        : await rulesApi.apply(ruleId, preview, spec, race, preview.errors > 0)
      retained.current = null
      if (!alive.current) return
      setJobId(created.id); onApplied()
    } catch (cause) {
      if (!alive.current) return
      setError(errorMessage(cause, messages.preview.failure))
      if (!(cause instanceof ApiError) || cause.status >= 500) setUncertain(true)
      else if (cause.code === 'PREVIEW_STALE') { release(); setPreview(null) }
    } finally { if (alive.current) setBusy(false) }
  }

  if (jobId !== null) return <div className="space-y-4">
    {!finished ? <JobProgress job={job.data} /> : job.data && <>
      <JobOutcome job={job.data} />
      <div className="flex flex-wrap items-start gap-2">
        {(job.data.counts.succeeded ?? 0) > 0 && <UndoJob jobId={job.data.id} />}
        {again}
      </div>
    </>}
    {job.isError && <p role="alert">{errorMessage(job.error)}</p>}
  </div>

  return <div className="space-y-3">
    {preview === null ? sample : <>
      {rows.data && rows.data.items.length > 0 && <ChangeList rows={rows.data.items} options={options} fields={fields} />}
      {rows.isError && <p role="alert">{errorMessage(rows.error)}</p>}
      {rows.data && rows.data.page_count > 1 && <Pager page={page} pages={rows.data.page_count} onChange={setPage} />}
      {left.data && <details open={preview.changed === 0} className="rounded-lg border px-4 py-2 text-sm">
        <summary className="cursor-pointer">{m.left(preview.errors, formatNumber(preview.errors))}</summary>
        <div className="mt-2"><ChangeList rows={left.data.items} options={options} fields={fields} /></div>
        {left.data.total > left.data.items.length && <p className="mt-2">
          {messages.picker.more(left.data.total - left.data.items.length, formatNumber(left.data.total - left.data.items.length))}</p>}
      </details>}
    </>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {uncertain ? <p role="alert" className="text-sm">{messages.jobs.uncertainApply}</p>
      : preview === null ? <Button size="lg" className="w-full" disabled={busy} onClick={() => void check()}>
        {busy ? m.checking : m.check}</Button>
      : preview.changed === 0 ? <p role="status" className="font-medium">
        {preview.errors > 0 ? m.impossible : m.nothing}</p>
      : <div role="group" aria-label={m.confirmLabel} className="space-y-3 rounded-lg border border-primary bg-background p-4">
        <p className="font-semibold">{m.ask(preview.changed, formatNumber(preview.changed))}</p>
        <p className="text-sm text-muted-foreground">{m.canUndo}{preview.requires_external_race_ack && ` ${messages.change.race}`}</p>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || rows.isPending || rows.isError} onClick={() => void apply()}>{m.yes}</Button>
          <Button variant="ghost" disabled={busy} onClick={() => { release(); setPreview(null) }}>{messages.change.no}</Button>
        </div>
      </div>}
  </div>
}
