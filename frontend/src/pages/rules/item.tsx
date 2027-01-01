/** One automation: what it does, when, and its switch. */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'
import { Link } from 'react-router'

import { rulesApi, schedulesApi } from '@/api/client'
import { useCustomFields } from '@/api/queries'
import type { RuleSchedule, SavedRule } from '@/api/types'
import { PaperlessLink } from '@/components/documents/paperless-link'
import { useFieldOptions } from '@/components/scans/fields'
import { Button } from '@/components/ui/button'
import { errorCodeMessage, errorMessage } from '@/i18n/errors'
import { fillIn, formatDateTime, labelled } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { cn } from '@/lib/utils'
import { ApplyChanges } from '@/pages/modify/apply'
import { recurrenceText } from '@/pages/schedules/recurrence'
import { TriggerAddress } from '@/pages/schedules/trigger'

function reasonFor(code: string): string {
  const known: Record<string, string> = messages.automate.reasons
  return known[code] ?? errorCodeMessage(code)
}

function Runs({ schedule }: { schedule: RuleSchedule }) {
  const m = messages.automate
  const [before, setBefore] = React.useState<number | undefined>()
  const runs = useQuery({ queryKey: ['schedule-runs', schedule.id, before],
    queryFn: () => schedulesApi.runs(schedule.id, before), refetchInterval: 5000 })
  const status = (value: string) => messages.schedules.statuses[value as keyof typeof messages.schedules.statuses] ?? value
  if (runs.isError) return <p role="alert">{errorMessage(runs.error)}</p>
  if (runs.data?.length === 0) return <p>{m.noRuns}</p>
  return <div className="space-y-2">
    <ol className="divide-y">{runs.data?.map(run => <li key={run.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2">
      <span>{formatDateTime(run.scheduled_for)}</span>
      <strong className="font-medium">{status(run.status)}</strong>
      {run.error_code && <span>{reasonFor(run.error_code)}</span>}
      {run.attempts > 1 && <span>{fillIn(messages.schedules.attempt, { count: String(run.attempts) })}</span>}
      {run.retry_at && <span>{fillIn(messages.schedules.retryAt, { date: formatDateTime(run.retry_at) })}</span>}
      {run.document_id !== null && <Link className="text-primary underline" to={`/documents/${run.document_id}`}>{m.theDocument}</Link>}
      {run.document_id !== null && <PaperlessLink documentId={run.document_id} title={null} />}
      {run.job_id !== null && <Link className="text-primary underline" to={`/jobs/${run.job_id}`}>{m.seeRun}</Link>}
    </li>)}</ol>
    {runs.data?.length === 50 && <Button variant="outline" size="sm" onClick={() => setBefore(runs.data?.at(-1)?.id)}>{m.older}</Button>}
  </div>
}

function Versions({ rule }: { rule: SavedRule }) {
  const revisions = useQuery({ queryKey: ['rule-revisions', rule.id, rule.revision], queryFn: () => rulesApi.revisions(rule.id) })
  if (revisions.isError) return <p role="alert">{errorMessage(revisions.error)}</p>
  return <ol className="space-y-1">{revisions.data?.map(item =>
    <li key={item.revision}>{labelled(formatDateTime(item.created_at), item.name)}</li>)}</ol>
}

function Later({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false)
  return <details className="text-sm" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-muted-foreground focus-ring">{title}</summary>
    {open && <div className="pt-2">{children}</div>}
  </details>
}

export function Automation({ rule, schedule, highlighted, onChange, onActivate }: {
  rule: SavedRule; schedule: RuleSchedule | undefined; highlighted: boolean
  onChange: () => void; onActivate: () => void
}) {
  const m = messages.automate
  const cache = useQueryClient()
  const options = useFieldOptions()
  const fields = useCustomFields().data ?? []
  const [running, setRunning] = React.useState(false)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const on = schedule?.enabled === true

  async function run(action: () => Promise<unknown>) {
    setBusy(true); setError('')
    try {
      await action()
      await Promise.all(['schedules', 'saved-rules'].map(name => cache.invalidateQueries({ queryKey: [name] })))
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }

  return <li className={cn('space-y-3 rounded-lg border bg-card p-4 shadow-sm sm:p-5', highlighted && 'border-primary')}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1 basis-72">
        <h3 className="break-words font-semibold">{rule.name}</h3>
        {rule.description && <p className="break-words text-sm">{rule.description}</p>}
        <p className="text-sm text-muted-foreground">{!schedule ? m.never : <>{recurrenceText(schedule.recurrence)}.{' '}
          {on && schedule.next_run_at && fillIn(m.next, { date: formatDateTime(schedule.next_run_at) })}
          {on && !schedule.autonomous && ` ${m.session}`}
          {!on && schedule.status === 'needs_approval' && m.needsApproval}</>}</p>
      </div>
      <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-medium">
        <input type="checkbox" role="switch" className="h-5 w-5" checked={on} disabled={busy}
          aria-label={fillIn(m.toggle, { name: rule.name })} onChange={() => {
            if (on && schedule) void run(() => schedulesApi.disable(schedule.id))
            else onActivate()
          }} />{on ? m.active : m.stopped}</label>
    </div>
    {schedule?.notification && <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-amber-600 p-3 text-sm">
      <p className="min-w-0 flex-1">{fillIn(m.attention, { reason: reasonFor(schedule.notification) })}</p>
      <Button size="sm" variant="outline" disabled={busy}
        onClick={() => void run(() => schedulesApi.acknowledge(schedule.id))}>{m.seen}</Button></div>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" aria-label={labelled(m.change, rule.name)} onClick={onChange}>{m.change}</Button>
      <Button size="sm" variant="outline" aria-expanded={running} aria-label={labelled(m.runNow, rule.name)}
        onClick={() => setRunning(!running)}>{m.runNow}</Button>
      <Button size="sm" variant="ghost" disabled={busy} aria-label={labelled(m.delete, rule.name)} onClick={() => {
        if (window.confirm(m.deleteConfirm)) void run(() => rulesApi.remove(rule.id))
      }}>{m.delete}</Button>
    </div>
    {running && <div className="rounded-lg bg-muted/60 p-4">
      <ApplyChanges key={rule.revision} transformation={null} ruleId={rule.id} options={options} fields={fields}
        sample={<p className="text-sm">{m.runHelp}</p>} onApplied={() => {}} /></div>}
    {schedule && (schedule.recurrence.frequency === 'trigger' || schedule.trigger_created_at)
      && <TriggerAddress schedule={schedule} />}
    {schedule && <Later title={m.past}><Runs schedule={schedule} /></Later>}
    {rule.revision > 1 && <Later title={m.versions}><Versions rule={rule} /></Later>}
  </li>
}
