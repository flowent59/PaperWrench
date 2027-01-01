/** Keys that let an assistant of the person's choice consult Paperless (MCP). */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { assistantsApi } from '@/api/client'
import type { AssistantKey, NewAssistantKey } from '@/api/types'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatDateTime } from '@/i18n/format'
import { messages } from '@/i18n/messages'

const KEY = ['assistants'] as const
const INPUT = 'w-full rounded-md border bg-background p-2'

export function AssistantSettings() {
  const m = messages.assistants
  const cache = useQueryClient()
  const state = useQuery({ queryKey: KEY, queryFn: assistantsApi.read })
  const [name, setName] = useState('')
  const [readsText, setReadsText] = useState(false)
  const [created, setCreated] = useState<NewAssistantKey | null>(null)
  const [revoking, setRevoking] = useState<AssistantKey | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const data = state.data

  async function run(action: () => Promise<void>) {
    setBusy(true); setError('')
    try { await action(); void cache.invalidateQueries({ queryKey: KEY }) }
    catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }

  return <section className="min-w-0 space-y-4 rounded-lg border bg-card p-4 shadow-sm md:col-span-2" aria-label={m.title}>
    <h2 className="text-lg font-semibold">{m.title}</h2>
    <p className="text-sm text-muted-foreground">{m.help}</p>
    {state.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(state.error)}</p>}
    {data && !data.allowed && <p>{m.closed}</p>}
    {data && data.keys.length > 0 && <ul className="divide-y rounded-md border" aria-label={m.keys}>{data.keys.map(key =>
      <li key={key.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
        <div className="min-w-0">
          <p className="break-words font-medium">{key.name}</p>
          <p className="text-sm text-muted-foreground">{key.reads_text ? m.readsText : m.noText}{' · '}
            {key.last_used_at ? fillIn(m.lastUsed, { date: formatDateTime(key.last_used_at) }) : m.neverUsed}</p>
        </div>
        {revoking?.id === key.id ? <div role="group" aria-label={fillIn(m.revokeAsk, { name: key.name })} className="flex flex-wrap items-center gap-2">
          <span className="text-sm">{fillIn(m.revokeAsk, { name: key.name })}</span>
          <Button size="sm" variant="destructive" disabled={busy} onClick={() => void run(async () => {
            await assistantsApi.revoke(key.id)
            if (created?.id === key.id) setCreated(null)
            setRevoking(null)
          })}>{m.revokeConfirm}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setRevoking(null)}>{m.cancel}</Button>
        </div> : <Button size="sm" variant="outline" aria-label={fillIn(m.revokeLabel, { name: key.name })}
          onClick={() => setRevoking(key)}>{m.revoke}</Button>}
      </li>)}</ul>}
    {created && <Created created={created} onDone={() => setCreated(null)} />}
    {data?.allowed && !created && <form className="space-y-3" onSubmit={event => {
      event.preventDefault()
      void run(async () => {
        setCreated(await assistantsApi.create(name.trim(), readsText))
        setName(''); setReadsText(false)
      })
    }}>
      <label className="block space-y-1"><span className="block">{m.name}</span>
        <input className={INPUT} required maxLength={60} autoComplete="off" value={name}
          onChange={event => setName(event.target.value)} />
        <span className="block text-sm text-muted-foreground">{m.nameHelp}</span></label>
      <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={readsText}
        onChange={event => setReadsText(event.target.checked)} /><span>{m.allowText}</span></label>
      <p className="rounded-md border border-warning/50 p-3 text-sm">{readsText ? m.warningText : m.warning}</p>
      <Button type="submit" disabled={busy || !name.trim()}>{m.create}</Button>
    </form>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {data && data.calls.length > 0 && <details className="rounded-md border p-3">
      <summary className="cursor-pointer">{m.log}</summary>
      <p className="mt-2 text-sm text-muted-foreground">{m.logHelp}</p>
      <div className="mt-2 max-h-80 overflow-auto" tabIndex={0} role="region" aria-label={m.log}>
        <table className="w-full text-left text-sm"><thead><tr>
          {[m.when, m.who, m.what, m.documents].map(label => <th key={label} className="p-2">{label}</th>)}
        </tr></thead><tbody>{data.calls.map(call => <tr key={call.id} className="border-t">
          <td className="whitespace-nowrap p-2">{formatDateTime(call.called_at)}</td>
          <td className="p-2">{call.key_name}</td>
          <td className="p-2">{(m.tools as Record<string, string>)[call.tool] ?? call.tool}{!call.succeeded && ` (${m.refused})`}</td>
          <td className="tabular p-2">{call.documents}</td>
        </tr>)}</tbody></table>
      </div>
    </details>}
  </section>
}

function Created({ created, onDone }: { created: NewAssistantKey; onDone: () => void }) {
  const m = messages.assistants
  const url = `${window.location.origin}/mcp`
  const header = `Authorization: Bearer ${created.secret}`
  const settings = JSON.stringify({ mcpServers: { paperwrench: { type: 'http', url,
    headers: { Authorization: `Bearer ${created.secret}` } } } }, null, 2)
  return <div className="space-y-3 rounded-md border border-primary p-4" role="group" aria-label={m.createdTitle}>
    <p className="font-semibold">{m.createdTitle}</p>
    <p className="text-sm">{m.once}</p>
    <Copy label={m.secret} text={created.secret} />
    <Copy label={m.address} text={url} />
    <Copy label={m.claudeCode} text={`claude mcp add --transport http paperwrench ${url} --header "${header}"`} />
    <Copy label={m.otherClient} text={settings} />
    <Button onClick={onDone}>{m.done}</Button>
  </div>
}

function Copy({ label, text }: { label: string; text: string }) {
  const m = messages.assistants
  const [copied, setCopied] = useState(false)
  // Only a secure page may write to the clipboard; the text can be copied by hand.
  const possible = typeof navigator.clipboard?.writeText === 'function'
  return <div className="space-y-1 text-sm">
    <p>{label}</p>
    <div className="flex flex-wrap items-start gap-2">
      <pre className="min-w-0 flex-1 basis-60 select-all overflow-x-auto rounded bg-muted p-2" tabIndex={0} aria-label={label}>{text}</pre>
      {possible && <Button size="sm" variant="outline" aria-label={`${m.copy} : ${label}`} onClick={() => void navigator.clipboard.writeText(text)
        .then(() => setCopied(true), () => setCopied(false))}>{copied ? m.copied : m.copy}</Button>}
    </div>
  </div>
}
