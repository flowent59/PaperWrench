import { formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'

/** The explicit choice to go on without the documents a preview could not prepare. */
export function ExcludeErrors({ count, checked, disabled, onChange, strict = false }: {
  count: number
  checked: boolean
  disabled: boolean
  onChange: (value: boolean) => void
  /** The same preview can approve a schedule, which never leaves anything aside. */
  strict?: boolean
}) {
  const m = messages.preview
  return <div className="space-y-2 rounded-md border border-destructive p-3 text-sm">
    <p role="alert">{m.errorsFound.replace('{count}', formatNumber(count))}</p>
    <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={checked}
      disabled={disabled} onChange={(event) => onChange(event.target.checked)} />{m.excludeErrors}</label>
    {strict && <p>{m.scheduleStrict}</p>}
  </div>
}
