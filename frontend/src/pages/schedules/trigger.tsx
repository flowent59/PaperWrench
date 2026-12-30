/** The secret address of an approved rule. It is shown once, right after its creation. */

import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'

import { schedulesApi } from '@/api/client'
import type { RuleSchedule } from '@/api/types'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatDateTime } from '@/i18n/format'
import { messages } from '@/i18n/messages'

const PLACEHOLDER = '{{ doc_id }}'

export function TriggerAddress({ schedule }: { schedule: RuleSchedule }) {
  const m = messages.schedules.trigger
  const cache = useQueryClient()
  const [address, setAddress] = useState('')
  const [copied, setCopied] = useState(false)
  const [asking, setAsking] = useState<'replace' | 'revoke' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const exists = Boolean(schedule.trigger_created_at)

  async function run(kind: 'create' | 'revoke') {
    setBusy(true); setError(''); setCopied(false); setAddress('')
    try {
      if (kind === 'create') {
        const created = await schedulesApi.createTrigger(schedule.id)
        setAddress(window.location.origin + created.path)
      } else await schedulesApi.revokeTrigger(schedule.id)
      setAsking(null)
      await cache.invalidateQueries({ queryKey: ['schedules'] })
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }

  // Only a secure page may write to the clipboard; the field can be copied by hand.
  async function copy() {
    try {
      await navigator.clipboard.writeText(address)
      setCopied(true)
    } catch { setCopied(false) }
  }

  return <details className="rounded border p-2" open={address !== '' || !exists || undefined}>
    <summary className="cursor-pointer font-medium">{m.title}</summary>
    <div className="mt-2 space-y-2 text-sm">
      <p>{m.help}</p>
      <p>{!exists ? m.none : !schedule.enabled ? m.paused
        : fillIn(m.active, { date: formatDateTime(schedule.trigger_created_at!) })}</p>
      {address && <div role="status" className="space-y-2 rounded border border-primary p-2">
        <p className="font-medium">{m.once}</p>
        <label className="block">{m.address}
          <input readOnly className="mt-1 w-full rounded border bg-background p-1 font-mono text-xs" value={address}
            onFocus={(event) => event.target.select()} /></label>
        {window.isSecureContext && <Button variant="outline" onClick={() => void copy()}>
          {copied ? m.copied : m.copy}</Button>}
        <p>{fillIn(m.setup, { placeholder: PLACEHOLDER })}</p>
        <p>{m.network}</p>
        {!schedule.autonomous && <p>{m.session}</p>}
      </div>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {asking ? <div className="space-y-2">
        <p>{asking === 'replace' ? m.confirmReplace : m.confirmRevoke}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="destructive" disabled={busy}
            onClick={() => void run(asking === 'replace' ? 'create' : 'revoke')}>
            {asking === 'replace' ? m.replace : m.revoke}</Button>
          <Button variant="outline" disabled={busy} onClick={() => setAsking(null)}>{m.cancel}</Button>
        </div>
      </div> : <div className="flex flex-wrap gap-2">
        {!exists && <Button variant="outline" disabled={busy || !schedule.enabled}
          onClick={() => void run('create')}>{m.create}</Button>}
        {exists && <Button variant="outline" disabled={busy || !schedule.enabled}
          onClick={() => setAsking('replace')}>{m.replace}</Button>}
        {exists && <Button variant="outline" disabled={busy}
          onClick={() => setAsking('revoke')}>{m.revoke}</Button>}
      </div>}
    </div>
  </details>
}
