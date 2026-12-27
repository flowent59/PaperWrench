import { Button } from '@/components/ui/button'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

export function Pager({ page, pages, onChange }: {
  page: number; pages: number; onChange: (page: number) => void
}) {
  const m = messages.scans
  if (pages <= 1) return null
  return <div className="flex flex-wrap items-center gap-3 text-sm">
    <Button variant="outline" disabled={page <= 1} onClick={() => onChange(page - 1)}>{m.previous}</Button>
    <span>{fillIn(m.page, { page, pages })}</span>
    <Button variant="outline" disabled={page >= pages} onClick={() => onChange(page + 1)}>{m.next}</Button>
  </div>
}
