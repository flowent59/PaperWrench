/** File documents with the names Paperless already has: choose, let the AI read, review, apply. */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'

import { filingApi, previewsApi, suggestionsApi } from '@/api/client'
import { useCustomFields, useDocumentTypes, useTags } from '@/api/queries'
import type { CreatedPreview, FilingView, SuggestionStatus } from '@/api/types'
import { useFieldOptions } from '@/components/scans/fields'
import { StagedReview } from '@/components/scans/staged-review'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { STATUS_KEY } from '@/pages/suggestions/model'

import { ChooseDocuments } from './choose'
import { FILING_DOCUMENTS_KEY, FILING_KEY, isOpen } from './model'
import { MissingNames } from './missing'
import { ReadNext } from './read'
import { ReviewProposals } from './review'

const LINK = 'text-primary underline'

export function FilingPage() {
  const m = messages.filing
  const status = useQuery({ queryKey: STATUS_KEY, queryFn: suggestionsApi.status })
  const filing = useQuery({ queryKey: FILING_KEY, queryFn: filingApi.current })
  const options = useFieldOptions()
  const [types, tags, fields] = [useDocumentTypes(), useTags(), useCustomFields()]
  const error = status.error ?? filing.error ?? options.error ?? types.error ?? tags.error ?? fields.error
  const ready = status.data && filing.data !== undefined && options.fields.length > 0
    && types.data && tags.data && fields.data
  const named = (types.data?.length ?? 0) + (tags.data?.length ?? 0) > 0

  return <div className="mx-auto max-w-4xl space-y-5">
    <div>
      <h1 className="text-2xl font-semibold">{m.title}</h1>
      <p className="text-sm text-muted-foreground">{m.subtitle}</p>
    </div>
    {error != null && <p role="alert" className="text-destructive">{errorMessage(error)}</p>}
    {error == null && !ready && <p role="status">{messages.scans.loading}</p>}
    {ready && (!named && !isOpen(filing.data)
      ? <p>{m.noNames} <Link className={LINK} to="/organization">{m.organize}</Link></p>
      : <Filing status={status.data} filing={filing.data ?? null} />)}
  </div>
}

function Filing({ status, filing }: { status: SuggestionStatus; filing: FilingView | null }) {
  const m = messages.filing
  const cache = useQueryClient()
  const [preview, setPreview] = useState<CreatedPreview | null>(null)
  const [applied, setApplied] = useState(false)
  const [reading, setReading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dropping, setDropping] = useState(false)
  /** A preview left behind would only expire later. */
  const retained = useRef<string | null>(null)
  useEffect(() => () => {
    if (retained.current) void previewsApi.discard(retained.current).catch(() => {})
  }, [])

  function refresh() {
    void cache.invalidateQueries({ queryKey: FILING_KEY })
    void cache.invalidateQueries({ queryKey: FILING_DOCUMENTS_KEY })
  }

  async function run(action: () => Promise<void>) {
    setBusy(true); setError('')
    try { await action() } catch (cause) { setError(errorMessage(cause)) } finally { setBusy(false) }
  }

  function leavePreview() {
    if (retained.current) void previewsApi.discard(retained.current).catch(() => {})
    retained.current = null
    setPreview(null); setApplied(false); refresh()
  }

  if (preview) {
    return <div className="space-y-4">
      <StagedReview title={m.previewTitle} back={m.back} preview={preview} onApply={filingApi.apply}
        onApplied={() => { retained.current = null; setApplied(true) }} onDiscard={leavePreview} />
      {applied && <Button variant="outline" onClick={leavePreview}>{m.again}</Button>}
    </div>
  }
  if (!isOpen(filing)) {
    return status.enabled
      ? <ChooseDocuments onStarted={next => { cache.setQueryData(FILING_KEY, next); refresh() }} />
      : <p>{m.noAi} <Link className={LINK} to="/settings">{messages.organization.openSettings}</Link></p>
  }
  return <>
    {filing.source === 'assistant' && <p>{m.fromAssistant}</p>}
    {(filing.waiting > 0 || reading) && <ReadNext status={status} filing={filing} onBusy={setReading} />}
    {!reading && filing.source === 'ai' && <MissingNames busy={busy} onBusy={setBusy} />}
    {filing.proposed + filing.unsure + filing.failed > 0
      && <ReviewProposals filing={filing} busy={reading || busy} />}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <div className="flex flex-wrap items-center gap-3">
      {filing.kept > 0 && <Button disabled={busy || reading} onClick={() => void run(async () => {
        const created = await filingApi.preview()
        retained.current = created.id
        setPreview(created)
      })}>{busy && !dropping ? m.previewing : m.preview(filing.kept, formatNumber(filing.kept))}</Button>}
      {!dropping && <Button variant="ghost" disabled={busy || reading} onClick={() => setDropping(true)}>{m.restart}</Button>}
    </div>
    {dropping && <div role="group" aria-label={m.restartAsk} className="space-y-2 rounded-lg border p-4">
      <p className="font-semibold">{m.restartAsk}</p>
      <p className="text-sm">{m.restartHelp}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="destructive" disabled={busy || reading} onClick={() => void run(async () => {
          await filingApi.discard()
          cache.setQueryData(FILING_KEY, null)
          setDropping(false)
        })}>{m.restartConfirm}</Button>
        <Button variant="ghost" disabled={busy} onClick={() => setDropping(false)}>{m.cancel}</Button>
      </div>
    </div>}
  </>
}
