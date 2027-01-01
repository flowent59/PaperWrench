/** The document itself, read through PaperWrench with the user's own rights. */

import { useQuery } from '@tanstack/react-query'
import { FileText } from 'lucide-react'
import * as React from 'react'
import { Link } from 'react-router'

import { documentsApi } from '@/api/client'
import { usePaperlessStatus } from '@/api/queries'
import { PaperlessLink } from '@/components/documents/paperless-link'
import { Dialog } from '@/components/ui/dialog'
import { errorMessage } from '@/i18n/errors'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

const m = messages.documentPreview
const LINK = 'focus-ring rounded text-sm text-primary underline'

function Viewer({ documentId, title, onClose }: {
  documentId: number; title: string; onClose: () => void
}) {
  // Fetched first, so that a refusal is explained instead of shown raw in the frame.
  const file = useQuery({
    queryKey: ['document-file', documentId],
    queryFn: ({ signal }) => documentsApi.file(documentId, signal),
    gcTime: 0, staleTime: Infinity, retry: false,
  })
  const frame = React.useRef<HTMLIFrameElement>(null)
  React.useEffect(() => {
    if (!file.data || !frame.current) return
    const url = URL.createObjectURL(file.data)
    frame.current.src = url
    return () => URL.revokeObjectURL(url)
  }, [file.data])

  return <Dialog title={title} onClose={onClose} className="h-[92dvh] w-[min(64rem,95vw)] rounded-lg">
    {file.isPending && <p role="status" className="p-4">{m.loading}</p>}
    {file.isError && <p role="alert" className="p-4">{errorMessage(file.error)}</p>}
    {file.data && <>
      <p className="px-4 py-2 text-sm">
        <a className={LINK} href={documentsApi.fileUrl(documentId, 'preview')} target="_blank" rel="noreferrer">
          {m.newTab}</a></p>
      <iframe ref={frame} className="min-h-0 w-full flex-1 bg-white" title={title} />
    </>}
  </Dialog>
}

/** Thumbnail opening the document, and the way to Paperless when its address is known. */
export function DocumentPreview({ documentId, title, explainMissing = false }: {
  documentId: number; title: string | null | undefined
  /** Say how to turn the link on, where one document has the whole page. */
  explainMissing?: boolean
}) {
  const [open, setOpen] = React.useState(false)
  const [missing, setMissing] = React.useState(false)
  const status = usePaperlessStatus().data
  const name = `${title ?? ''} (#${documentId})`.trim()

  return <div className="flex w-32 shrink-0 flex-col items-start gap-1">
    <button type="button" className="focus-ring w-full rounded-md border border-border hover:border-primary"
      aria-label={fillIn(m.show, { name })} onClick={() => setOpen(true)}>
      {missing
        ? <span className="flex h-40 flex-col items-center justify-center gap-2 p-2 text-xs text-muted-foreground">
          <FileText className="h-8 w-8" aria-hidden="true" />{m.noThumbnail}</span>
        : <img className="h-40 w-full rounded-md bg-white object-contain" alt="" loading="lazy"
          src={documentsApi.fileUrl(documentId, 'thumb')} onError={() => setMissing(true)} />}
    </button>
    <PaperlessLink documentId={documentId} title={title} />
    {explainMissing && status && !status.public_url && <p className="text-xs text-muted-foreground">
      {m.noLink} <Link className="focus-ring rounded text-primary underline" to="/settings">{m.enableLink}</Link></p>}
    {open && <Viewer documentId={documentId} title={name} onClose={() => setOpen(false)} />}
  </div>
}
