/** The model reads the waiting documents one at a time, for as long as the page is open. */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'

import { filingApi } from '@/api/client'
import type { FilingView, SuggestionStatus } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Step } from '@/components/ui/choice'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber } from '@/i18n/format'
import { getLocale, messages } from '@/i18n/messages'
import { STATUS_KEY } from '@/pages/suggestions/model'

import { FILING_DOCUMENTS_KEY, FILING_KEY } from './model'

export function ReadNext({ status, filing, onBusy }: {
  status: SuggestionStatus; filing: FilingView; onBusy: (busy: boolean) => void
}) {
  const m = messages.filing
  const cache = useQueryClient()
  const [running, setRunning] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState('')
  const [seeing, setSeeing] = useState(false)
  /** Seconds per document, measured on the ones just read. */
  const [pace, setPace] = useState<number | null>(null)
  const stop = useRef(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; stop.current = true }
  }, [])
  const sample = useQuery({ queryKey: ['filing-sample'], queryFn: filingApi.sample,
    enabled: seeing && !running, gcTime: 0 })

  const read = filing.proposed + filing.unsure + filing.failed
  const total = read + filing.waiting
  const host = status.host ?? ''
  const model = status.model ?? ''

  async function start() {
    stop.current = false
    setStopping(false); setError(''); setRunning(true); onBusy(true)
    const started = Date.now()
    let count = 0
    try {
      while (!stop.current) {
        const next = await filingApi.read(host, model, getLocale())
        if (!alive.current) return
        count += 1
        setPace((Date.now() - started) / 1000 / count)
        cache.setQueryData(FILING_KEY, next)
        void cache.invalidateQueries({ queryKey: FILING_DOCUMENTS_KEY })
        if (!next || next.waiting === 0) break
      }
    } catch (cause) { if (alive.current) setError(errorMessage(cause)) }
    if (!alive.current) return
    void cache.invalidateQueries({ queryKey: STATUS_KEY })
    void cache.invalidateQueries({ queryKey: FILING_KEY })
    setRunning(false); onBusy(false)
  }

  if (!status.enabled) {
    return <p>{m.noAi} <Link className="text-primary underline" to="/settings">{messages.organization.openSettings}</Link></p>
  }
  return <Step number={1} title={m.readTitle}>
    <p>{m.waiting(filing.waiting, formatNumber(filing.waiting))}
      {read > 0 && ` (${fillIn(m.read, { count: formatNumber(read) })})`}</p>
    <p className="break-words text-sm">{fillIn(m.sentOnly, { host, model })}</p>
    <p className="text-sm">{status.masking ? messages.suggestions.maskingHelp : messages.suggestions.maskingOff}</p>
    {!running && <details className="rounded-md border p-3 text-sm" onToggle={event => setSeeing(event.currentTarget.open)}>
      <summary className="cursor-pointer">{m.see}</summary>
      {sample.isError && <p role="alert" className="mt-2">{errorMessage(sample.error)}</p>}
      {sample.data && <ul className="mt-3 max-h-96 space-y-2 overflow-auto" tabIndex={0} aria-label={m.see}>
        {sample.data.map(item => <li key={item.document_id} className="space-y-1">
          <p className="break-words font-medium">{item.title}</p>
          <pre className="whitespace-pre-wrap break-words rounded bg-muted p-2">{item.text}</pre>
        </li>)}</ul>}
    </details>}
    {!running && <p className="text-sm">{m.remaining(status.remaining_today, formatNumber(status.remaining_today))}{' '}
      {status.remaining_today < filing.waiting
        && <Link className="text-primary underline" to="/settings">{m.limit}</Link>}</p>}
    {running && <div className="space-y-2">
      <progress className="h-2 w-full" max={total} value={read} aria-label={m.readTitle} />
      <p role="status">{m.reading}</p>
      {pace !== null && <p className="text-sm">
        {fillIn(m.left, { minutes: formatNumber(Math.max(1, Math.ceil(pace * filing.waiting / 60))) })}</p>}
      <p className="text-sm text-muted-foreground">{m.stay}</p>
    </div>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {running ? <Button variant="outline" disabled={stopping} onClick={() => { stop.current = true; setStopping(true) }}>
      {stopping ? m.stopping : m.stop}</Button>
      : <Button disabled={status.remaining_today === 0} onClick={() => void start()}>{read > 0 ? m.resume : m.start}</Button>}
  </Step>
}
