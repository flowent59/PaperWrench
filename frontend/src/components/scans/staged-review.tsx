/** Changes worked out elsewhere (a spreadsheet, AI suggestions): look, say yes, follow. */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'

import { ApiError, previewsApi, type suggestionsApi } from '@/api/client'
import { useCustomFields } from '@/api/queries'
import type { CreatedPreview } from '@/api/types'
import { JobOutcome, JobProgress, UndoJob, useJob } from '@/components/change/follow'
import { ChangeList } from '@/components/change/rows'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { errorMessage } from '@/i18n/errors'
import { formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { isFinished } from '@/pages/jobs/status'

import { useFieldOptions } from './fields'
import { Pager } from './pager'

export function StagedReview({ title, back, preview, onApply, onApplied, onDiscard }: {
  title: string
  back: string
  preview: CreatedPreview
  onApply: typeof suggestionsApi.apply
  /** The server used the preview: it no longer has to be discarded. */
  onApplied: () => void
  onDiscard: () => void
}) {
  const m = messages.modify
  const cache = useQueryClient()
  const options = useFieldOptions()
  const fields = useCustomFields().data ?? []
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [expired, setExpired] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [jobId, setJobId] = useState<number | null>(null)
  const job = useJob(jobId)
  const finished = job.data !== undefined && isFinished(job.data.status)
  const rows = useQuery({
    queryKey: ['preview', preview.id, page, 'change'],
    queryFn: () => previewsApi.page(preview.id, page, 'change'),
    enabled: !expired && jobId === null, retry: false, gcTime: 0,
  })
  useEffect(() => {
    const timer = window.setTimeout(() => setExpired(true),
      Math.max(0, Date.parse(preview.expires_at) - Date.now()))
    return () => window.clearTimeout(timer)
  }, [preview.expires_at])
  useEffect(() => {
    if (finished) void cache.invalidateQueries({ queryKey: ['documents'] })
  }, [finished, cache])

  async function apply() {
    setBusy(true); setError('')
    try {
      const created = await onApply(preview, preview.requires_external_race_ack === true, preview.errors > 0)
      onApplied()
      setJobId(created.id)
    } catch (cause) {
      setError(errorMessage(cause))
      if (cause instanceof ApiError && cause.code === 'PREVIEW_STALE') setExpired(true)
      if (!(cause instanceof ApiError) || cause.status >= 500) setUncertain(true)
    } finally { setBusy(false) }
  }

  return <Card><CardContent className="space-y-4 pt-6">
    <h2 className="text-lg font-semibold">{title}</h2>
    {jobId !== null ? !finished ? <JobProgress job={job.data} /> : job.data && <>
      <JobOutcome job={job.data} />
      {(job.data.counts.succeeded ?? 0) > 0 && <UndoJob jobId={job.data.id} />}
    </> : <>
      {expired && <p role="alert">{m.expired}</p>}
      {rows.error && !expired && <p role="alert">{errorMessage(rows.error)}</p>}
      {rows.isPending && !expired && <p role="status">{messages.scans.loading}</p>}
      {rows.data && rows.data.items.length > 0 && <ChangeList rows={rows.data.items} options={options} fields={fields} />}
      <Pager page={page} pages={rows.data?.page_count ?? 1} onChange={setPage} />
      {preview.errors > 0 && <p className="text-sm">{m.left(preview.errors, formatNumber(preview.errors))}</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {uncertain ? <p role="alert">{messages.jobs.uncertainApply}{' '}
        <Link className="text-primary underline" to="/jobs">{messages.jobs.open}</Link></p>
        : <div role="group" aria-label={m.confirmLabel} className="space-y-3 rounded-lg border border-primary p-4">
          <p className="font-semibold">{preview.changed === 0 ? m.nothing : m.ask(preview.changed, formatNumber(preview.changed))}</p>
          {preview.changed > 0 && <p className="text-sm text-muted-foreground">{m.canUndo}{preview.requires_external_race_ack && ` ${messages.change.race}`}</p>}
          <div className="flex flex-wrap gap-2">
            {preview.changed > 0 && <Button disabled={busy || expired || !rows.data} onClick={() => void apply()}>{m.yes}</Button>}
            <Button variant="ghost" disabled={busy} onClick={onDiscard}>{back}</Button>
          </div>
        </div>}
    </>}
  </CardContent></Card>
}
