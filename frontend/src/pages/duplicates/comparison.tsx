/** "Is this the same document?", with both of them side by side. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'
import { Link } from 'react-router'

import { duplicatesApi } from '@/api/client'
import type { DuplicateDecision, DuplicateMember, DuplicateReview, JobView } from '@/api/types'
import { JobOutcome } from '@/components/change/follow'
import { PutBack } from '@/components/change/put-back'
import { DocumentPreview } from '@/components/documents/preview'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatCurrency, formatDateTime, formatDateValue, formatList, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { Disposal } from './disposal'
import { sameFiles } from './model'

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

function Decision({ scanId, groupKey, review, onDecided }: {
  scanId: string; groupKey: string; review: DuplicateReview; onDecided: (decision: DuplicateDecision | null) => void
}) {
  const queryClient = useQueryClient()
  const decide = useMutation({
    mutationFn: async (decision: DuplicateDecision | null) => {
      if (decision === null) await duplicatesApi.reopen(scanId, groupKey)
      else await duplicatesApi.review(scanId, groupKey, decision, null)
    },
    onSuccess: async (_, decision) => {
      // First, so that the group stays on the screen when the list moves on.
      onDecided(decision)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['duplicate-group', scanId, groupKey] }),
        queryClient.invalidateQueries({ queryKey: ['duplicate-groups', scanId] }),
      ])
    },
  })
  const confirmed = review.state === 'duplicates'
  return <>
    {decide.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(decide.error)}</p>}
    <div className="flex flex-wrap gap-2">
      {!confirmed && <Button disabled={decide.isPending} onClick={() => decide.mutate('duplicates')}>{m.markDuplicates}</Button>}
      <Button variant={confirmed ? 'ghost' : 'outline'} disabled={decide.isPending}
        onClick={() => decide.mutate('not_duplicates')}>{m.markDifferent}</Button>
      {review.decision !== null && <Button variant="ghost" disabled={decide.isPending}
        onClick={() => decide.mutate(null)}>{m.reopen}</Button>}
    </div>
    <p className="text-xs text-muted-foreground">{m.remembered}</p>
  </>
}

/** Who says that it is the same file, about which documents, and where to see it. */
function SameFile({ members }: { members: DuplicateMember[] }) {
  const { groups, others } = sameFiles(members)
  const numbers = (items: number[]) => formatList(items.map(item => formatNumber(item)))
  if (groups.length === 0) return others.length > 1 ? <p className="text-sm">{m.noSameFile}</p> : null
  return <div className="text-sm">
    {groups.length === 1 && others.length === 0 ? <p className="font-medium">{m.sameFileAll}</p>
      : groups.map(group => <p key={group.join()} className="font-medium">{fillIn(m.sameFileSome, { numbers: numbers(group) })}</p>)}
    <p>{m.sameFileWhere}</p>
    {others.length > 0 && <p>{m.otherFile(others.length, numbers(others))}</p>}
  </div>
}

export function Comparison({ scanId, groupKey, onDecided }: {
  scanId: string; groupKey: string
  /** ``next`` is false while something can still be done with this group. */
  onDecided: (next: boolean, noted?: boolean) => void
}) {
  const [done, setDone] = React.useState<JobView | null>(null)
  const group = useQuery({
    queryKey: ['duplicate-group', scanId, groupKey],
    queryFn: () => duplicatesApi.group(scanId, groupKey),
  })
  const data = group.data
  const available = data?.members.filter(member => member.available) ?? []
  // Two files are never added at the same instant.
  const differs = (row: typeof ROWS[number]) => row.key !== 'added' && new Set(available.map(row.read)).size > 1

  const confirmed = data?.review.state === 'duplicates'
  // The copies that left are no longer news.
  const settled = confirmed && (done !== null || available.length < 2)

  return <section aria-label={m.question} className="space-y-4 rounded-lg border bg-card p-4 shadow-sm sm:p-5">
    <h2 className="text-lg font-semibold">{m.question}</h2>
    {group.isPending && <p role="status">{messages.scans.loading}</p>}
    {group.isError && <p role="alert">{errorMessage(group.error)}</p>}
    {data && <>
      {data.outdated && !settled && <p role="status" className="text-sm text-warning">{m.changedSince}</p>}
      {data.review.decision !== null && <p className="text-sm font-medium">{m.reviewStates[data.review.state]}</p>}
      <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{data.members.map((member, index) => settled && !member.available ? null :
        <li key={member.document_id} className="min-w-0 space-y-3 rounded-lg border bg-background p-4 text-sm">
          {data.members.length > 1 && <p className="font-medium text-muted-foreground">{fillIn(m.copy, { number: index + 1 })}</p>}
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
      <SameFile members={data.members} />
      {done !== null ? <div className="space-y-3">
        <JobOutcome job={done} />
        <div className="flex flex-wrap items-start gap-2">
          {!!done.restorable && <PutBack jobId={done.id} onDone={job => {
            if ((job.counts.succeeded ?? 0) + (job.counts.unchanged ?? 0) === job.total) setDone(null)
          }} />}
          <Button onClick={() => onDecided(true)}>{m.next}</Button>
        </div>
      </div>
        : available.length < 2 ? <p className="text-sm"><strong>{m.resolved}</strong> {m.resolvedHelp}{' '}
          <Link className="text-primary underline focus-ring" to="/jobs">{messages.jobs.open}</Link></p>
          : <>
            {confirmed && <Disposal scanId={scanId} groupKey={groupKey} onDone={setDone} onKeepAll={() => onDecided(true, true)}
              positions={new Map(data.members.map((member, index) => [member.document_id, index + 1]))} />}
            <Decision scanId={scanId} groupKey={groupKey} review={data.review}
              onDecided={decision => onDecided(decision !== 'duplicates', decision !== 'duplicates')} />
          </>}
    </>}
  </section>
}
