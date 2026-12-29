/** Choose what to merge and what to keep, then the usual preview and Job. */

import * as React from 'react'

import type { CleanupItem, CleanupKind } from '@/api/types'
import { inputClass } from '@/components/scans/styles'
import { Button } from '@/components/ui/button'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { DryRun } from '@/pages/transformations/dry-run'

import { canDisappear, mergeTransformation, suggestedKeep } from './model'

export function MergePanel({ kind, items, initial, onClose }: {
  kind: CleanupKind; items: CleanupItem[]; initial: number[]; onClose: () => void
}) {
  const m = messages.cleanup
  const heading = React.useRef<HTMLHeadingElement>(null)
  const [ids, setIds] = React.useState(initial)
  const chosen = ids.flatMap(id => items.find(item => item.id === id) ?? [])
  const [picked, setPicked] = React.useState(() => suggestedKeep(chosen))
  const keep = chosen.some(item => item.id === picked) ? picked : null
  const merged = chosen.filter(item => item.id !== keep)
  const stuck = merged.filter(item => !canDisappear(item))
  const kept = chosen.find(item => item.id === keep)
  React.useEffect(() => { heading.current?.focus() }, [])

  return <section className="space-y-4 rounded-lg border border-primary p-4" aria-label={m.mergeTitle}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold">{m.mergeTitle}</h2>
      <Button variant="outline" onClick={onClose}>{m.close}</Button>
    </div>
    <fieldset className="space-y-2">
      <legend className="mb-2 text-sm">{m.chooseKeep}</legend>
      {chosen.map(item => <div key={item.id} className="flex flex-wrap items-center gap-3 rounded-md border p-2 text-sm">
        <label className="flex min-w-0 flex-1 items-center gap-2"><input type="radio" name="merge-keep"
          checked={item.id === keep} onChange={() => setPicked(item.id)} />
          <span className="min-w-0 break-words">{item.name} <span className="text-muted-foreground">
            #{item.id} · {m.documents(item.document_count ?? 0)}</span></span></label>
        <Button size="sm" variant="ghost" aria-label={fillIn(m.leaveOut, { name: item.name })}
          onClick={() => setIds(ids.filter(id => id !== item.id))}>{m.remove}</Button>
      </div>)}
    </fieldset>
    <label className="block text-sm">{m.add}<select className={`${inputClass} ml-2`} value=""
      onChange={event => setIds([...ids, Number(event.target.value)])}>
      <option value="">{m.choose}</option>
      {items.filter(item => !ids.includes(item.id)).map(item =>
        <option key={item.id} value={item.id}>{item.name} (#{item.id})</option>)}
    </select></label>
    {stuck.length > 0 && <p role="alert" className="text-sm">
      {fillIn(m.mergeChildren, { names: stuck.map(item => item.name).join(', ') })}</p>}
    {kept && merged.length > 0 && stuck.length === 0 && <>
      <p className="text-sm">{fillIn(m.mergeEffect, {
        keep: kept.name, names: merged.map(item => item.name).join(', '),
        count: formatNumber(merged.reduce((sum, item) => sum + (item.document_count ?? 0), 0)),
      })}</p>
      <p className="text-sm text-muted-foreground">{m.mergeAfter}</p>
      <DryRun key={`${kept.id}:${merged.map(item => item.id).join()}`}
        build={() => mergeTransformation(kind, kept.id, merged.map(item => item.id))} />
    </>}
  </section>
}
