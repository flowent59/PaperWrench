/** Where the signed-in user is told about finished, failed and paused work. */

import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { notificationsApi } from '@/api/client'
import type { NotificationChoices, NotificationState } from '@/api/types'
import { Button } from '@/components/ui/button'
import { errorCodeMessage, errorMessage } from '@/i18n/errors'
import { fillIn, formatDateTime } from '@/i18n/format'
import { messages } from '@/i18n/messages'

const notificationsKey = ['notifications'] as const
const EXAMPLES = {
  json: 'https://home.example/api/webhook/…',
  ntfy: 'https://ntfy.example/…',
}
const DEFAULTS: NotificationChoices = { kind: 'json', on_finished: true, on_failed: true, on_approval: true }

/** Returns what to say once done. */
interface Action { (): Promise<string> }

export function NotificationSettings() {
  const m = messages.notifications
  const state = useQuery({ queryKey: notificationsKey, queryFn: notificationsApi.read })
  return <section className="space-y-4 rounded-lg border p-4 md:col-span-2" aria-label={m.title}>
    <h2 className="text-lg font-semibold">{m.title}</h2>
    <p className="text-sm text-muted-foreground">{m.help}</p>
    {state.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(state.error)}</p>}
    {state.data && !state.data.available && <p>{m.unavailable}</p>}
    {/* Created or removed: start again from what is saved. */}
    {state.data?.available && <Form key={String(state.data.settings !== null)} saved={state.data.settings} />}
  </section>
}

function Form({ saved }: { saved: NotificationState['settings'] }) {
  const m = messages.notifications
  const cache = useQueryClient()
  const [choices, setChoices] = useState<NotificationChoices>(saved
    ? { kind: saved.kind, on_finished: saved.on_finished, on_failed: saved.on_failed, on_approval: saved.on_approval }
    : DEFAULTS)
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const dirty = url !== '' || !saved || (Object.keys(choices) as (keyof NotificationChoices)[])
    .some((key) => choices[key] !== saved[key])

  async function run(action: Action) {
    setBusy(true); setError(''); setDone('')
    try { setDone(await action()) } catch (cause) { setError(errorMessage(cause)) }
    finally {
      await cache.invalidateQueries({ queryKey: notificationsKey })
      setBusy(false)
    }
  }

  function change(next: Partial<NotificationChoices>) {
    setChoices({ ...choices, ...next }); setDone('')
  }

  return <form className="space-y-3" onSubmit={(event) => {
    event.preventDefault()
    void run(async () => {
      await notificationsApi.save(choices, url.trim() || null)
      setUrl('')
      return m.saved
    })
  }}>
    <label className="block space-y-1">
      <span className="block">{m.kind}</span>
      <select className="w-full max-w-md rounded-md border bg-background p-2" value={choices.kind} disabled={busy}
        onChange={(event) => change({ kind: event.target.value as NotificationChoices['kind'] })}>
        <option value="json">{m.json}</option>
        <option value="ntfy">{m.ntfy}</option>
      </select>
    </label>
    <label className="block space-y-1">
      <span className="block">{m.address}</span>
      <input className="w-full rounded-md border bg-background p-2" type="url" autoComplete="off" spellCheck={false}
        required={!saved} maxLength={2000} value={url} disabled={busy}
        onChange={(event) => { setUrl(event.target.value); setDone('') }} />
    </label>
    <p className="text-sm text-muted-foreground">
      {saved ? fillIn(m.keep, { host: saved.host }) : fillIn(m.addressHelp, { example: EXAMPLES[choices.kind] })}
      {' '}{m.secret}</p>
    <fieldset className="space-y-1" disabled={busy}>
      <legend>{m.when}</legend>
      {([['on_finished', m.finished], ['on_failed', m.failed], ['on_approval', m.approval]] as const)
        .map(([key, label]) => <label key={key} className="flex items-center gap-2">
          <input type="checkbox" checked={choices[key]} onChange={(event) => change({ [key]: event.target.checked })} />
          {label}</label>)}
    </fieldset>
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={busy || !dirty}>{m.save}</Button>
      {saved && <>
        <Button type="button" variant="outline" disabled={busy || dirty} onClick={() => void run(async () => {
          const result = await notificationsApi.test()
          return result.error_code ? '' : m.testSent
        })}>{m.test}</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void run(async () => {
          await notificationsApi.remove()
          return ''
        })}>{m.remove}</Button>
      </>}
    </div>
    {done && <p role="status">{done}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {!error && saved?.last_error && <p role="alert" className="text-sm text-destructive">
      {m.lastError} {errorCodeMessage(saved.last_error)}</p>}
    {saved?.last_sent_at && <p className="text-sm text-muted-foreground">
      {fillIn(m.lastSent, { date: formatDateTime(saved.last_sent_at) })}</p>}
  </form>
}
