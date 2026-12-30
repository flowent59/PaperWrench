/** "Is this the same document?", with both of them side by side. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'
import { Link } from 'react-router'

import { duplicatesApi } from '@/api/client'
import type { DuplicateDecision, DuplicateMember, DuplicateReview } from '@/api/types'
import { DocumentPreview } from '@/components/documents/preview'
import { inputClass } from '@/components/scans/styles'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatCurrency, formatDateTime, formatDateValue } from '@/i18n/format'
import { messages } from '@/i18n/messages'

const m = messages.duplicates

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value)
}

function day(value: unknown): string {
  // A calendar date has no time zone: read it as a local day.
  return value ? formatDateValue(`${text(value).slice(0, 10)}T00:00:00`) : ''
}

function amount(value: unknown): string {
  const parts = /^([A-Z]{3})(.+)$/u.exec(text(value))
  return parts?.[1] && parts[2] ? formatCurrency(parts[1], parts[2]) : text(value)
}

const ROWS: { key: Exclude<keyof typeof m.rows, 'title'>; read: (member: DuplicateMember) => string }[] = [
  { key: 'correspondent', read: member => text(member.correspondent?.name) },
  { key: 'type', read: member => text(member.document_type?.name) },
  { key: 'date', read: member => day(member.values.date) },
  { key: 'reference', read: member => text(member.values.reference) },
  { key: 'amount', read: member => amount(member.values.amount) },
  { key: 'file', read: member => text(member.original_file_name) },
  { key: 'added', read: member => member.added ? formatDateTime(member.added) : '' },
]

function Decision({ scanId, groupKey, review, available, onDecided }: {
  scanId: string; groupKey: string; review: DuplicateReview; available: DuplicateMember[]; onDecided: () => void
}) {
  const queryClient = useQueryClient()
  const [reference, setReference] = React.useState(review.reference_document_id)
  const decide = useMutation({
    mutationFn: async (decision: DuplicateDecision | null) => {
      if (decision === null) await duplicatesApi.reopen(scanId, groupKey)
      else await duplicatesApi.review(scanId, groupKey, decision,
        decision === 'duplicates' ? reference : null)
    },
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['duplicate-group', scanId, groupKey] }),
        queryClient.invalidateQueries({ queryKey: ['duplicate-groups', scanId] }),
      ])
      onDecided()
    },
  })
  return <>
    {decide.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(decide.error)}</p>}
    <div className="flex flex-wrap gap-2">
      <Button disabled={decide.isPending} onClick={() => decide.mutate('duplicates')}>{m.markDuplicates}</Button>
      <Button variant="outline" disabled={decide.isPending}
        onClick={() => decide.mutate('not_duplicates')}>{m.markDifferent}</Button>
      {review.decision !== null && <Button variant="ghost" disabled={decide.isPending}
        onClick={() => decide.mutate(null)}>{m.reopen}</Button>}
    </div>
    <label className="flex flex-wrap items-center gap-2 text-sm">{m.reference}
      <select className={inputClass} value={reference ?? ''}
        onChange={event => setReference(event.target.value ? Number(event.target.value) : null)}>
        <option value="">{m.noReference}</option>
        {available.map(member => <option key={member.document_id} value={member.document_id}>{member.title}</option>)}
      </select>
      <span className="text-xs text-muted-foreground">{m.referenceHelp}</span>
    </label>
    <p className="text-xs text-muted-foreground">{m.remembered}</p>
  </>
}

export function Comparison({ scanId, groupKey, onDecided }: {
  scanId: string; groupKey: string; onDecided: () => void
}) {
  const group = useQuery({
    queryKey: ['duplicate-group', scanId, groupKey],
    queryFn: () => duplicatesApi.group(scanId, groupKey),
  })
  const data = group.data
  const available = data?.members.filter(member => member.available) ?? []
  // Two files are never added at the same instant.
  const differs = (row: typeof ROWS[number]) => row.key !== 'added' && new Set(available.map(row.read)).size > 1

  return <section aria-label={m.question} className="space-y-4 rounded-lg border bg-card p-4 shadow-sm sm:p-5">
    <h2 className="text-lg font-semibold">{m.question}</h2>
    {group.isPending && <p role="status">{messages.scans.loading}</p>}
    {group.isError && <p role="alert">{errorMessage(group.error)}</p>}
    {data && <>
      {data.outdated && <p role="status" className="text-sm text-warning">{m.changedSince}</p>}
      {data.review.decision !== null && <p className="text-sm font-medium">{m.reviewStates[data.review.state]}</p>}
      <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{data.members.map(member =>
        <li key={member.document_id} className="min-w-0 space-y-3 rounded-lg border bg-background p-4 text-sm">
          {member.available ? <>
            <Link className="break-words text-base font-semibold underline" to={`/documents/${member.document_id}`}>
              {member.title}</Link>
            <DocumentPreview documentId={member.document_id} title={member.title} />
            <dl className="space-y-1">{ROWS.map(row => {
              const value = row.read(member)
              if (value === '' && !differs(row)) return null
              return <div key={row.key} className="flex flex-wrap gap-x-2">
                <dt className="text-muted-foreground">{m.rows[row.key]}</dt>
                <dd className={differs(row) ? 'min-w-0 break-words font-semibold' : 'min-w-0 break-words'}>
                  {value || m.empty}{differs(row) && <span className="font-normal text-warning"> ({m.different})</span>}</dd>
              </div>
            })}</dl>
          </> : <p>{messages.scans.unavailable}</p>}
        </li>)}</ul>
      <p className="text-sm text-muted-foreground">{fillIn(m.sameHeading, {
        reasons: [...new Set(data.reasons.flatMap(reason => reason.combination))]
          .map(item => m.criterion[item]).join(', '),
      })}</p>
      {data.members.some(member => member.identical_to.length > 0) && <p className="text-sm font-medium">{m.sameFile}</p>}
      <Decision key={data.review.reference_document_id} scanId={scanId} groupKey={groupKey}
        review={data.review} available={available} onDecided={onDecided} />
    </>}
  </section>
}
