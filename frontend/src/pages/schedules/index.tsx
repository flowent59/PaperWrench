/** Every schedule: next run, failures to look at, past runs. */

import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'

import { rulesApi, schedulesApi } from '@/api/client'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { formatDateTime } from '@/i18n/format'
import { messages } from '@/i18n/messages'

export function SchedulesPage() {
  const m = messages.schedules
  const cache = useQueryClient()
  const [selected, setSelected] = useState<number | null>(null)
  const [before, setBefore] = useState<number | undefined>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const schedules = useQuery({ queryKey: ['schedules'], queryFn: schedulesApi.list, refetchInterval: 5000 })
  const rules = useQuery({ queryKey: ['saved-rules'], queryFn: rulesApi.list })
  const runs = useQuery({ queryKey: ['schedule-runs', selected, before], enabled: selected !== null,
    queryFn: () => schedulesApi.runs(selected!, before), refetchInterval: 5000 })
  const status = (value: string) => m.statuses[value as keyof typeof m.statuses] ?? value
  async function action(id: number, kind: 'disable' | 'acknowledge') {
    setBusy(true); setError('')
    try {
      await schedulesApi[kind](id)
      await cache.invalidateQueries({ queryKey: ['schedules'] })
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }
  return <div className="mx-auto max-w-5xl space-y-4">
    <header className="space-y-1">
      <h1 className="text-2xl font-semibold">{m.title}</h1>
      <p className="text-sm text-muted-foreground">{m.help}</p>
      <p className="text-sm"><Link className="text-primary underline" to="/rules">{m.openRules}</Link></p>
    </header>
    {(error || schedules.isError) && <p role="alert">{error || errorMessage(schedules.error)}</p>}
    {schedules.data?.length === 0 && <p>{m.empty}</p>}
    {schedules.data?.map((item) => <div key={item.id} className="space-y-2 rounded border p-3">
      <p><Link className="text-primary underline" to={`/rules?rule=${item.rule_id}`}>
        {rules.data?.find((rule) => rule.id === item.rule_id)?.name ?? `${m.rule} #${item.rule_id}`}</Link>
        {' · '}{messages.rules.revision} {item.rule_revision} · {status(item.status)}</p>
      <p>{item.recurrence.frequency === 'daily' ? m.daily : m.weekly}
        {item.recurrence.frequency === 'weekly' ? ` (${Object.values(m.days)[item.recurrence.weekday]})` : ''}
        {' '}{String(item.recurrence.hour).padStart(2, '0')}:{String(item.recurrence.minute).padStart(2, '0')}
        {' '}{item.recurrence.timezone}</p>
      {item.enabled && item.autonomous && <p>{m.autonomousActive}</p>}
      {item.enabled && <p>{m.next}: {formatDateTime(item.next_run_at)}</p>}
      {item.notification && <div role="alert" className="rounded border border-destructive p-2">
        <p>{m.failure} ({item.notification})</p>
        <Button disabled={busy} variant="outline" onClick={() => void action(item.id, 'acknowledge')}>{m.dismiss}</Button>
      </div>}
      <div className="flex gap-2">
        <Button disabled={busy || !item.enabled} variant="outline"
          onClick={() => void action(item.id, 'disable')}>{m.disable}</Button>
        <Button variant="outline" onClick={() => { setSelected(item.id); setBefore(undefined) }}>{m.history}</Button>
      </div>
      {selected === item.id && <div>
        {runs.isError && <p role="alert">{errorMessage(runs.error)}</p>}
        {runs.data?.length === 0 && <p>{m.noRuns}</p>}
        <ol className="space-y-2">{runs.data?.map((run) => <li key={run.id}>
          {formatDateTime(run.scheduled_for)} · {status(run.status)}
          {run.error_code && <span> ({run.error_code})</span>}
          {run.job_id !== null && <Link className="ml-2 text-primary underline" to={`/jobs/${run.job_id}`}>{m.openJob}</Link>}
        </li>)}</ol>
        {runs.data?.length === 50 && <Button variant="outline"
          onClick={() => setBefore(runs.data?.at(-1)?.id)}>{m.older}</Button>}
      </div>}
    </div>)}
  </div>
}
