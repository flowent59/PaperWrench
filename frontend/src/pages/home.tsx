/** What deserves a look, gathered from every check, and the way back from the last change. */

import { useQueries, useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { Link } from 'react-router'

import {
  duplicatesApi, expectationsApi, filtersApi, jobsApi, rulesApi, scansApi, schedulesApi, schemasApi,
} from '@/api/client'
import { useCustomFields } from '@/api/queries'
import type { FilterSet } from '@/api/types'
import { useFieldOptions } from '@/components/scans/fields'
import { buttonVariants } from '@/components/ui/button'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { JobEntry } from '@/pages/jobs'
import { exactQueryHref } from '@/pages/quality/navigation'

const EVERY = { staleTime: 60_000, retry: false } as const
const UNFILED: FilterSet = { root: { kind: 'group', operator: 'and', children: ['document_type', 'correspondent'].map(name => ({
  kind: 'condition', field: { source: 'core', name }, operator: 'is_missing', value: null })) } }

function Line({ to, action, children }: { to: string; action: string; children: ReactNode }) {
  return <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
    <span className="min-w-0 flex-1 basis-60 break-words">{children}</span>
    <Link className={buttonVariants({ variant: 'outline', size: 'sm' })} to={to}>{action}</Link></li>
}

/** Reads the last results only: opening the home page never starts a check. */
export function Attention() {
  const m = messages.dashboard
  const schemas = useQuery({ queryKey: ['schemas'], queryFn: schemasApi.list, ...EVERY })
  const scans = useQueries({ queries: (schemas.data ?? []).map(item => ({ queryKey: ['scan', 'schema', item.id],
    queryFn: () => scansApi.latest('schema', item.id), ...EVERY })) })
  const duplicates = useQuery({ queryKey: ['scan', 'duplicates', 0], queryFn: () => scansApi.latest('duplicates', 0), ...EVERY })
  const alike = duplicates.data?.status === 'complete' ? duplicates.data.id : null
  const groups = useQuery({ queryKey: ['duplicate-groups', alike, 'todo', 1],
    queryFn: () => duplicatesApi.groups(alike as string, 'todo', 1), enabled: alike !== null, ...EVERY })
  const expected = useQuery({ queryKey: ['expectations'], queryFn: expectationsApi.list, ...EVERY })
  const arrivals = useQueries({ queries: (expected.data ?? []).map(item => ({ queryKey: ['home-coverage', item.id],
    queryFn: async () => (await scansApi.latest('expectation', item.id))?.status === 'complete'
      ? (await expectationsApi.coverage(item.id, 1)).totals.missing : 0, ...EVERY })) })
  const unfiled = useQuery({ queryKey: ['filters', 'count', UNFILED, null], queryFn: () => filtersApi.count(UNFILED, null), ...EVERY })
  const schedules = useQuery({ queryKey: ['schedules'], queryFn: schedulesApi.list, ...EVERY })
  const rules = useQuery({ queryKey: ['saved-rules'], queryFn: rulesApi.list, ...EVERY })

  const similar = (groups.data?.counts.open ?? 0) + (groups.data?.counts.changed ?? 0)
  const lines = [
    ...(schedules.data ?? []).filter(item => item.notification || item.status === 'needs_approval').map(item =>
      <Line key={`rule-${item.id}`} to={`/rules?rule=${item.rule_id}`} action={m.look}>{fillIn(m.automationStopped, {
        name: rules.data?.find(rule => rule.id === item.rule_id)?.name ?? '' })}</Line>),
    ...(schemas.data ?? []).flatMap((item, index) => {
      const scan = scans[index]?.data
      const count = scan?.status === 'complete' ? scan.summary.documents ?? 0 : 0
      return count === 0 ? [] : [<Line key={`schema-${item.id}`} to="/quality" action={m.complete}>
        {m.toComplete(count, formatNumber(count), item.name)}</Line>]
    }),
    ...(similar === 0 ? [] : [<Line key="alike" to="/duplicates" action={m.compare}>
      {m.alike(similar, formatNumber(similar))}</Line>]),
    ...(expected.data ?? []).flatMap((item, index) => {
      const count = arrivals[index]?.data ?? 0
      return count === 0 ? [] : [<Line key={`expected-${item.id}`} to="/expectations" action={m.look}>
        {m.notArrived(count, formatNumber(count), item.name)}</Line>]
    }),
    ...(unfiled.data?.count ? [<Line key="unfiled" to={exactQueryHref({ filters: UNFILED })} action={m.look}>
      {m.unfiled(unfiled.data.count, formatNumber(unfiled.data.count))}</Line>] : []),
  ]
  const waiting = [schemas, duplicates, expected, unfiled, schedules, ...scans, ...arrivals].some(item => item.isLoading)
  return <section aria-label={m.attention} className="space-y-3">
    <h2 className="text-lg font-semibold">{m.attention}</h2>
    {lines.length > 0 ? <ul className="divide-y rounded-lg border bg-card shadow-sm">{lines}</ul>
      : <p role="status" className="text-sm text-muted-foreground">{waiting ? messages.scans.loading : m.allGood}</p>}
  </section>
}

export function LastChange() {
  const m = messages.dashboard
  const options = useFieldOptions()
  const fields = useCustomFields().data ?? []
  const jobs = useQuery({ queryKey: ['jobs', 'all', 'all', 1], queryFn: () => jobsApi.list(1, 'all', 'all'), ...EVERY })
  const last = jobs.data?.items[0]
  if (!last) return null
  return <section aria-label={m.lastChange} className="space-y-3">
    <h2 className="text-lg font-semibold">{m.lastChange}</h2>
    <ul className="rounded-lg border bg-card shadow-sm"><JobEntry job={last} options={options} fields={fields} /></ul>
  </section>
}
