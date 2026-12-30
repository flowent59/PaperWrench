/** Before and after, on real documents. */

import type { CustomFieldDefinition, ProposedChange, TransformationValue } from '@/api/types'
import { refKey, type FieldOptions } from '@/components/scans/fields'
import { keyLabel, storedValueText } from '@/components/scans/values'
import { issueMessage } from '@/i18n/errors'
import { fillIn, labelled } from '@/i18n/format'
import { messages } from '@/i18n/messages'

export interface ChangeRow {
  document_id: number
  title: string | null
  changes: ProposedChange[]
  issue?: { code: string; message: string } | null
}

interface Names { options: FieldOptions; fields: CustomFieldDefinition[] }

export function plainValue(key: string, value: TransformationValue | null, options: FieldOptions): string {
  if (value === null || value.kind !== 'present' || value.raw === '' || value.raw === null) return messages.change.empty
  if (typeof value.raw === 'boolean') return value.raw ? messages.picker.yes : messages.picker.no
  return storedValueText(key, value, options.references)
}

function reasonFor(issue: ProposedChange['issue'], fields: CustomFieldDefinition[]): string {
  const m = messages.change
  if (!issue) return m.alreadyRight
  if (issue.code === 'TEMPLATE_UNRESOLVED' && issue.field_key) {
    return fillIn(m.missing, { field: keyLabel(issue.field_key, fields).toLocaleLowerCase() })
  }
  return issueMessage(issue)
}

export function ChangeList({ rows, options, fields }: { rows: ChangeRow[] } & Names) {
  return <ul className="divide-y rounded-lg border bg-background text-sm">{rows.map(row => {
    const changed = row.changes.filter(change => change.status === 'change')
    // Its new title says which document it is: the old one is the "before".
    const retitled = changed.length > 0 && changed.every(change => refKey(change.field) === 'core:title')
    return <li key={row.document_id} className="space-y-0.5 px-4 py-3">
      {!retitled && <p className="break-words">{row.title ?? messages.scans.unavailable}</p>}
      {changed.map(change => {
        const key = refKey(change.field)
        const before = plainValue(key, change.before, options)
        return <p key={key} className="break-words">
          {key !== 'core:title' && <span className="text-muted-foreground">{labelled(keyLabel(key, fields))}</span>}
          <del className="text-muted-foreground">{before}</del>{' '}
          <span aria-hidden="true">→ </span><ins className="font-semibold no-underline">{plainValue(key, change.intended, options)}</ins></p>
      })}
      {changed.length === 0 && <p className="text-muted-foreground">
        {row.issue ? issueMessage(row.issue) : reasonFor(row.changes.find(change => change.issue)?.issue ?? null, fields)}</p>}
    </li>
  })}</ul>
}
