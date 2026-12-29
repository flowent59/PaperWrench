import { X } from 'lucide-react'
import * as React from 'react'

import { Button } from '@/components/ui/button'
import { messages } from '@/i18n/messages'
import { cn } from '@/lib/utils'

/**
 * A modal window, open for as long as it is mounted.
 *
 * The browser's own dialog keeps the keyboard inside, closes on Escape and
 * gives the focus back to the button that opened it.
 */
export function Dialog({ title, onClose, className, children }: {
  title: string; onClose: () => void; className?: string; children: React.ReactNode
}) {
  const ref = React.useRef<HTMLDialogElement>(null)
  const heading = React.useId()
  React.useLayoutEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  return <dialog ref={ref} aria-labelledby={heading}
    className={cn('max-h-none max-w-none border border-border bg-background p-0 text-foreground backdrop:bg-black/50', className)}
    onClose={() => { if (!ref.current?.open) onClose() }}
    onClick={event => { if (event.target === ref.current) onClose() }}>
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-2">
        <h2 id={heading} className="min-w-0 break-words text-sm font-semibold">{title}</h2>
        <Button variant="ghost" size="icon" className="shrink-0" onClick={onClose}
          aria-label={messages.app.close} title={messages.app.close}>
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      {children}
    </div>
  </dialog>
}
