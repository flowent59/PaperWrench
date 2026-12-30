/** Database size, history retention and backups. */

import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { ApiError, maintenanceApi } from '@/api/client'
import type { StorageView } from '@/api/types'
import { Button } from '@/components/ui/button'
import { errorCodeMessage, errorMessage } from '@/i18n/errors'
import { fillIn, formatBytes, formatDateTime, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'

const m = messages.storage
const DURATIONS = [90, 180, 365, 730, 1825]
const storageKey = ['maintenance'] as const

export function StorageSettings() {
  const storage = useQuery({ queryKey: storageKey, queryFn: maintenanceApi.storage })
  const view = storage.data
  return <section className="space-y-4 rounded-lg border p-4 md:col-span-2" aria-label={m.title}>
    <h2 className="text-lg font-semibold">{m.title}</h2>
    {storage.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(storage.error)}</p>}
    {view && <>
      <p>{fillIn(m.size, { size: formatBytes(view.database_bytes) })}
        {view.reusable_bytes > 0 && ` (${fillIn(m.reusable, { size: formatBytes(view.reusable_bytes) })})`}</p>
      <Retention days={view.retention_days} jobs={view.jobs} />
      <Backups backups={view.backups} />
    </>}
  </section>
}

function Retention({ days, jobs }: { days: number | null; jobs: number }) {
  const cache = useQueryClient()
  const [choice, setChoice] = useState<number | null>(days)
  /** Jobs the chosen duration removes, once counted. */
  const [affected, setAffected] = useState<number | null>(null)
  const [ack, setAck] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const durations = days === null || DURATIONS.includes(days)
    ? DURATIONS : [...DURATIONS, days].sort((a, b) => a - b)

  async function run(action: () => unknown) {
    setBusy(true); setError(''); setSaved(false)
    try { await action() } catch (cause) {
      const outdated = cause instanceof ApiError && cause.code === 'CONFLICT'
      setError(outdated ? m.changed : errorMessage(cause))
      if (outdated) { setAffected(null); setAck(false) }
    } finally { setBusy(false) }
  }

  async function save(next: number | null, expected: number) {
    await maintenanceApi.setRetention(next, expected)
    setAffected(null); setAck(false); setSaved(true)
    await cache.invalidateQueries({ queryKey: storageKey })
  }

  function choose(next: number | null) {
    setChoice(next); setAffected(null); setAck(false)
    void run(async () => {
      if (next === days) return
      // Keeping more never removes anything.
      if (next === null) await save(null, 0)
      else setAffected((await maintenanceApi.previewRetention(next)).jobs)
    })
  }

  function cancel() {
    setChoice(days); setAffected(null); setAck(false); setError('')
  }

  return <div className="space-y-2">
    <p>{fillIn(m.jobs, { count: formatNumber(jobs) })}</p>
    <label className="block space-y-1">
      <span className="block">{m.retention}</span>
      <select className="rounded-md border bg-background p-2" disabled={busy} value={choice ?? ''}
        onChange={(event) => choose(event.target.value ? Number(event.target.value) : null)}>
        <option value="">{m.forever}</option>
        {durations.map((value) => <option key={value} value={value}>
          {fillIn(m.days, { count: formatNumber(value) })}</option>)}
      </select>
    </label>
    <p className="text-sm text-muted-foreground">{m.scope}</p>
    {choice !== days && choice !== null && <div className="space-y-2 rounded-md border p-3">
      <p className="font-semibold">{m.warning}</p>
      {affected === null
        ? <Button type="button" variant="outline" disabled={busy} onClick={() => choose(choice)}>{messages.errors.retry}</Button>
        : <>
          <p>{fillIn(m.affected, { count: formatNumber(affected) })}</p>
          <p className="text-sm text-muted-foreground">{m.exceptions}</p>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={ack} onChange={(event) => setAck(event.target.checked)} />
            {m.acknowledge}
          </label>
          <Button type="button" disabled={busy || !ack}
            onClick={() => void run(() => save(choice, affected))}>{m.apply}</Button>
        </>}{' '}
      <Button type="button" variant="outline" disabled={busy} onClick={cancel}>{m.cancel}</Button>
    </div>}
    {saved && <p role="status">{m.saved}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </div>
}

function Backups({ backups }: { backups: StorageView['backups'] }) {
  const cache = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function create() {
    setBusy(true); setError('')
    try { await maintenanceApi.backup() } catch (cause) { setError(errorMessage(cause)) }
    finally {
      await cache.invalidateQueries({ queryKey: storageKey })
      setBusy(false)
    }
  }

  return <div className="space-y-2">
    <h3 className="font-semibold">{m.backups}</h3>
    {!backups.available ? <p>{m.unavailable}</p> : <>
      <p className="text-sm text-muted-foreground">{m.backupScope}</p>
      <p>{backups.interval_hours > 0
        ? fillIn(m.scheduled, { hours: formatNumber(backups.interval_hours), keep: formatNumber(backups.keep) })
        : m.unscheduled}</p>
      <Button type="button" variant="outline" disabled={busy} onClick={() => void create()}>
        {busy ? m.running : m.now}</Button>
      {(error || backups.last_error) && <p role="alert" className="text-sm text-destructive">
        {error || `${m.lastError} ${errorCodeMessage(backups.last_error!)}`}</p>}
      {backups.items.length === 0 ? <p>{m.none}</p> : <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead><tr>{[m.date, m.kind, m.weight, m.file].map((name) =>
            <th key={name} scope="col" className="p-2 font-medium">{name}</th>)}</tr></thead>
          <tbody>{backups.items.map((item) => <tr key={item.name} className="border-t">
            <td className="p-2">{formatDateTime(item.created_at)}</td>
            <td className="p-2">{m[item.kind]}</td>
            <td className="p-2">{formatBytes(item.bytes)}</td>
            <td className="p-2 font-mono text-xs">{item.name}</td>
          </tr>)}</tbody>
        </table>
      </div>}
    </>}
  </div>
}
