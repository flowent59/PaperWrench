/** The way to a document in Paperless, wherever one is listed. */

import { ExternalLink } from 'lucide-react'

import { usePaperlessStatus } from '@/api/queries'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { cn } from '@/lib/utils'

/** Opens in a new tab, with the reader's own Paperless session. Nothing without a public address. */
export function PaperlessLink({ documentId, title, className }: {
  documentId: number; title: string | null | undefined; className?: string
}) {
  const m = messages.documentPreview
  const publicUrl = usePaperlessStatus().data?.public_url
  if (!publicUrl) return null
  const name = `${title ?? ''} (#${documentId})`.trim()
  return <a className={cn('focus-ring inline-flex items-center gap-1 rounded text-sm text-primary underline', className)}
    href={`${publicUrl}/documents/${documentId}/details`} target="_blank" rel="noreferrer"
    aria-label={fillIn(m.paperlessLabel, { name })}>
    {m.paperless}<ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /></a>
}
