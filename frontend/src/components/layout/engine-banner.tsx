import { Link } from 'react-router'

import { useHealth, usePaperlessStatus } from '@/api/queries'
import { messages } from '@/i18n/messages'

const LOOK = 'border-b border-amber-500 bg-amber-500/10 px-6 py-2 text-sm'

/** Silent while everything runs; otherwise nothing on the page can work as expected. */
export function EngineBanner() {
  const health = useHealth()
  const paperless = usePaperlessStatus()
  const m = messages.system
  if (health.isError) return <p role="alert" className={LOOK}>{m.retryBackend}</p>
  if (health.data?.status === 'degraded') {
    const { jobs, scheduler } = health.data
    return <p role="alert" className={LOOK}>{jobs === 'stopped' ? m.engine.jobsStopped
      : jobs === 'recovering' ? m.engine.jobsRecovering
        : scheduler === 'stopped' || scheduler === 'error' ? m.engine.scheduler : m.engine.degraded}</p>
  }
  if (paperless.data && !paperless.data.compatible) return <p role="alert" className={LOOK}>
    {m.paperlessProblem}{' '}<Link className="underline" to="/settings">{m.openSettings}</Link></p>
  return null
}
