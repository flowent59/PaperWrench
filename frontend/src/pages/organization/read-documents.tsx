/** Send the chosen texts one at a time, then ask for one proposal. */

import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { ApiError, organizationApi } from '@/api/client'
import type { OrganizationDraft, OrganizationReading, OrganizationSample, SuggestionStatus } from '@/api/types'
import { useAuth } from '@/auth-context'
import { Button } from '@/components/ui/button'
import { Step } from '@/components/ui/choice'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { STATUS_KEY } from '@/pages/suggestions/model'

/** These concern one document. Anything else would fail for the next ones too. */
const ONE_DOCUMENT = ['AI_INVALID_ANSWER', 'PAPERLESS_ERROR', 'NOT_FOUND']

export function ReadDocuments({ status, sample, onReady, onBusy }: {
  status: SuggestionStatus
  sample: OrganizationSample
  onReady: (draft: OrganizationDraft) => void
  onBusy: (busy: boolean) => void
}) {
  const m = messages.organization
  const { locale } = useAuth()
  const cache = useQueryClient()
  /** Null is a document the model could not read. */
  const [readings, setReadings] = useState<ReadonlyMap<number, OrganizationReading | null>>(new Map())
  const [phase, setPhase] = useState<'idle' | 'reading' | 'grouping'>('idle')
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState('')
  const stop = useRef(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; stop.current = true }
  }, [])

  const items = sample.items
  const agreed = { host: status.host ?? '', model: status.model ?? '', language: locale }
  const read = [...readings.values()].filter(reading => reading !== null)
  const skipped = readings.size - read.length
  const count = formatNumber(items.length)

  function move(next: typeof phase) { setPhase(next); onBusy(next !== 'idle') }

  async function ask() {
    stop.current = false
    setStopping(false); setError(''); move('reading')
    const done = new Map(readings)
    let failure: unknown = null
    for (const { document_id } of items) {
      if (stop.current) break
      // A document already read is not paid for twice.
      if (done.has(document_id)) continue
      try { done.set(document_id, await organizationApi.readDocument(document_id, agreed)) }
      catch (cause) {
        if (!(cause instanceof ApiError) || !ONE_DOCUMENT.includes(cause.code)) { failure = cause; break }
        done.set(document_id, null)
      }
      if (!alive.current) return
      setReadings(new Map(done))
    }
    if (!alive.current) return
    void cache.invalidateQueries({ queryKey: STATUS_KEY })
    if (failure !== null) setError(errorMessage(failure))
    const found = [...done.values()].filter(reading => reading !== null)
    if (failure !== null || stop.current || found.length === 0) { move('idle'); return }
    await propose(found)
  }

  async function propose(found: OrganizationReading[]) {
    setError(''); move('grouping')
    try {
      const proposal = await organizationApi.propose(found, agreed)
      if (!alive.current) return
      if (proposal.items.length === 0) setError(m.noProposal)
      else {
        const draft: OrganizationDraft = { source: 'ai', total: sample.total, read: found.length, items: proposal.items }
        await organizationApi.saveDraft(draft)
        if (alive.current) { move('idle'); onReady(draft) }
        return
      }
    } catch (cause) { if (alive.current) setError(errorMessage(cause)) }
    if (alive.current) move('idle')
  }

  const running = phase !== 'idle'
  const left = readings.size < items.length
  return <Step number={2} title={m.sendTitle}>
    <p>{m.picked(items.length, count, formatNumber(sample.total))}</p>
    <p className="break-words text-sm">{fillIn(m.sentOnly, { host: agreed.host, model: agreed.model })}</p>
    <p className="text-sm">{status.masking ? messages.suggestions.maskingHelp : messages.suggestions.maskingOff}</p>
    <details className="rounded-md border p-3 text-sm">
      <summary className="cursor-pointer">{m.see}</summary>
      <ul className="mt-3 max-h-96 space-y-2 overflow-auto" tabIndex={0} aria-label={m.see}>
        {items.map(item => <li key={item.document_id} className="space-y-1">
          <p className="break-words font-medium">{item.title}</p>
          <pre className="whitespace-pre-wrap break-words rounded bg-muted p-2">{item.text}</pre>
        </li>)}</ul>
    </details>
    {running && <div className="space-y-2">
      <progress className="h-2 w-full" max={items.length} value={readings.size} aria-label={m.sendTitle} />
      <p role="status">{phase === 'grouping' ? m.grouping
        : fillIn(m.reading, { current: formatNumber(Math.min(readings.size + 1, items.length)), total: count })}</p>
      <p className="text-sm text-muted-foreground">{m.stay}</p>
    </div>}
    {skipped > 0 && <p className="text-sm">{m.skipped(skipped, formatNumber(skipped))}</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <div className="flex flex-wrap gap-2">
      {phase === 'reading' && <Button variant="outline" disabled={stopping}
        onClick={() => { stop.current = true; setStopping(true) }}>{stopping ? m.stopping : m.stop}</Button>}
      {!running && left && <Button onClick={() => void ask()}>
        {readings.size === 0 ? m.send(items.length, count) : m.resume}</Button>}
      {!running && read.length > 0 && <Button variant={left ? 'outline' : 'default'} onClick={() => void propose(read)}>
        {m.useRead(read.length, formatNumber(read.length))}</Button>}
    </div>
  </Step>
}
