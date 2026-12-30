/** "Show the value to copy": point at it in one document, it is found in the others. */

import { useQuery } from '@tanstack/react-query'
import * as React from 'react'

import { documentsApi } from '@/api/client'
import type { CustomFieldDefinition, DocumentListItem, ExtractOperation } from '@/api/types'
import { DocumentPreview } from '@/components/documents/preview'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { messages } from '@/i18n/messages'
import { cn } from '@/lib/utils'
import { conversionKind } from '@/pages/extraction/model'

import { findCandidates, readOperation, type Candidate } from './read-model'

export function ReadValue({ fieldKey, fields, documents, chosen, onChange }: {
  fieldKey: string
  fields: CustomFieldDefinition[]
  /** Documents that can serve as an example. */
  documents: DocumentListItem[]
  chosen: ExtractOperation | null
  onChange: (operation: ExtractOperation | null) => void
}) {
  const m = messages.modify
  const [at, setAt] = React.useState(0)
  const [picked, setPicked] = React.useState<Candidate | null>(null)
  const document = documents[at % Math.max(1, documents.length)]
  const text = useQuery({ queryKey: ['document-text', document?.id],
    queryFn: () => documentsApi.text(document!.id), enabled: document !== undefined, staleTime: 60_000 })
  const kind = conversionKind(fieldKey, fields)
  const candidates = React.useMemo(() => text.data && kind ? findCandidates(text.data.text, kind) : [], [text.data, kind])

  if (kind === null) return <p role="alert" className="text-sm">{m.readUnsupported}</p>
  if (!document) return <p className="text-sm">{m.noExample}</p>
  return <div className="space-y-3">
    <p className="text-sm text-muted-foreground">{m.readHelp}</p>
    <div className="flex flex-col gap-4 sm:flex-row">
      <DocumentPreview documentId={document.id} title={document.title} />
      <div className="min-w-0 flex-1 space-y-2">
        <p className="break-words font-medium">{document.title}</p>
        {text.isPending && <p role="status">{m.reading}</p>}
        {text.isError && <p role="alert">{errorMessage(text.error)}</p>}
        {text.data && candidates.length === 0 && <p role="status" className="text-sm">
          {text.data.text.trim() ? m.nothingToRead : m.noText}</p>}
        <ul className="max-h-80 space-y-1.5 overflow-y-auto p-0.5">{candidates.map(item => {
          const active = chosen !== null && picked?.label === item.label && picked.value === item.value
          return <li key={`${item.label}|${item.value}`}><button type="button" aria-pressed={active}
            className={cn('flex min-h-10 w-full flex-wrap items-center justify-between gap-x-3 rounded-lg border px-3 py-1.5 text-left text-sm focus-ring',
              active ? 'border-primary bg-primary/10' : 'border-dashed border-input hover:border-primary')}
            onClick={() => { setPicked(item); onChange(readOperation(item, fieldKey, fields)) }}>
            <span className="min-w-0 break-words text-muted-foreground">{item.label}</span>
            <strong className="break-words">{item.value}</strong></button></li>
        })}</ul>
        {documents.length > 1 && <Button type="button" variant="ghost" size="sm" className="text-primary"
          onClick={() => { setAt(at + 1); setPicked(null); onChange(null) }}>{m.otherExample}</Button>}
      </div>
    </div>
  </div>
}
