/** What this account changed on the document through PaperWrench, and how to restore it. */

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'

import { documentsApi } from '@/api/client'
import type { DocumentDetail, DocumentHistoryEntry } from '@/api/types'
import { useFieldOptions, type FieldOptions } from '@/components/scans/fields'
import { Pager } from '@/components/scans/pager'
import { keyLabel, storedValueText } from '@/components/scans/values'
import { Button } from '@/components/ui/button'
import { errorMessage, issueMessage } from '@/i18n/errors'
import { fillIn, formatDateTime } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { RollbackReview } from '@/pages/jobs/rollback'

function Entry({ entry, document, options, open, onOpen, onRestored }: {
  entry: DocumentHistoryEntry
  document: DocumentDetail
  options: FieldOptions
  open: boolean
  onOpen: (open: boolean) => void
  onRestored: () => void
}) {
  const m = messages.inspector.history
  const field = keyLabel(entry.field_key, document.definitions)
  const succeeded = entry.status === 'succeeded'
  return <li className="space-y-2 border-t pt-3">
    <p><strong>{field}</strong> · {formatDateTime(entry.at)}</p>
    <p className="text-sm text-muted-foreground">
      {m.sources[entry.job_type]} · <Link className="text-primary underline" to={`/jobs/${entry.job_id}`}>
        {fillIn(m.job, { id: entry.job_id })}</Link>
      {' · '}{messages.jobs.operationStatuses[
        entry.status as keyof typeof messages.jobs.operationStatuses] ?? entry.status}
    </p>
    <dl className="grid gap-2 text-sm sm:grid-cols-2">
      <div><dt className="text-muted-foreground">{m.before}</dt>
        <dd className="whitespace-pre-wrap break-words">{storedValueText(entry.field_key, entry.before, options.references)}</dd></div>
      <div><dt className="text-muted-foreground">{succeeded ? m.after : m.asked}</dt>
        <dd className="whitespace-pre-wrap break-words">
          {storedValueText(entry.field_key, succeeded ? entry.written : entry.intended, options.references)}</dd></div>
    </dl>
    {entry.error && <p className="text-sm">{issueMessage(entry.error, entry.http_status)}</p>}
    {entry.restoration in m.restorations && <p className="text-sm">
      {m.restorations[entry.restoration as keyof typeof m.restorations]}</p>}
    {(entry.restoration === 'available' || open) && <Button variant="outline" size="sm" aria-expanded={open}
      aria-label={open ? m.close : fillIn(m.restoreLabel, { field, id: entry.job_id })}
      onClick={() => onOpen(!open)}>{open ? m.close : m.restore}</Button>}
    {open && <div className="space-y-2">
      <p className="text-sm">{m.restoreScope}</p>
      <RollbackReview jobId={entry.job_id} documentId={document.id} onFinished={onRestored} />
    </div>}
  </li>
}

export function DocumentHistory({ document, reload }: {
  document: DocumentDetail
  /** The document changed: read it again. */
  reload: () => unknown
}) {
  const m = messages.inspector.history
  const options = useFieldOptions()
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<number | null>(null)
  const history = useQuery({
    queryKey: ['document-history', document.id, page],
    queryFn: () => documentsApi.history(document.id, page),
    placeholderData: previous => previous,
  })
  return <section className="space-y-3 rounded-lg border border-border p-4" aria-label={m.title}>
    <h2 className="font-semibold">{m.title}</h2>
    <p className="text-sm text-muted-foreground">{m.help}</p>
    {history.isError && <p role="alert">{errorMessage(history.error)}</p>}
    {history.isPending && <p>{m.loading}</p>}
    {history.data?.total === 0 && <p>{m.empty}</p>}
    <ol className="space-y-3">{history.data?.items.map(entry => <Entry key={entry.id} entry={entry}
      document={document} options={options} open={open === entry.id}
      onOpen={next => setOpen(next ? entry.id : null)}
      onRestored={() => { void history.refetch(); reload() }} />)}</ol>
    <Pager page={page} pages={history.data?.page_count ?? 1}
      onChange={next => { setPage(next); setOpen(null) }} />
  </section>
}
