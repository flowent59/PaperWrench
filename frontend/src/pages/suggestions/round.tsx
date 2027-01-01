/** One set of documents: agree to send it, ask one document at a time, keep values, preview. */

import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { ApiError, previewsApi, suggestionsApi } from '@/api/client'
import type {
  AcceptedDocument, CreatedPreview, SuggestionCandidates, SuggestionStatus,
} from '@/api/types'
import { PaperlessLink } from '@/components/documents/paperless-link'
import { StagedReview } from '@/components/scans/staged-review'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { STATUS_KEY, valueKey, type Outcome } from './model'
import { Results } from './results'

/** These concern one document. Anything else would fail for the next ones too. */
const ONE_DOCUMENT = ['AI_INVALID_ANSWER', 'AI_SUGGESTION_OUTDATED', 'PAPERLESS_ERROR', 'NOT_FOUND']

export function Round({ status, candidates }: {
  status: SuggestionStatus
  candidates: SuggestionCandidates
}) {
  const m = messages.suggestions
  const cache = useQueryClient()
  const [agreed, setAgreed] = useState(false)
  const [current, setCurrent] = useState<number | null>(null)
  const [stopping, setStopping] = useState(false)
  const [outcomes, setOutcomes] = useState<Outcome[]>([])
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<CreatedPreview | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const stop = useRef(false)
  const alive = useRef(true)
  /** The unused preview the server still holds for this page. */
  const retained = useRef<string | null>(null)

  function release() {
    if (retained.current) void previewsApi.discard(retained.current).catch(() => {})
    retained.current = null
  }
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; stop.current = true; release() }
  }, [])

  const items = candidates.items
  const target = { host: status.host ?? '', model: status.model ?? '' }
  const documents: AcceptedDocument[] = outcomes.flatMap(outcome => {
    if (!('answer' in outcome)) return []
    const { document_id, revision } = outcome.answer
    const values = outcome.answer.items.flatMap(({ field_id, value }) =>
      value !== null && kept.has(valueKey(document_id, field_id)) ? [{ field_id, value }] : [])
    return values.length ? [{ document_id, revision, values }] : []
  })

  async function ask() {
    stop.current = false
    setStopping(false); setError('')
    // A document already answered is not paid for twice.
    const done = new Set(outcomes.map(outcome => outcome.candidate.document_id))
    for (const [index, candidate] of items.entries()) {
      if (stop.current) break
      if (done.has(candidate.document_id)) continue
      setCurrent(index)
      let outcome: Outcome
      try {
        outcome = { candidate, answer: await suggestionsApi.ask(
          candidate.document_id, candidate.field_ids, target.host, target.model) }
      } catch (cause) {
        if (!(cause instanceof ApiError) || !ONE_DOCUMENT.includes(cause.code)) {
          if (alive.current) setError(errorMessage(cause))
          break
        }
        outcome = { candidate, error: errorMessage(cause) }
      }
      if (!alive.current) return
      setOutcomes(value => [...value, outcome])
    }
    if (!alive.current) return
    setCurrent(null)
    void cache.invalidateQueries({ queryKey: STATUS_KEY })
  }

  async function review() {
    setPreviewing(true); setError('')
    try {
      const created = await suggestionsApi.preview(documents)
      retained.current = created.id
      if (!alive.current) { release(); return }
      setPreview(created)
    } catch (cause) { if (alive.current) setError(errorMessage(cause)) }
    finally { if (alive.current) setPreviewing(false) }
  }

  if (items.length === 0) {
    return <p role="status">{fillIn(m.none, { examined: formatNumber(candidates.examined) })}</p>
  }
  if (preview) {
    return <StagedReview title={m.previewTitle} back={m.discard} preview={preview} onApply={suggestionsApi.apply}
      onApplied={() => { retained.current = null }} onDiscard={() => { release(); setPreview(null) }} />
  }
  const running = current !== null
  return <>
    <Card><CardContent className="space-y-4 pt-6">
      <h2 className="text-lg font-semibold">{m.sendTitle}</h2>
      <p>{fillIn(m.found, { examined: formatNumber(candidates.examined), total: formatNumber(candidates.total) })}</p>
      <p className="text-sm">{m.sentOnly}</p>
      <p className="text-sm">{status.masking ? m.maskingHelp : m.maskingOff}</p>
      <ul className="space-y-2">{items.map(item => <li key={item.document_id} className="rounded-md border p-3 text-sm">
        <details>
          <summary className="cursor-pointer break-words">
            {fillIn(m.showText, { title: item.title ?? '' })}</summary>
          <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2"
            tabIndex={0}>{item.text}</pre>
        </details>
        {item.masked > 0 && <p className="mt-1">{fillIn(m.masked, { count: formatNumber(item.masked) })}</p>}
        {item.shortened && <p className="mt-1">{m.shortened}</p>}
        <PaperlessLink documentId={item.document_id} title={item.title} className="mt-1" />
      </li>)}</ul>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={agreed}
        disabled={running} onChange={event => setAgreed(event.target.checked)} />
        <span className="min-w-0 break-words">{fillIn(m.agree, target)}</span></label>
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={!agreed || running || previewing || outcomes.length === items.length}
          onClick={() => void ask()}>{m.ask}</Button>
        {running && <Button variant="outline" disabled={stopping}
          onClick={() => { stop.current = true; setStopping(true) }}>{stopping ? m.stopping : m.stop}</Button>}
        <p role="status" className="text-sm">
          {running ? fillIn(m.asking, { current: current + 1, total: items.length }) : ''}</p>
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </CardContent></Card>
    {outcomes.length > 0 && <Results outcomes={outcomes} kept={kept} onKeep={(key, keep) => setKept(value => {
      const next = new Set(value)
      if (keep) next.add(key); else next.delete(key)
      return next
    })}>
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={running || previewing || documents.length === 0} onClick={() => void review()}>
          {previewing ? m.previewing : m.preview}</Button>
        {documents.length === 0 && <p className="text-sm text-muted-foreground">{m.nothingKept}</p>}
      </div>
    </Results>}
  </>
}
