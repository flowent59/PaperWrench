import { useHealth } from '@/api/queries'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

/** The version the server runs, not the one this page was built with. */
export function AppVersion({ className }: { className?: string }) {
  const version = useHealth().data?.version
  return version ? <p className={className}>{fillIn(messages.app.version, { version })}</p> : null
}
