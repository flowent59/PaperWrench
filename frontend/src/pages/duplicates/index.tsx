/** Probable duplicates: search, review groups, then keep one copy of those that are. */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'

import { duplicatesApi } from '@/api/client'
import type { DuplicateSearch } from '@/api/types'
import { useFieldOptions } from '@/components/scans/fields'
import { Pager } from '@/components/scans/pager'
import { useScan } from '@/components/scans/use-scan'
import { Button } from '@/components/ui/button'
import { Choice } from '@/components/ui/choice'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { Comparison } from './comparison'
import { CriteriaForm } from './criteria'
import { defaultSearch } from './model'

const STATES = ['todo', 'duplicates', 'not_duplicates', 'all'] as const
type State = (typeof STATES)[number]

function Groups({ scanId }: { scanId: string }) {
  const m = messages.duplicates
  const [state, setState] = React.useState<State>('todo')
  const [page, setPage] = React.useState(1)
  const [selected, setSelected] = React.useState<string | null>(null)
  const [noted, setNoted] = React.useState(false)
  const groups = useQuery({
    queryKey: ['duplicate-groups', scanId, state, page],
    queryFn: () => duplicatesApi.groups(scanId, state, page),
    placeholderData: previous => previous,
  })
  const data = groups.data
  // A decision can empty the last page of the current list.
  if (data && page > Math.max(1, data.page_count)) setPage(Math.max(1, data.page_count))
  if (groups.isError) return <p role="alert">{errorMessage(groups.error)}</p>
  if (!data) return <p>{messages.scans.loading}</p>
  const { counts } = data
  const all = Object.values(counts).reduce((sum, count) => sum + count, 0)
  if (all === 0) return <p className="font-medium">✓ {m.noCandidates}</p>
  const totals: Record<State, number> = {
    todo: (counts.open ?? 0) + (counts.changed ?? 0),
    duplicates: counts.duplicates ?? 0, not_duplicates: counts.not_duplicates ?? 0, all,
  }

  // The next question comes up by itself.
  const current = selected ?? (state === 'todo' ? data.items.find(group => !group.oversized)?.key ?? null : null)
  const others = data.items.filter(group => group.key !== current)

  return <div className="space-y-5">
    <div className="flex flex-wrap gap-2" role="group" aria-label={m.show}>{STATES.map(item =>
      <Choice key={item} active={item === state} onClick={() => { setState(item); setPage(1); setSelected(null) }}>
        {m.states[item]} ({formatNumber(totals[item])})</Choice>)}</div>
    {noted && <p role="status" className="text-sm font-medium">{m.noted}</p>}
    {data.items.length === 0 && current === null && <p>{m.nothingHere}</p>}
    {current !== null && <Comparison key={current} scanId={scanId} groupKey={current}
      onDecided={(next, answered = false) => { setSelected(next ? null : current); setNoted(next && answered) }} />}
    {others.length > 0 && <section aria-label={m.others} className="space-y-3">
      {current !== null && <h2 className="text-lg font-semibold">{m.others}</h2>}
      <ul className="divide-y rounded-lg border bg-card">{others.map(group => {
        const title = group.titles.map(item => item ?? messages.scans.unavailable).join(' · ')
        return <li key={group.key} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
          <div className="min-w-0 flex-1 basis-60">
            <p className="break-words font-medium">{title}{group.size > group.titles.length && ' …'}</p>
            <p className="text-muted-foreground">{m.groupSize(group.size)}
              {group.review.state !== 'open' && `, ${m.reviewStates[group.review.state].toLocaleLowerCase()}`}</p>
            {group.review.state === 'duplicates' && group.size <= group.titles.length
              && group.titles.filter(item => item !== null).length < 2 && <p>{m.resolved}</p>}
            {group.oversized && <p>{m.tooLarge}</p>}
          </div>
          {!group.oversized && <Button variant="outline" size="sm" aria-label={fillIn(m.lookLabel, { title })}
            onClick={() => { setNoted(false); setSelected(group.key) }}>{m.look}</Button>}
        </li>
      })}</ul>
    </section>}
    <Pager page={page} pages={data.page_count} onChange={next => { setPage(next); setSelected(null) }} />
  </div>
}

export function DuplicatesPage() {
  const m = messages.duplicates
  const queryClient = useQueryClient()
  const options = useFieldOptions()
  const control = useScan('duplicates', 0)
  const { scan } = control
  const stored = useQuery({
    queryKey: ['duplicate-search', scan?.id],
    queryFn: () => duplicatesApi.search(scan?.id as string),
    enabled: scan !== null,
  })
  const ready = control.scan ? !stored.isPending : control.loaded

  async function start(search: DuplicateSearch) {
    const created = await duplicatesApi.start(search)
    queryClient.setQueryData(['duplicate-search', created.id], search)
    return created
  }

  return <div className="mx-auto max-w-6xl space-y-6">
    <div>
      <h1 className="text-2xl font-semibold">{m.title}</h1>
      <p className="text-sm text-muted-foreground">{m.subtitle}</p>
    </div>
    {options.error !== null && <p role="alert">{errorMessage(options.error)}</p>}
    {!ready && (control.error
      ? <p role="alert">{errorMessage(control.error)}</p> : <p>{messages.scans.loading}</p>)}
    {ready && options.fields.length > 0 && <CriteriaForm initial={stored.data ?? defaultSearch(options.fields)} options={options}
      control={control} onStart={start} />}
    {scan?.status === 'complete' && <Groups key={scan.id} scanId={scan.id} />}
  </div>
}
