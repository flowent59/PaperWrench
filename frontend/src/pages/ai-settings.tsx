/** Which AI the whole instance uses. Changed by Paperless administrators only. */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { aiSettingsApi } from '@/api/client'
import type { AiSettingsView } from '@/api/types'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { STATUS_KEY } from './suggestions/model'

const KEY = ['ai-settings'] as const
const EXAMPLE = 'http://192.168.1.20:11434'
const INPUT = 'w-full rounded-md border bg-background p-2'

export function AiSettings() {
  const m = messages.ai
  const state = useQuery({ queryKey: KEY, queryFn: aiSettingsApi.read })
  const data = state.data
  // Kept here because the form restarts once something is saved.
  const [note, setNote] = useState('')
  return <section className="min-w-0 space-y-4 rounded-lg border bg-card p-4 shadow-sm md:col-span-2" aria-label={m.title}>
    <h2 className="text-lg font-semibold">{m.title}</h2>
    <p className="text-sm text-muted-foreground">{m.help}</p>
    {state.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(state.error)}</p>}
    {data && !data.editable && <p className="break-words">
      {data.source === 'none' ? m.none : fillIn(m.current, { model: data.model ?? '' })}</p>}
    {/* Saved or removed: start again from what the server kept. */}
    {data?.editable && <Form key={JSON.stringify(data)} saved={data} done={note} setDone={setNote} />}
  </section>
}

function Form({ saved, done, setDone }: {
  saved: AiSettingsView
  done: string
  setDone: (note: string) => void
}) {
  const m = messages.ai
  const cache = useQueryClient()
  const [url, setUrl] = useState(saved.url ?? '')
  const [key, setKey] = useState('')
  const [dropKey, setDropKey] = useState(false)
  const [model, setModel] = useState(saved.model ?? '')
  const [daily, setDaily] = useState(String(saved.daily_documents))
  const [timeout, setTimeout] = useState(String(saved.timeout))
  const [models, setModels] = useState<string[]>([])
  const [busy, setBusy] = useState<'' | 'find' | 'save' | 'test'>('')
  const [error, setError] = useState('')
  const sentKey = key.trim() || (dropKey ? '' : null)
  const dirty = url !== (saved.url ?? '') || sentKey !== null || model !== (saved.model ?? '')
    || daily !== String(saved.daily_documents) || timeout !== String(saved.timeout)

  async function run(kind: 'find' | 'save' | 'test', action: () => Promise<string>) {
    setBusy(kind); setError(''); setDone('')
    try { setDone(await action()) } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy('') }
  }

  function received(data: AiSettingsView, note: string): string {
    cache.setQueryData(KEY, data)
    void cache.invalidateQueries({ queryKey: STATUS_KEY })
    setKey(''); setDropKey(false)
    return note
  }

  const find = () => run('find', async () => {
    const { names } = await aiSettingsApi.models(url.trim(), sentKey)
    setModels(names)
    if (!names.length) return m.noModel
    // Local servers name "tiny" what they list as "tiny:latest".
    if (!names.includes(model)) setModel(names.find(name => name === `${model}:latest`) ?? (names.length === 1 ? names[0] ?? '' : ''))
    return m.found(names.length, formatNumber(names.length))
  })

  return <form className="space-y-4" onSubmit={event => {
    event.preventDefault()
    void run('save', async () => received(await aiSettingsApi.save({ url: url.trim(), key: sentKey, model: model.trim(),
      daily_documents: Number(daily), timeout: Number(timeout) }), m.saved))
  }}>
    {saved.source === 'server' && <p className="text-sm">{m.fromServer}</p>}
    <fieldset className="space-y-4" disabled={busy !== ''}>
      <label className="block space-y-1">
        <span className="block">{m.address}</span>
        <input className={INPUT} type="url" required maxLength={2000} autoComplete="off" spellCheck={false}
          value={url} onChange={event => { setUrl(event.target.value); setModels([]); setDone('') }} />
        <span className="block text-sm text-muted-foreground">{fillIn(m.addressHelp, { example: EXAMPLE })}</span>
      </label>
      <label className="block space-y-1">
        <span className="block">{m.key}</span>
        <input className={INPUT} type="password" maxLength={1000} autoComplete="new-password" disabled={dropKey}
          value={key} onChange={event => { setKey(event.target.value); setDone('') }} />
        <span className="block text-sm text-muted-foreground">{saved.has_key ? m.keyKept : m.keyHelp}</span>
      </label>
      {saved.has_key && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={dropKey}
        onChange={event => { setDropKey(event.target.checked); setKey(''); setDone('') }} />{m.dropKey}</label>}
      <div className="flex flex-wrap items-end gap-2">
        <label className="block min-w-0 flex-1 basis-60 space-y-1">
          <span className="block">{m.model}</span>
          {models.length > 0
            ? <select className={INPUT} required value={model} onChange={event => setModel(event.target.value)}>
              <option value="">{m.chooseModel}</option>
              {models.map(name => <option key={name}>{name}</option>)}
            </select>
            : <input className={INPUT} required maxLength={200} autoComplete="off" spellCheck={false}
              value={model} onChange={event => { setModel(event.target.value); setDone('') }} />}
        </label>
        <Button type="button" variant="outline" className="h-10" disabled={!url.trim()} onClick={() => void find()}>
          {busy === 'find' ? m.finding : m.find}</Button>
      </div>
      <details className="rounded-md border p-3">
        <summary className="cursor-pointer">{m.advanced}</summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <label className="block space-y-1 text-sm"><span className="block">{m.daily}</span>
            <input className={INPUT} type="number" required min={1} max={100000} value={daily}
              onChange={event => { setDaily(event.target.value); setDone('') }} />
            <span className="block text-muted-foreground">{m.dailyHelp}</span></label>
          <label className="block space-y-1 text-sm"><span className="block">{m.timeout}</span>
            <input className={INPUT} type="number" required min={5} max={900} value={timeout}
              onChange={event => { setTimeout(event.target.value); setDone('') }} />
            <span className="block text-muted-foreground">{m.timeoutHelp}</span></label>
        </div>
      </details>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!dirty}>{m.save}</Button>
        {saved.source !== 'none' && <Button type="button" variant="outline" disabled={dirty}
          onClick={() => void run('test', async () => {
            const { seconds } = await aiSettingsApi.test()
            void cache.invalidateQueries({ queryKey: STATUS_KEY })
            return fillIn(m.tested, { seconds: formatNumber(seconds) })
          })}>{m.test}</Button>}
        {saved.source === 'saved' && <Button type="button" variant="outline"
          onClick={() => void run('save', async () => received(await aiSettingsApi.remove(), m.removed))}>{m.remove}</Button>}
      </div>
    </fieldset>
    {(done || busy === 'test') && <p role="status">{busy === 'test' ? m.testing : done}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </form>
}
