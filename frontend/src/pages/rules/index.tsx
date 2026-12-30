/** Everything PaperWrench does on its own, and how to add to it. */

import { useQuery } from '@tanstack/react-query'
import * as React from 'react'
import { useLocation, useSearchParams } from 'react-router'

import { rulesApi, schedulesApi } from '@/api/client'
import type { SavedRule } from '@/api/types'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { messages } from '@/i18n/messages'

import { AutomationEditor, type Preset } from './editor'
import { Automation } from './item'

interface Editing { rule: SavedRule | null; preset?: Preset | undefined; tryNow?: boolean }

export function RulesPage() {
  const m = messages.automate
  const location = useLocation()
  const [params] = useSearchParams()
  const preset = location.state as Preset | null
  const rules = useQuery({ queryKey: ['saved-rules'], queryFn: rulesApi.list })
  const schedules = useQuery({ queryKey: ['schedules'], queryFn: schedulesApi.list, refetchInterval: 5000 })
  const [editing, setEditing] = React.useState<Editing | null>(() => preset?.operations && !params.has('rule') ? { rule: null, preset } : null)
  const scheduleOf = (rule: SavedRule | null) => schedules.data?.find(item => item.rule_id === rule?.id)
  const wanted = Number(params.get('rule'))
  // Changes prepared on another page for an automation that exists.
  const updated = rules.data?.find(item => item.id === wanted)
  const [opened, setOpened] = React.useState(false)
  if (!opened && preset?.operations && updated && schedules.data) {
    setOpened(true); setEditing({ rule: updated, preset })
  }
  const list = [...rules.data ?? []].sort((a, b) => Number(b.id === wanted) - Number(a.id === wanted))

  return <div className="mx-auto max-w-7xl space-y-6">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">{m.title}</h1>
        <p className="text-sm text-muted-foreground">{m.subtitle}</p>
      </div>
      {editing === null && <Button onClick={() => setEditing({ rule: null })}>{m.new}</Button>}
    </div>
    {(rules.error ?? schedules.error) && <p role="alert">{errorMessage(rules.error ?? schedules.error)}</p>}
    {editing ? <AutomationEditor rule={editing.rule} schedule={scheduleOf(editing.rule)}
      preset={editing.preset} tryNow={editing.tryNow ?? false} onDone={() => setEditing(null)} />
      : <section aria-label={m.list} className="space-y-3">
        <h2 className="text-lg font-semibold">{m.list}</h2>
        {rules.isPending && <p role="status">{messages.scans.loading}</p>}
        {rules.data?.length === 0 && <p>{m.empty}</p>}
        <ul className="space-y-3">{list.map(rule => <Automation key={rule.id} rule={rule} schedule={scheduleOf(rule)}
          highlighted={rule.id === wanted} onChange={() => setEditing({ rule })}
          onActivate={() => setEditing({ rule, tryNow: true })} />)}</ul>
      </section>}
  </div>
}
