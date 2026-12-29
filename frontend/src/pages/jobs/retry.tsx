/** Prepare failed documents again. They are read, evaluated and reviewed before anything is sent. */

import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'

import { ApiError, jobsApi, previewsApi } from '@/api/client'
import type { CreatedPreview, JobView } from '@/api/types'
import { refKey } from '@/components/scans/fields'
import { keyLabel } from '@/components/scans/values'
import { Button } from '@/components/ui/button'
import { errorMessage, issueMessage } from '@/i18n/errors'
import { formatDateTime, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { valueText } from '@/pages/transformations/value'

const m = messages.retry
const p = messages.preview

export function RetryReview({ job, refresh, showUncertain }: {
  job: JobView
  refresh: () => unknown
  showUncertain: () => void
}) {
  const [preview, setPreview] = useState<CreatedPreview | null>(null)
  const [page, setPage] = useState(1)
  const [busy, setBusy] = useState(false)
  const [ack, setAck] = useState(false)
  const [race, setRace] = useState(false)
  const [error, setError] = useState('')
  /** The preview can no longer be confirmed: it expired, or the server refused it. */
  const [expired, setExpired] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const alive = useRef(true)
  const retained = useRef<string | null>(null)
  const rows = useQuery({ queryKey: ['retry-preview', preview?.id, page],
    queryFn: () => previewsApi.page(preview!.id, page, ''), enabled: !!preview && !expired,
    retry: false, gcTime: 0 })

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      if (retained.current) void previewsApi.discard(retained.current).catch(() => {})
    }
  }, [])
  useEffect(() => {
    if (!preview) return
    const timer = window.setTimeout(() => setExpired(true),
      Math.max(0, Date.parse(preview.expires_at) - Date.now()))
    return () => window.clearTimeout(timer)
  }, [preview])

  async function build() {
    setBusy(true); setError(''); setAck(false); setRace(false); setExpired(false)
    try {
      if (retained.current) await previewsApi.discard(retained.current)
      retained.current = null
      setPreview(null)
      const result = await jobsApi.retryPreview(job.id)
      if (!alive.current) { await previewsApi.discard(result.id); return }
      retained.current = result.id
      setPreview(result); setPage(1)
    } catch (cause) { if (alive.current) setError(errorMessage(cause, p.failure)) }
    finally { if (alive.current) setBusy(false) }
  }

  async function confirm() {
    if (!preview) return
    setBusy(true); setError('')
    try {
      await jobsApi.retry(job.id, preview, race)
      // The page now links the new Job and has nothing left to retry here.
      await refresh()
    } catch (cause) {
      if (!alive.current) return
      setError(errorMessage(cause, p.failure))
      if (cause instanceof ApiError && cause.code === 'PREVIEW_STALE') setExpired(true)
      if (!(cause instanceof ApiError) || cause.status >= 500) setUncertain(true)
    } finally { if (alive.current) setBusy(false) }
  }

  const pages = Math.max(1, rows.data?.page_count ?? 1)
  return <section className="space-y-3 rounded border p-4" aria-label={m.title}>
    <h2 className="font-semibold">{m.title}</h2>
    <p>{m.description}</p>
    <p>{m.count.replace('{count}', formatNumber(job.retryable ?? 0))}</p>
    {job.counts.ambiguous > 0 && <p>{m.uncertainExcluded.replace('{count}', formatNumber(job.counts.ambiguous))}{' '}
      <Button variant="outline" onClick={showUncertain}>{m.showUncertain}</Button></p>}
    <Button variant={preview ? 'outline' : 'default'} disabled={busy || uncertain} onClick={() => void build()}>
      {preview ? m.again : m.preview}</Button>
    {error && <p role="alert">{error}</p>}
    {uncertain && <p role="alert">{m.uncertain} <Link to="/history">{messages.jobs.open}</Link></p>}
    {preview && <>
      <p>{p.changed}: {formatNumber(preview.changed)} · {p.unchanged}: {formatNumber(preview.unchanged)} · {p.errors}: {formatNumber(preview.errors)}</p>
      <p>{p.expiresAt} {formatDateTime(preview.expires_at)}</p>
      {!preview.changed && <p role="status">{m.none}</p>}
      {preview.errors > 0 && preview.changed > 0 && <p role="status">{m.skipped.replace('{count}', formatNumber(preview.errors))}</p>}
      {expired && <p role="alert">{p.expired}</p>}
      {rows.error && <p role="alert">{errorMessage(rows.error)}</p>}
      {rows.data?.items.map(row => <article className="space-y-1 border-t pt-2" key={row.document_id}>
        <h3>{row.title ?? p.unavailable} (#{row.document_id}) · {p.statuses[row.status]}</h3>
        {row.issue && <p>{issueMessage(row.issue)}</p>}
        {row.changes.map((change, index) => <div key={index}>
          <p>{change.field.source === 'core' ? keyLabel(refKey(change.field), []) : `#${change.field.field_id}`}:{' '}
            {valueText(change.before)} → {valueText(change.intended)}</p>
          {change.issue && <p>{issueMessage(change.issue)}</p>}
        </div>)}
      </article>)}
      <div className="flex items-center gap-3">
        <Button variant="outline" disabled={rows.isFetching || page <= 1} onClick={() => setPage(page - 1)}>{p.previous}</Button>
        <span>{p.page} {page} / {pages}</span>
        <Button variant="outline" disabled={rows.isFetching || page >= pages} onClick={() => setPage(page + 1)}>{p.next}</Button>
      </div>
      <label className="flex gap-2"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} />{m.acknowledge}</label>
      {preview.requires_external_race_ack && <>
        <p>{messages.jobs.race}</p>
        <label className="flex gap-2"><input type="checkbox" checked={race} onChange={e => setRace(e.target.checked)} />{messages.jobs.acknowledgeRace}</label>
      </>}
      <Button onClick={() => void confirm()} disabled={busy || !ack || !preview.changed || expired || uncertain
        || rows.isError || !rows.data || (preview.requires_external_race_ack && !race)}>{m.confirm}</Button>
    </>}
  </section>
}
