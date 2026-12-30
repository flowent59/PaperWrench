/** Unused and near-duplicate tags, correspondents and document types. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'

import { cleanupApi } from '@/api/client'
import type { CleanupItem, CleanupKind, CleanupView } from '@/api/types'
import { Pager } from '@/components/scans/pager'
import { Badge } from '@/components/ui/badge'
import { Choice } from '@/components/ui/choice'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { MergePanel } from './merge'
import { suggestedKeep } from './model'

const KINDS: readonly CleanupKind[] = ['tags', 'correspondents', 'document-types']
const PAGE = 20

function paged<T>(all: T[], page: number) {
  const pages = Math.max(1, Math.ceil(all.length / PAGE))
  // A deletion can empty the last page.
  const current = Math.min(page, pages)
  return { rows: all.slice((current - 1) * PAGE, current * PAGE), page: current, pages }
}

function DeleteDialog({ kind, item, onClose }: { kind: CleanupKind; item: CleanupItem; onClose: () => void }) {
  const m = messages.cleanup
  const cache = useQueryClient()
  const remove = useMutation({
    mutationFn: () => cleanupApi.remove(kind, item.id, item.name),
    onSuccess: onClose,
    // Even without an answer, the item may be gone.
    onSettled: () => Promise.all([
      cache.invalidateQueries({ queryKey: ['cleanup', kind] }),
      cache.invalidateQueries({ queryKey: ['metadata'] }),
    ]),
  })
  return <Dialog title={fillIn(m.deleteTitle, { name: item.name })} onClose={onClose}
    className="w-[min(32rem,95vw)] rounded-lg">
    <div className="space-y-4 p-4 text-sm">
      <p>{m.deleteHelp}</p>
      {item.automatic && <p className="font-medium">{m.deleteAutomatic}</p>}
      {remove.isError && <p role="alert" className="text-destructive">{errorMessage(remove.error)}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="destructive" disabled={remove.isPending || remove.isError}
          onClick={() => remove.mutate()}>{m.deleteConfirm}</Button>
        <Button variant="outline" onClick={onClose}>{m.cancel}</Button>
      </div>
    </div>
  </Dialog>
}

function Lists({ kind, data }: { kind: CleanupKind; data: CleanupView }) {
  const m = messages.cleanup
  const [closePage, setClosePage] = React.useState(1)
  const [unusedPage, setUnusedPage] = React.useState(1)
  const [deleting, setDeleting] = React.useState<CleanupItem | null>(null)
  const [merging, setMerging] = React.useState<number[] | null>(null)
  const cache = useQueryClient()
  const byId = new Map(data.items.map(item => [item.id, item]))
  const groups = paged(data.close, closePage)
  const unused = paged(data.unused, unusedPage)
  const close = () => {
    setMerging(null)
    void cache.invalidateQueries({ queryKey: ['cleanup', kind] })
  }
  const panel = merging && <MergePanel key={merging.join()} kind={kind} items={data.items} initial={merging} onClose={close} />
  const inGroup = (group: number[]) => merging !== null && group.join() === merging.join()

  return <>
    {!data.counts_complete && <p role="status" className="rounded-md border border-amber-600 p-3 text-sm">{m.partialCounts}</p>}
    <section className="space-y-3 rounded-lg border bg-card p-4 sm:p-5" aria-label={m.closeNames}>
      <h2 className="text-lg font-semibold">{data.close.length > 0 ? m.closeNames : `✓ ${m.noClose}`}</h2>
      {data.close.length > 0 && <p className="text-sm text-muted-foreground">{m.closeHelp}</p>}
      <ul className="space-y-2">{groups.rows.map(group => {
        const items = group.flatMap(id => byId.get(id) ?? [])
        const keep = byId.get(suggestedKeep(items) ?? 0)
        if (inGroup(group)) return <li key={group.join()}>{panel}</li>
        return <li key={group.join()} className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm">
          <span className="min-w-0 flex-1 basis-60 break-words">{items.map((item, index) => <React.Fragment key={item.id}>
            {index > 0 && ` ${messages.picker.and} `}<strong>{item.name}</strong> ({m.documents(item.document_count ?? 0)})</React.Fragment>)}</span>
          <Button variant="outline" onClick={() => setMerging(group)}>{fillIn(m.mergeUnder, { name: keep?.name ?? '' })}</Button>
        </li>
      })}</ul>
      <Pager page={groups.page} pages={groups.pages} onChange={setClosePage} />
      {merging !== null && merging.length === 0 ? panel
        : <Button variant="ghost" className="text-primary" onClick={() => setMerging([])}>{m.mergeOthers}</Button>}
    </section>
    <section className="space-y-3 rounded-lg border bg-card p-4 sm:p-5" aria-label={m.unused}>
      <h2 className="text-lg font-semibold">{m.unused} ({formatNumber(data.unused.length)})</h2>
      <p className="text-sm text-muted-foreground">{data.unused.length > 0 ? m.unusedHelp : m.noUnused}</p>
      <ul className="divide-y">{unused.rows.flatMap(id => byId.get(id) ?? []).map(item => <li key={item.id}
        className="flex flex-wrap items-center gap-3 py-2 text-sm">
        <strong className="min-w-0 flex-1 break-words">{item.name}</strong>
        {item.automatic && <Badge variant="outline">{m.automatic}</Badge>}
        <Button size="sm" variant="outline" disabled={!data.counts_complete || item.user_can_change === false}
          aria-label={fillIn(m.deleteLabel, { name: item.name })} onClick={() => setDeleting(item)}>{m.delete}</Button>
      </li>)}</ul>
      <Pager page={unused.page} pages={unused.pages} onChange={setUnusedPage} />
    </section>
    {deleting && <DeleteDialog kind={kind} item={deleting} onClose={() => setDeleting(null)} />}
  </>
}

export function CleanupPage() {
  const m = messages.cleanup
  const [kind, setKind] = React.useState<CleanupKind>('tags')
  const view = useQuery({ queryKey: ['cleanup', kind], queryFn: () => cleanupApi.view(kind) })

  return <div className="mx-auto max-w-6xl space-y-6">
    <header className="space-y-1">
      <h1 className="text-2xl font-semibold">{m.title}</h1>
      <p className="text-sm text-muted-foreground">{m.subtitle}</p>
    </header>
    <div className="flex flex-wrap gap-2" role="group" aria-label={m.kind}>
      {KINDS.map(item => <Choice key={item} active={item === kind} onClick={() => setKind(item)}>{m.kinds[item]}</Choice>)}
      <Button variant="ghost" disabled={view.isFetching} onClick={() => void view.refetch()}>{m.refresh}</Button>
    </div>
    {view.isPending && <p role="status">{m.loading}</p>}
    {view.isError && <p role="alert">{errorMessage(view.error)}</p>}
    {view.data && <Lists key={kind} kind={kind} data={view.data} />}
  </div>
}
