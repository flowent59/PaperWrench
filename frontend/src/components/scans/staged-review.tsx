/** A staged preview whose rows carry their own values, and the only place that turns it into a Job. */

import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Link } from 'react-router'

import { ApiError, previewsApi, type suggestionsApi } from '@/api/client'
import { useCustomFields } from '@/api/queries'
import type { CreatedPreview } from '@/api/types'
import { ExcludeErrors } from './exclude-errors'
import { refKey, useFieldOptions } from './fields'
import { Pager } from './pager'
import { keyLabel, storedValueText } from './values'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatDateTime } from '@/i18n/format'
import { messages } from '@/i18n/messages'

type Copy = Pick<typeof messages.corrections,
  'previewTitle' | 'acknowledge' | 'apply' | 'applying' | 'applied' | 'follow' | 'discard'>

export function StagedReview({ copy: m, summary, preview, onApply, onApplied, onDiscard }: {
  copy: Copy
  summary: string
  preview: CreatedPreview
  onApply: typeof suggestionsApi.apply
  /** The server used the preview: it no longer has to be discarded. */
  onApplied: () => void
  onDiscard: () => void
}) {
  const p = messages.preview
  const options = useFieldOptions()
  const fields = useCustomFields().data ?? []
  const [page, setPage] = useState(1)
  const [reviewed, setReviewed] = useState(false)
  const [race, setRace] = useState(false)
  const [excludeErrors, setExcludeErrors] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [expired, setExpired] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [jobId, setJobId] = useState<number | null>(null)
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

  async function apply() {
    setBusy(true); setError('')
    try {
      const job = await onApply(preview, race, excludeErrors)
      onApplied()
      setJobId(job.id)
    } catch (cause) {
      setError(errorMessage(cause))
      if (cause instanceof ApiError && cause.code === 'PREVIEW_STALE') setExpired(true)
      if (!(cause instanceof ApiError) || cause.status >= 500) setUncertain(true)
    } finally { setBusy(false) }
  }

  if (jobId !== null) {
    return <Card><CardContent className="pt-6"><p role="status">{m.applied}{' '}
      <Link className="text-primary underline" to={`/jobs/${jobId}`}>{fillIn(m.follow, { id: jobId })}</Link>
    </p></CardContent></Card>
  }
  return <Card><CardContent className="space-y-4 pt-6">
    <h2 className="text-lg font-semibold">{m.previewTitle}</h2>
    <p role="status">{summary}</p>
    <p className="text-sm text-muted-foreground">{p.expiresAt} {formatDateTime(preview.expires_at)}</p>
    {expired && <p role="alert">{p.expired}</p>}
    {rows.error && !expired && <p role="alert">{errorMessage(rows.error)}</p>}
    {rows.isPending && !expired && <p>{p.loading}</p>}
    <ul className="space-y-3">{rows.data?.items.map(row => <li key={row.document_id} className="space-y-2 rounded-md border p-3">
      <p className="break-words font-medium">{row.title ?? p.unavailable} (#{row.document_id})</p>
      {row.changes.filter(change => change.status === 'change').map(change => {
        const key = refKey(change.field)
        return <dl key={key} className="grid gap-2 text-sm sm:grid-cols-3">
          <div><dt className="text-muted-foreground">{p.field}</dt><dd className="break-words">{keyLabel(key, fields)}</dd></div>
          {(['before', 'intended'] as const).map(side => <div key={side} className="min-w-0">
            <dt className="text-muted-foreground">{p[side]}</dt>
            <dd className="whitespace-pre-wrap break-words">
              {storedValueText(key, change[side], options.references)}</dd></div>)}
        </dl>
      })}
    </li>)}</ul>
    <Pager page={page} pages={rows.data?.page_count ?? 1} onChange={setPage} />
    {preview.errors > 0 && <ExcludeErrors count={preview.errors} checked={excludeErrors} disabled={busy}
      onChange={setExcludeErrors} />}
    <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={reviewed}
      onChange={event => setReviewed(event.target.checked)} />{m.acknowledge}</label>
    {preview.requires_external_race_ack && <div className="space-y-2 rounded border border-amber-500 p-3 text-sm">
      <p>{messages.jobs.race}</p>
      <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={race}
        onChange={event => setRace(event.target.checked)} />{messages.jobs.acknowledgeRace}</label>
    </div>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {uncertain && <p role="alert">{messages.jobs.uncertainApply}{' '}
      <Link className="text-primary underline" to="/history">{messages.jobs.open}</Link></p>}
    <div className="flex flex-wrap gap-3">
      <Button disabled={busy || !reviewed || expired || uncertain || !rows.data ||
        (preview.errors > 0 && !excludeErrors) ||
        (preview.requires_external_race_ack === true && !race)} onClick={() => void apply()}>
        {busy ? m.applying : m.apply}</Button>
      <Button variant="outline" disabled={busy} onClick={onDiscard}>{m.discard}</Button>
    </div>
  </CardContent></Card>
}
