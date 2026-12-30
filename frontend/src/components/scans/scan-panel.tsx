/** Start, progress and outcome of a whole-scope check. */

import { Button } from '@/components/ui/button'
import { errorCodeMessage, errorMessage } from '@/i18n/errors'
import { fillIn, formatDateTime, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import type { CreateScan, ScanControl } from './use-scan'

export function ScanPanel({ control, create, disabled = false, compact = false }: {
  control: ScanControl
  create: CreateScan
  disabled?: boolean
  /** The results matter more than the button that refreshes them. */
  compact?: boolean
}) {
  const m = messages.scans
  const { scan, driving, starting } = control
  const matched = scan?.matched ?? null
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-2">
      {scan?.status === 'running' && (driving
        ? <Button variant="outline" onClick={control.pause}>{m.pause}</Button>
        : <Button onClick={control.resume}>{m.resume}</Button>)}
      {!driving && <Button size={compact ? 'sm' : 'default'}
        variant={compact || scan?.status === 'running' ? 'outline' : 'default'}
        disabled={disabled || starting || !control.loaded}
        onClick={() => void control.start(create)}>
        {starting ? m.starting : scan === null ? m.start : m.restart}
      </Button>}
    </div>
    {control.error !== null && <p role="alert" className="text-sm text-destructive">
      {errorMessage(control.error)}</p>}
    {scan?.status === 'running' && <div className="space-y-1 text-sm">
      <progress className="h-2 w-full" aria-label={m.progressLabel}
        value={scan.evaluated} max={Math.max(matched ?? 1, 1)} />
      {matched !== null && <p>{fillIn(m.progress, {
        evaluated: formatNumber(scan.evaluated), matched: formatNumber(matched),
      })}</p>}
      <p className="text-muted-foreground">{driving ? m.keepOpen : m.paused}</p>
    </div>}
    {scan?.status === 'failed' && <p role="alert" className="text-sm text-destructive">
      {fillIn(m.failed, { reason: errorCodeMessage(scan.error_code ?? 'UNKNOWN') })}</p>}
    {scan?.status === 'complete' && <p role="status" className="text-sm">
      {m.complete(scan.evaluated, formatNumber(scan.evaluated), formatDateTime(scan.updated_at))}</p>}
    {!compact && <p className="text-xs text-muted-foreground">{m.scope}</p>}
  </div>
}
