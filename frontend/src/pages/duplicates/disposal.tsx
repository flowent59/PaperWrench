/** Once it is a duplicate: which copy to keep, what the others have, and one confirmation. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'

import { duplicatesApi } from '@/api/client'
import { useCustomFields } from '@/api/queries'
import type { DuplicateExtra, DuplicatePlan, DuplicatePlanMember, JobView } from '@/api/types'
import { TRASH_QUERIES } from '@/components/change/put-back'
import { plainValue } from '@/components/change/rows'
import { useFieldOptions } from '@/components/scans/fields'
import { keyLabel } from '@/components/scans/values'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber, labelled } from '@/i18n/format'
import { messages } from '@/i18n/messages'

const m = messages.duplicates

function Extras({ extras }: { extras: DuplicateExtra[] }) {
  const options = useFieldOptions()
  const fields = useCustomFields().data ?? []
  return <div className="space-y-1 pl-6">
    <p className="text-muted-foreground">{m.onlyHere}</p>
    <ul className="list-disc space-y-1 pl-5">{extras.map((extra, index) =>
      <li key={`${extra.field_key}-${index}`} className="break-words">
        <span className="text-muted-foreground">{labelled(keyLabel(extra.field_key, fields))}</span>
        <strong className="whitespace-pre-wrap">{plainValue(extra.field_key, extra.value, options)}</strong>
        {extra.kept && ` ${fillIn(m.otherValue, { value: plainValue(extra.field_key, extra.kept, options) })}`}
        {!extra.copyable && <span className="text-warning">, {m.notCopied}</span>}
      </li>)}</ul>
  </div>
}

function Confirm({ kept, removed, busy, error, onConfirm, onClose }: {
  kept: string; removed: string[]; busy: boolean; error: unknown; onConfirm: () => void; onClose: () => void
}) {
  return <Dialog title={m.trashTitle(removed.length, formatNumber(removed.length))} onClose={onClose}
    className="w-[min(32rem,95vw)] rounded-lg">
    <div className="space-y-4 overflow-y-auto p-4 text-sm">
      <ul className="list-disc space-y-1 pl-5">{removed.map(name =>
        <li key={name} className="break-words font-medium">{name}</li>)}</ul>
      <p className="break-words">{fillIn(m.trashKept, { title: kept })}</p>
      <p className="text-muted-foreground">{m.trashHelp}</p>
      {error !== null && <p role="alert" className="text-destructive">{errorMessage(error)}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="destructive" disabled={busy || error !== null} onClick={onConfirm}>{m.trashConfirm}</Button>
        <Button variant="outline" disabled={busy} onClick={onClose}>{m.cancel}</Button>
      </div>
    </div>
  </Dialog>
}

function Choices({ plan, settled, positions, onKeep, onKeepAll, send }: {
  plan: DuplicatePlan
  /** False while the plan of another choice is being read. */
  settled: boolean
  positions: Map<number, number>
  onKeep: (id: number) => void
  onKeepAll: () => void
  send: { busy: boolean; error: unknown; start: (trash: DuplicatePlanMember[], copy: boolean) => void; reset: () => void }
}) {
  const name = React.useId()
  const [spared, setSpared] = React.useState<Set<number>>(new Set())
  const [copy, setCopy] = React.useState(true)
  const [asking, setAsking] = React.useState(false)
  const others = plan.members.filter(member => member.document_id !== plan.keep)
  const removed = others.filter(member => !spared.has(member.document_id))
  const extras = removed.flatMap(member => member.extras)
  const copyable = extras.filter(extra => extra.copyable)
  const title = (member: DuplicatePlanMember) =>
    `${member.title} (${fillIn(m.copy, { number: positions.get(member.document_id) ?? '' }).toLocaleLowerCase()})`
  const kept = plan.members.find(member => member.document_id === plan.keep)

  return <div className="space-y-5 text-sm">
    <fieldset className="space-y-2">
      <legend className="mb-1 font-semibold">{m.keepQuestion}</legend>
      {plan.members.map(member => <label key={member.document_id} className="flex items-start gap-2">
        <input type="radio" className="mt-1" name={name} checked={member.document_id === plan.keep}
          onChange={() => { setSpared(new Set()); onKeep(member.document_id) }} />
        <span className="min-w-0 break-words">{title(member)}
          <span className="text-muted-foreground">, {m.information(member.information, formatNumber(member.information))}</span>
          {member.document_id === plan.keep && plan.reason !== 'chosen' &&
            <span className="block text-muted-foreground">{m.suggested[plan.reason]}</span>}</span>
      </label>)}
    </fieldset>
    <section aria-label={m.toTrash} className="space-y-3">
      <h3 className="font-semibold">{m.toTrash}</h3>
      <ul className="space-y-3">{others.map(member => <li key={member.document_id} className="space-y-1">
        {others.length === 1 ? <p className="break-words">{title(member)}</p>
          : <label className="flex items-start gap-2"><input type="checkbox" className="mt-1"
            checked={!spared.has(member.document_id)} onChange={event => {
              const next = new Set(spared)
              if (event.target.checked) next.delete(member.document_id)
              else next.add(member.document_id)
              setSpared(next)
            }} /><span className="min-w-0 break-words">{title(member)}</span></label>}
        {member.extras.length > 0 && !spared.has(member.document_id) && <Extras extras={member.extras} />}
        {member.shared && <p className="text-warning">{fillIn(m.shared, { title: member.title })}</p>}
      </li>)}</ul>
      {removed.length > 0 && extras.length === 0 && <p className="text-muted-foreground">{m.nothingMore}</p>}
      {copyable.length > 0 && <label className="flex items-start gap-2">
        <input type="checkbox" className="mt-1" checked={copy} onChange={event => setCopy(event.target.checked)} />
        <span>{m.copyFirst}
          {copyable.some(extra => extra.field_key === 'core:notes') &&
            <span className="block text-muted-foreground">{m.copyNotes}</span>}</span></label>}
    </section>
    <p className="text-muted-foreground">{plan.can_delete ? m.trashHelp : m.cannotDelete}</p>
    <div className="flex flex-wrap gap-2">
      {plan.can_delete && <Button disabled={!settled || removed.length === 0} onClick={() => { send.reset(); setAsking(true) }}>
        {m.trash(removed.length, formatNumber(removed.length))}</Button>}
      <Button variant="outline" onClick={onKeepAll}>{m.keepAll}</Button>
    </div>
    {asking && kept && <Confirm kept={title(kept)} removed={removed.map(title)} busy={send.busy} error={send.error}
      onConfirm={() => send.start(removed, copy && copyable.length > 0)} onClose={() => setAsking(false)} />}
  </div>
}

