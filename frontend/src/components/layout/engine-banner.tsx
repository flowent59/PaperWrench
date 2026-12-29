import { useHealth } from '@/api/queries'
import { messages } from '@/i18n/messages'

/** Applying changes depends on background work the page cannot otherwise see. */
export function EngineBanner() {
  const health = useHealth()
  if (health.data?.status !== 'degraded') return null
  const m = messages.system.engine
  const { jobs, scheduler } = health.data
  const text = jobs === 'stopped' ? m.jobsStopped
    : jobs === 'recovering' ? m.jobsRecovering
      : scheduler === 'stopped' || scheduler === 'error' ? m.scheduler
        : m.degraded
  return <p role="alert" className="border-b border-amber-500 bg-amber-500/10 px-6 py-2 text-sm">{text}</p>
}
