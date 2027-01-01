/** The documents behind a figure, with the value read on each of them. */

import { useQuery } from '@tanstack/react-query'
import * as React from 'react'
import { Link } from 'react-router'

import { analyticsApi } from '@/api/client'
import type { ChartDefinition, ChartSelection, CountedDocument } from '@/api/types'
import { PaperlessLink } from '@/components/documents/paperless-link'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { formatDateValue, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { exactIdsHref } from '@/pages/quality/navigation'

import { formatValue } from './values'

const STEP = 20

/** A date as people write it, or the text of a field as it is. */
export function dated(value: string | null): string {
  return value && /^\d{4}-\d{2}-\d{2}/u.test(value) ? formatDateValue(value) : value ?? ''
}

export function DocumentRows({ items, precise = false }: { items: CountedDocument[]; precise?: boolean }) {
  const [shown, setShown] = React.useState(STEP)
  return <div className="space-y-2">
    <ul className="divide-y text-sm">{items.slice(0, shown).map(item =>
      <li key={`${item.document_id}-${item.series}`} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
        <span className="min-w-0 flex-1 basis-48 break-words">
          <Link className="text-primary underline focus-ring" to={`/documents/${item.document_id}`}>{item.title}</Link>
          <span className="block text-xs text-muted-foreground">
            {[dated(item.dated), item.correspondent].filter(Boolean).join(' · ')}</span>
          <PaperlessLink documentId={item.document_id} title={item.title} className="text-xs" />
        </span>
        {item.value !== null && item.unit && item.unit.kind !== 'documents' && <span className="tabular">
          {formatValue(item.value, item.unit, precise)}</span>}
      </li>)}</ul>
    <div className="flex flex-wrap gap-2">
      {items.length > shown && <Button variant="outline" size="sm" onClick={() => setShown(shown + 100)}>
        {messages.analytics.showMore(items.length - shown, formatNumber(items.length - shown))}</Button>}
      {items.length > 0 && items.length <= 100 && <Link className="inline-flex min-h-8 items-center text-sm text-primary underline focus-ring"
        to={exactIdsHref(items.map(item => item.document_id))}>{messages.analytics.openList}</Link>}
    </div>
  </div>
}

export function FigureDocuments({ definition, selection, title, onClose }: {
  definition: ChartDefinition; selection: ChartSelection; title: string; onClose: () => void
}) {
  const m = messages.analytics
  const heading = React.useRef<HTMLHeadingElement>(null)
  const found = useQuery({ queryKey: ['chart-documents', definition, selection],
    queryFn: () => analyticsApi.documents(definition, selection) })
  React.useEffect(() => { heading.current?.focus() }, [selection])
  return <section aria-label={title} className="space-y-2 rounded-lg border border-input bg-muted/40 p-4">
    <div className="flex items-center justify-between gap-3">
      <h3 ref={heading} tabIndex={-1} className="min-w-0 break-words font-semibold focus:outline-none">{title}</h3>
      <Button variant="ghost" size="sm" onClick={onClose}>{messages.app.close}</Button>
    </div>
    {found.isError ? <p role="alert" className="text-sm text-destructive">{errorMessage(found.error)}</p>
      : found.isPending ? <p role="status" className="text-sm">{m.computing}</p>
      : found.data.length === 0 ? <p className="text-sm">{m.noDocument}</p>
      : <DocumentRows items={found.data} precise={definition.sources.some(source => source.divided_by)} />}
  </section>
}
