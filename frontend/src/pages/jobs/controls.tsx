/** Pause, resume and stop. Every action asks the server; the state shown is always the stored one. */

import { useState } from 'react'
import { Link } from 'react-router'

import { jobsApi } from '@/api/client'
import type { JobView } from '@/api/types'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { messages } from '@/i18n/messages'

type Action = 'pause' | 'resume' | 'stop'

export function JobControls({ job, refresh }: { job: JobView; refresh: () => unknown }) {
  const m = messages.jobs
  const [busy, setBusy] = useState<Action | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')
  const cause = job.interrupted_by
  const explanation = job.status === 'interrupted'
    ? cause && cause in m.causes ? m.causes[cause as keyof typeof m.causes] : m.interrupted
    : job.status in m.states ? m.states[job.status as keyof typeof m.states] : ''

  async function run(action: Action) {
    setBusy(action)
    setError('')
    try {
      await jobsApi[action](job.id)
      setConfirming(false)
    } catch (cause) { setError(errorMessage(cause)) }
    // A refused action means the Job moved on: show where it is now.
    finally { await refresh(); setBusy(null) }
  }

  return <div className="space-y-3" role="group" aria-label={m.controls}>
    <p role="status">{explanation}</p>
    {error && <p role="alert">{error}</p>}
    {!confirming && <div className="flex flex-wrap gap-3">
      {job.resumable && <Button disabled={busy !== null} onClick={() => void run('resume')}>
        {busy === 'resume' ? m.resuming : m.resume}</Button>}
      {job.pausable && <Button variant="outline" disabled={busy !== null}
        onClick={() => void run('pause')}>{m.pause}</Button>}
      {job.stoppable && <Button variant="outline" disabled={busy !== null}
        onClick={() => setConfirming(true)}>{m.stop}</Button>}
    </div>}
    {confirming && job.stoppable && <section className="space-y-3 rounded border border-destructive p-4"
      aria-label={m.stopTitle}>
      <h2 className="font-semibold">{m.stopTitle}</h2>
      <p>{m.stopHelp}</p>
      {job.schedule_id !== null && <p>{m.stopSchedule}{' '}
        <Link className="text-primary underline" to="/transformations">{m.openSchedules}</Link></p>}
      <div className="flex flex-wrap gap-3">
        <Button variant="outline" autoFocus disabled={busy !== null}
          onClick={() => setConfirming(false)}>{m.keepGoing}</Button>
        <Button variant="destructive" disabled={busy !== null}
          onClick={() => void run('stop')}>{m.stopConfirm}</Button>
      </div>
    </section>}
  </div>
}
