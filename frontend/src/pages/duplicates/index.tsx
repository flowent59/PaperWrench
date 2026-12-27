/** Probable duplicates: search, review groups, record decisions. Never writes to Paperless. */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'

import { duplicatesApi } from '@/api/client'
import type { DuplicateSearch } from '@/api/types'
import { useFieldOptions } from '@/components/scans/fields'
import { Pager } from '@/components/scans/pager'
import { inputClass } from '@/components/scans/styles'
import { useScan } from '@/components/scans/use-scan'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { errorMessage } from '@/i18n/errors'
import { formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { Comparison } from './comparison'
import { CriteriaForm } from './criteria'
import { DEFAULT_SEARCH } from './model'

const STATES = ['todo', 'duplicates', 'not_duplicates', 'all'] as const
type State = (typeof STATES)[number]

function Groups({ scanId }: { scanId: string }) {
  const m = messages.duplicates
  const [state, setState] = React.useState<State>('todo')
  const [page, setPage] = React.useState(1)
  const [selected, setSelected] = React.useState<string | null>(null)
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
  if (all === 0) return <p>{m.noCandidates}</p>
  const totals: Record<State, number> = {
    todo: (counts.open ?? 0) + (counts.changed ?? 0),
    duplicates: counts.duplicates ?? 0, not_duplicates: counts.not_duplicates ?? 0, all,
  }

  return <>
    <Card><CardContent className="space-y-4 pt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{m.groups}</h2>
        <label className="flex items-center gap-2 text-sm">{m.show}
          <select className={inputClass} value={state} onChange={event => {
            setState(event.target.value as State); setPage(1); setSelected(null)
          }}>{STATES.map(item => <option key={item} value={item}>
            {m.states[item]} ({formatNumber(totals[item])})</option>)}</select>
        </label>
      </div>
      {data.items.length === 0 && <p className="text-sm">{m.nothingHere}</p>}
      <ul className="space-y-2">{data.items.map(group => <li key={group.key}
        className="flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm">
        <div className="min-w-0 flex-1 basis-60">
          <p className="font-medium">{m.groupSize(group.size)}</p>
          <p className="break-words text-muted-foreground">
            {group.titles.map(title => title ?? messages.scans.unavailable).join(' · ')}
            {group.size > group.titles.length && ' …'}</p>
          {group.oversized && <p>{m.tooLarge}</p>}
        </div>
        <Badge variant={group.review.state === 'changed' ? 'warning' : 'outline'}>
          {m.reviewStates[group.review.state]}</Badge>
        {!group.oversized && <Button variant="outline" aria-pressed={selected === group.key}
          aria-label={`${m.compare} ${group.titles[0] ?? messages.scans.unavailable}`}
          onClick={() => setSelected(group.key)}>{m.compare}</Button>}
      </li>)}</ul>
      <Pager page={page} pages={data.page_count} onChange={next => { setPage(next); setSelected(null) }} />
    </CardContent></Card>
    {selected !== null && <Comparison key={selected} scanId={scanId} groupKey={selected}
      onClose={() => setSelected(null)} />}
  </>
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

  return <div className="space-y-6 p-6">
    <div>
      <h1 className="text-2xl font-semibold">{m.title}</h1>
      <p className="text-sm text-muted-foreground">{m.subtitle}</p>
    </div>
    {options.error !== null && <p role="alert">{errorMessage(options.error)}</p>}
    {!ready && (control.error
      ? <p role="alert">{errorMessage(control.error)}</p> : <p>{messages.scans.loading}</p>)}
    {ready && <CriteriaForm initial={stored.data ?? DEFAULT_SEARCH} options={options}
      control={control} onStart={start} />}
    {scan?.status === 'complete' && <Groups key={scan.id} scanId={scan.id} />}
  </div>
}