export function Disposal({ scanId, groupKey, positions, onKeepAll, onDone }: {
  scanId: string; groupKey: string
  /** The number each document has on the screen. */
  positions: Map<number, number>
  onKeepAll: () => void
  onDone: (job: JobView) => void
}) {
  const cache = useQueryClient()
  const [keep, setKeep] = React.useState<number | null>(null)
  const query = useQuery({
    queryKey: ['duplicate-trash', scanId, groupKey, keep],
    queryFn: () => duplicatesApi.plan(scanId, groupKey, keep),
    placeholderData: previous => previous,
    // What is confirmed must be what Paperless holds now.
    staleTime: 0,
  })
  const plan = query.data
  const trash = useMutation({
    mutationFn: ({ plan: shown, removed, copy }: { plan: DuplicatePlan; removed: DuplicatePlanMember[]; copy: boolean }) => {
      const reviewed = (member: DuplicatePlanMember) => ({ document_id: member.document_id, revision: member.revision })
      return duplicatesApi.trash(scanId, groupKey, {
        keep: reviewed(shown.members.find(member => member.document_id === shown.keep) as DuplicatePlanMember),
        trash: removed.map(reviewed), copy_missing: copy,
      })
    },
    onSuccess: onDone,
    // Even without an answer, a copy may be gone.
    onSettled: () => Promise.all(TRASH_QUERIES.map(name => cache.invalidateQueries({ queryKey: [name] }))),
  })
  if (query.isError) return <p role="alert">{errorMessage(query.error)}</p>
  if (!plan) return <p role="status">{m.preparing}</p>
  return <Choices plan={plan} settled={!query.isPlaceholderData && !query.isFetching} positions={positions}
    onKeep={setKeep} onKeepAll={onKeepAll} send={{ busy: trash.isPending, error: trash.error, reset: trash.reset,
      start: (removed, copy) => trash.mutate({ plan, removed, copy }) }} />
}
