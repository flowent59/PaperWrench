/** Every schedule: next run, failures to look at, past runs. */

import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'

import { rulesApi, schedulesApi } from '@/api/client'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatDateTime } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { recurrenceText } from './recurrence'
import { TriggerAddress } from './trigger'

export function SchedulesPage() {
  const m = messages.schedules
  const cache = useQueryClient()
  const [selected, setSelected] = useState<number | null>(null)
  const [before, setBefore] = useState<number | undefined>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const schedules = useQuery({ queryKey: ['schedules'], queryFn: schedulesApi.list, refetchInterval: 5000 })
  const options = useQuery({ queryKey: ['schedule-options'], queryFn: schedulesApi.options })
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
      <p>{recurrenceText(item.recurrence)}</p>
      {item.enabled && item.autonomous && <p>{m.autonomousActive}</p>}
      {item.enabled && item.next_run_at && <p>{m.next}: {formatDateTime(item.next_run_at)}</p>}
      {item.notification && <div role="alert" className="rounded border border-destructive p-2">
        <p>{m.failure} ({item.notification})</p>
        <Button disabled={busy} variant="outline" onClick={() => void action(item.id, 'acknowledge')}>{m.dismiss}</Button>
      </div>}
      <div className="flex gap-2">
        <Button disabled={busy || !item.enabled} variant="outline"
          onClick={() => void action(item.id, 'disable')}>{m.disable}</Button>
        <Button variant="outline" onClick={() => { setSelected(item.id); setBefore(undefined) }}>{m.history}</Button>
      </div>
      {(options.data?.triggers_available || item.trigger_created_at) && <TriggerAddress schedule={item} />}
      {selected === item.id && <div>
        {runs.isError && <p role="alert">{errorMessage(runs.error)}</p>}
        {runs.data?.length === 0 && <p>{m.noRuns}</p>}
        <ol className="space-y-2">{runs.data?.map((run) => <li key={run.id}>
          {formatDateTime(run.scheduled_for)} · {status(run.status)}
          {typeof run.document_id === 'number' && <> · <Link className="text-primary underline"
            to={`/documents/${run.document_id}`}>{fillIn(m.document, { id: String(run.document_id) })}</Link></>}
          {run.attempts > 1 && <span> · {fillIn(m.attempt, { count: String(run.attempts) })}</span>}
          {run.retry_at && <span> · {fillIn(m.retryAt, { date: formatDateTime(run.retry_at) })}</span>}
          {run.error_code && <span> ({run.error_code})</span>}
          {run.job_id !== null && <Link className="ml-2 text-primary underline" to={`/jobs/${run.job_id}`}>{m.openJob}</Link>}
        </li>)}</ol>
        {runs.data?.length === 50 && <Button variant="outline"
          onClick={() => setBefore(runs.data?.at(-1)?.id)}>{m.older}</Button>}
      </div>}
    </div>)}
  </div>
}
