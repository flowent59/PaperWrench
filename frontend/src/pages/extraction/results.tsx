import type { ExtractionSampleDocument } from '@/api/types'
import { DocumentPreview } from '@/components/documents/preview'
import { issueMessage } from '@/i18n/errors'
import { labelled } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { valueText } from '@/pages/transformations/value'

const TONES: Record<ExtractionSampleDocument['status'], string> = {
  unique: 'border-primary bg-primary/10',
  multiple: 'border-amber-600 bg-amber-500/10',
  error: 'border-destructive bg-destructive/10',
  none: 'border-muted bg-muted',
  no_text: 'border-muted bg-muted',
  unavailable: 'border-muted bg-muted',
}

/** Each match in its line of text, so a wrong capture is visible at a glance. */
export function SampleResults({ items }: { items: ExtractionSampleDocument[] }) {
  const m = messages.extraction
  return <ul className="space-y-3">{items.map((item) => <li key={item.document_id} className="flex flex-wrap items-start gap-3 rounded border p-3 text-sm">
    {item.status !== 'unavailable' && <DocumentPreview documentId={item.document_id} title={item.title} />}
    <div className="min-w-0 flex-1 basis-60 space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong className="min-w-0 break-words">{item.title ?? messages.scans.unavailable}</strong>
      <span className={`rounded-md border px-2 py-0.5 ${TONES[item.status]}`}>{m.statuses[item.status]}</span>
    </div>
    {item.matches.map((match, index) => <div key={index} className="rounded bg-muted p-2">
      <p className="whitespace-pre-wrap break-words font-mono text-xs">
        {match.before}<mark className="rounded bg-primary/30 px-0.5 text-foreground">{match.text}</mark>{match.after}</p>
      <p className="mt-1">{labelled(m.value, match.error ? m.notConverted : String(match.value))}</p>
    </div>)}
    {item.truncated && <p>{m.moreMatches}</p>}
    {item.change?.issue ? <p>{issueMessage(item.change.issue)}</p>
      : item.change && <p><del className="text-muted-foreground">{valueText(item.change.before)}</del>{' '}
        <span aria-hidden="true">→ </span><ins className="font-semibold no-underline">{valueText(item.change.intended)}</ins></p>}
    </div>
  </li>)}</ul>
}
