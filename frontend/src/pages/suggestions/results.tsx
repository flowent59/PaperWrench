/** Each proposed value beside the words it comes from. Nothing is ticked in advance. */

import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { useCustomFields } from '@/api/queries'
import type { FieldRef, Suggestion } from '@/api/types'
import { PaperlessLink } from '@/components/documents/paperless-link'
import { useFieldOptions, valueLabel } from '@/components/scans/fields'
import { keyLabel } from '@/components/scans/values'
import { Card, CardContent } from '@/components/ui/card'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { valueKey, type Outcome } from './model'

export function Results({ outcomes, kept, onKeep, children }: {
  outcomes: Outcome[]
  kept: ReadonlySet<string>
  onKeep: (key: string, keep: boolean) => void
  children: ReactNode
}) {
  const m = messages.suggestions
  return <Card><CardContent className="space-y-4 pt-6">
    <h2 className="text-lg font-semibold">{m.resultsTitle}</h2>
    <p className="text-sm">{m.resultsHelp}</p>
    <ul className="space-y-3">{outcomes.map(outcome => {
      const { document_id: id, title } = outcome.candidate
      return <li key={id} className="space-y-3 rounded-md border p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="min-w-0 break-words font-medium">{title}</h3>
          <span className="flex flex-wrap gap-x-4 gap-y-1">
            <Link className="text-sm text-primary underline" to={`/documents/${id}`} target="_blank"
              aria-label={`${m.open} : ${title ?? ''}`}>{m.open}</Link>
            <PaperlessLink documentId={id} title={title} />
          </span>
        </div>
        {'error' in outcome ? <p className="text-sm">{outcome.error}</p>
          : <ul className="space-y-3">{outcome.answer.items.map(item =>
            <Proposal key={item.field_id} item={item} kept={kept.has(valueKey(id, item.field_id))}
              onKeep={keep => onKeep(valueKey(id, item.field_id), keep)} />)}</ul>}
      </li>
    })}</ul>
    {children}
  </CardContent></Card>
}

function Proposal({ item, kept, onKeep }: {
  item: Suggestion
  kept: boolean
  onKeep: (keep: boolean) => void
}) {
  const m = messages.suggestions
  const options = useFieldOptions()
  const definitions = useCustomFields().data ?? []
  const ref: FieldRef = { source: 'custom_field', field_id: item.field_id }
  const name = keyLabel(`custom_field:${item.field_id}`, definitions)
  if (item.value === null) {
    return <li className="break-words text-sm"><span className="font-medium">{name}</span>{' '}
      <span className="text-muted-foreground">{m.rejections[item.rejection ?? 'not_found']}</span></li>
  }
  return <li className="space-y-1 text-sm">
    <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={kept}
      onChange={event => onKeep(event.target.checked)} />
      <span className="min-w-0 break-words font-medium">
        {fillIn(m.keep, { field: name, value: valueLabel(ref, item.value, options) })}</span></label>
    <div className="space-y-1 pl-6">
      <p className="text-muted-foreground">{m.evidence}</p>
      <blockquote className="break-words border-l-2 pl-2">{item.evidence}</blockquote>
      <p>{item.literal ? m.literal : m.deduced}</p>
    </div>
  </li>
}
