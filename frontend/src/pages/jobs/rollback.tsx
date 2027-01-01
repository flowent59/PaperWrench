/** Choose which documents of a finished change go back to what they were. */

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { jobsApi } from '@/api/client'
import { UndoJob } from '@/components/change/follow'
import { PaperlessLink } from '@/components/documents/paperless-link'
import { Pager } from '@/components/scans/pager'
import { inputClass } from '@/components/scans/styles'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'

const LIMIT = 500

export function UndoSome({ jobId, onDone }: { jobId: number; onDone: () => void }) {
  const m = messages.rollback
  const [selection, setSelection] = useState<Set<number>>(new Set())
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [state, setState] = useState('available')
  const candidates = useQuery({
    queryKey: ['rollback-candidates', jobId, page, search, state],
    queryFn: () => jobsApi.rollbackCandidates(jobId, page, search, state),
    retry: false, refetchInterval: 3000,
  })
  const items = candidates.data?.items ?? []
  const ids = [...selection].sort((a, b) => a - b)

  function change(edit: (next: Set<number>) => void) {
    const next = new Set(selection)
    edit(next)
    setSelection(next)
  }

  return <div className="space-y-3 text-sm">
    <p className="text-muted-foreground">{m.selectiveHelp}</p>
    <div className="flex flex-wrap gap-3">
      <label className="flex flex-wrap items-center gap-2">{m.search}<input type="search" className={inputClass} value={search}
        onChange={event => { setSearch(event.target.value); setPage(1) }} /></label>
      <label className="flex flex-wrap items-center gap-2">{m.filter}<select className={inputClass} value={state}
        onChange={event => { setState(event.target.value); setPage(1) }}>
        {Object.entries(m.states).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
    </div>
    {candidates.isError && <p role="alert">{errorMessage(candidates.error)}</p>}
    <ul className="divide-y rounded-lg border">{items.map(item => <li key={item.document_id}
      className="flex flex-wrap items-center justify-between gap-x-4">
      <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3 px-4 py-2">
        <input type="checkbox" className="h-5 w-5" checked={selection.has(item.document_id)}
          disabled={item.status !== 'available' || (!selection.has(item.document_id) && selection.size >= LIMIT)}
          onChange={event => change(next => {
            if (event.target.checked) next.add(item.document_id)
            else next.delete(item.document_id)
          })} />
        <span className="min-w-0 break-words">{item.title ?? messages.scans.unavailable}
          {item.status !== 'available' && <span className="text-muted-foreground"> ({m.states[item.status]})</span>}</span></label>
      {item.title !== null && <PaperlessLink documentId={item.document_id} title={item.title} className="mx-4 mb-2" />}
    </li>)}</ul>
    <Pager page={page} pages={candidates.data?.page_count ?? 1} onChange={setPage} />
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="outline" size="sm" onClick={() => change(next => {
        for (const item of items) if (item.status === 'available' && next.size < LIMIT) next.add(item.document_id)
      })}>{m.selectPage}</Button>
      <Button variant="outline" size="sm" disabled={selection.size === 0} onClick={() => setSelection(new Set())}>{m.clearSelection}</Button>
      <span role="status">{m.selectedCount.replace('{count}', formatNumber(selection.size))}</span>
    </div>
    {ids.length > 0 && <UndoJob key={ids.join()} jobId={jobId} documentIds={ids} onDone={onDone} />}
  </div>
}
