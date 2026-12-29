/** Saved rules: review and run, schedule, rename, delete. The assistant writes them. */

import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router'

import { rulesApi } from '@/api/client'
import type { SavedRule, TransformationTarget } from '@/api/types'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { formatDateTime } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { DryRun } from '@/pages/transformations/dry-run'

const INPUT = 'h-9 rounded-md border border-input bg-background px-2 text-sm'
const LINK = 'text-primary underline focus-ring rounded'

/** What the assistant needs to open on this rule. */
function assistantState(rule: SavedRule) {
  const { target, operations } = rule.definition
  const targets: TransformationTarget | undefined = target.kind === 'filter'
    ? { source: 'dataset', query: target.query } : undefined
  return { targets, operations, rule }
}

function RuleDetail({ rule, onClose }: { rule: SavedRule; onClose: () => void }) {
  const m = messages.rules
  const cache = useQueryClient()
  const [name, setName] = useState(rule.name)
  const [description, setDescription] = useState(rule.description ?? '')
  const [history, setHistory] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const revisions = useQuery({
    queryKey: ['rule-revisions', rule.id, rule.revision],
    queryFn: () => rulesApi.revisions(rule.id),
    enabled: history,
  })

  async function run(action: () => unknown) {
    setBusy(true)
    setError('')
    try {
      await action()
      await cache.invalidateQueries({ queryKey: ['saved-rules'] })
    } catch (cause) { setError(errorMessage(cause, m.error)) }
    finally { setBusy(false) }
  }

  return <section className="space-y-4 rounded-lg border p-4" aria-label={rule.name}>
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="text-lg font-semibold">{rule.name}</h2>
      <span className="text-sm text-muted-foreground">{m.revision} {rule.revision}</span>
      <Button variant="outline" onClick={() => setHistory(!history)}>{m.history}</Button>
      <Button variant="outline" onClick={onClose}>{m.close}</Button>
    </div>
    <div className="flex flex-wrap items-end gap-2">
      <label className="text-sm">{m.name}<input className={`${INPUT} ml-2`} value={name}
        onChange={(event) => setName(event.target.value)} /></label>
      <label className="text-sm">{m.description}<input className={`${INPUT} ml-2`} value={description}
        onChange={(event) => setDescription(event.target.value)} /></label>
      <Button variant="outline" disabled={busy || !name.trim()}
        onClick={() => void run(() => rulesApi.update(rule.id, {
          name, description, definition: rule.definition, expected_revision: rule.revision,
        }))}>{m.rename}</Button>
      <Button variant="outline" disabled={busy} onClick={() => {
        if (window.confirm(m.deleteConfirm)) void run(async () => { await rulesApi.remove(rule.id); onClose() })
      }}>{m.delete}</Button>
    </div>
    <p className="text-sm"><Link className={LINK} to="/transformations" state={assistantState(rule)}>{m.modify}</Link></p>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {history && revisions.isError && <p role="alert">{errorMessage(revisions.error)}</p>}
    {history && <ol className="list-inside list-disc text-sm">{revisions.data?.map((item) =>
      <li key={item.revision}>{m.revision} {item.revision} · {item.name} · {formatDateTime(item.created_at)}</li>)}</ol>}
    <h3 className="font-medium">{m.run}</h3>
    <DryRun key={rule.revision} ruleId={rule.id} />
  </section>
}

export function RulesPage() {
  const m = messages.rules
  const [params, setParams] = useSearchParams()
  const rules = useQuery({ queryKey: ['saved-rules'], queryFn: rulesApi.list })
  const selected = rules.data?.find((rule) => String(rule.id) === params.get('rule'))
  const close = () => setParams({}, { replace: true })

  return <div className="mx-auto max-w-5xl space-y-6">
    <header className="space-y-1">
      <h1 className="text-2xl font-semibold">{m.title}</h1>
      <p className="text-sm text-muted-foreground">{m.help}</p>
      <p className="flex flex-wrap gap-4 text-sm">
        <Link className={LINK} to="/transformations">{m.create}</Link>
        <Link className={LINK} to="/schedules">{messages.jobs.openSchedules}</Link>
      </p>
    </header>
    {rules.isPending && <p role="status">{m.loading}</p>}
    {rules.isError && <p role="alert">{errorMessage(rules.error, m.error)}</p>}
    {rules.data?.length === 0 && <p className="text-sm text-muted-foreground">{m.empty}</p>}
    <ul className="space-y-2">{rules.data?.map((rule) => <li key={rule.id}
      className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 ${rule.id === selected?.id ? 'border-primary bg-primary/10' : ''}`}>
      <div className="min-w-0">
        <p className="break-words font-medium">{rule.name}</p>
        {rule.description && <p className="break-words text-sm text-muted-foreground">{rule.description}</p>}
      </div>
      <Button size="sm" variant="outline" aria-pressed={rule.id === selected?.id} aria-label={`${m.open} ${rule.name}`}
        onClick={() => setParams({ rule: String(rule.id) })}>{m.open}</Button>
    </li>)}</ul>
    {selected && <RuleDetail key={`${selected.id}-${selected.revision}`} rule={selected} onClose={close} />}
  </div>
}
