/** Members of one group side by side, and the user's decision about them. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'
import { Link } from 'react-router'

import { duplicatesApi } from '@/api/client'
import type { DuplicateDecision, DuplicateMember, DuplicateReview } from '@/api/types'
import { DocumentPreview } from '@/components/documents/preview'
import { inputClass } from '@/components/scans/styles'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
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

function ids(values: number[]): string {
  return values.map(value => `#${value}`).join(', ')
}

const ROWS: { key: keyof typeof m.rows; read: (member: DuplicateMember) => string }[] = [
  { key: 'title', read: member => text(member.title) },
  { key: 'file', read: member => text(member.original_file_name) },
  { key: 'correspondent', read: member => member.correspondent
    ? member.correspondent.name ?? `#${member.correspondent.id}` : '' },
  { key: 'type', read: member => member.document_type
    ? member.document_type.name ?? `#${member.document_type.id}` : '' },
  { key: 'date', read: member => day(member.values.date) },
  { key: 'reference', read: member => text(member.values.reference) },
  { key: 'amount', read: member => amount(member.values.amount) },
  { key: 'added', read: member => member.added ? formatDateTime(member.added) : '' },
]

function Decision({ scanId, groupKey, review, available }: {
  scanId: string; groupKey: string; review: DuplicateReview; available: DuplicateMember[]
}) {
  const queryClient = useQueryClient()
  const [reference, setReference] = React.useState(review.reference_document_id)
  const decide = useMutation({
    mutationFn: async (decision: DuplicateDecision | null) => {
      if (decision === null) await duplicatesApi.reopen(scanId, groupKey)
      else await duplicatesApi.review(scanId, groupKey, decision,
        decision === 'duplicates' ? reference : null)
    },
    onSuccess: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: ['duplicate-group', scanId, groupKey] }),
      queryClient.invalidateQueries({ queryKey: ['duplicate-groups', scanId] }),
    ]),
  })
  return <>
    <label className="flex flex-col items-start gap-1 text-sm">{m.reference}
      <select className={inputClass} value={reference ?? ''}
        onChange={event => setReference(event.target.value ? Number(event.target.value) : null)}>
        <option value="">{m.noReference}</option>
        {available.map(member => <option key={member.document_id} value={member.document_id}>
          #{member.document_id} {member.title}</option>)}
      </select>
      <span className="text-xs text-muted-foreground">{m.referenceHelp}</span>
    </label>
    {decide.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(decide.error)}</p>}
    <div className="flex flex-wrap gap-2">
      <Button disabled={decide.isPending} onClick={() => decide.mutate('duplicates')}>{m.markDuplicates}</Button>
      <Button variant="outline" disabled={decide.isPending}
        onClick={() => decide.mutate('not_duplicates')}>{m.markDifferent}</Button>
      {review.decision !== null && <Button variant="outline" disabled={decide.isPending}
        onClick={() => decide.mutate(null)}>{m.reopen}</Button>}
    </div>
    <p className="text-xs text-muted-foreground">{m.remembered}</p>
  </>
}

export function Comparison({ scanId, groupKey, onClose }: {
  scanId: string; groupKey: string; onClose: () => void
}) {
  const heading = React.useRef<HTMLHeadingElement>(null)
  const group = useQuery({
    queryKey: ['duplicate-group', scanId, groupKey],
    queryFn: () => duplicatesApi.group(scanId, groupKey),
  })
  const data = group.data
  React.useEffect(() => { heading.current?.focus() }, [])
  const available = data?.members.filter(member => member.available) ?? []

  return <Card><CardContent className="space-y-4 pt-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold">{m.comparison}</h2>
      <Button variant="outline" onClick={onClose}>{m.close}</Button>
    </div>
    {group.isPending && <p>{messages.scans.loading}</p>}
    {group.isError && <p role="alert">{errorMessage(group.error)}</p>}
    {data && <>
      <p className="text-sm">{m.probable}</p>
      {data.outdated && <p role="status" className="text-sm text-warning">{m.changedSince}</p>}
      <section className="text-sm">
        <h3 className="font-semibold">{m.why}</h3>
        <ul className="ml-4 list-disc">{data.reasons.map((reason, index) => <li key={index}>
          {fillIn(m.reason, {
            criteria: reason.combination.map(item => m.criterion[item]).join(' + '),
            ids: ids(reason.document_ids),
          })}</li>)}</ul>
      </section>
      <div className="overflow-x-auto focus-ring" tabIndex={0} role="region" aria-label={m.comparison}>
        <table className="w-full text-sm">
          <thead><tr className="border-b text-left align-top">
            <th scope="col" className="p-2">{m.document}</th>
            {data.members.map(member => <th scope="col" key={member.document_id} className="min-w-40 p-2">
              #{member.document_id}{' '}
              {member.available
                ? <Link className="font-normal underline" to={`/documents/${member.document_id}`}
                  aria-label={`${m.open} #${member.document_id}`}>{m.open}</Link>
                : <span className="font-normal">{messages.scans.unavailable}</span>}
            </th>)}
          </tr></thead>
          <tbody>
            <tr className="border-b align-top">
              <th scope="row" className="p-2 text-left font-medium">{messages.documentPreview.title}</th>
              {data.members.map(member => <td key={member.document_id} className="p-2">
                {member.available && <DocumentPreview documentId={member.document_id} title={member.title} />}
              </td>)}
            </tr>
            {ROWS.map(({ key, read }) => {
              // Two files are never added at the same instant.
              const differs = key !== 'added' && new Set(available.map(read)).size > 1
              return <tr key={key} className="border-b align-top">
                <th scope="row" className="p-2 text-left font-medium">{m.rows[key]}
                  {differs && <div><Badge variant="outline">{m.differs}</Badge></div>}</th>
                {data.members.map(member => <td key={member.document_id} className="break-words p-2">
                  {member.available && (read(member)
                    || <span className="text-muted-foreground">{m.empty}</span>)}
                </td>)}
              </tr>
            })}
            {data.members.some(member => member.identical_to.length > 0) && <tr className="align-top">
              <th scope="row" className="p-2 text-left font-medium">{m.rows.identical}</th>
              {data.members.map(member => <td key={member.document_id} className="p-2">
                {member.identical_to.length > 0 && fillIn(m.identicalTo, { ids: ids(member.identical_to) })}
              </td>)}
            </tr>}
          </tbody>
        </table>
      </div>
      <p className="text-sm font-medium" role="status">{m.reviewStates[data.review.state]}</p>
      <Decision key={data.review.reference_document_id} scanId={scanId} groupKey={groupKey}
        review={data.review} available={available} />
    </>}
  </CardContent></Card>
}
