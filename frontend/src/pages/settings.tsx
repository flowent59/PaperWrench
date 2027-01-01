import { useState } from 'react'

import { AccountSettings } from '@/account-settings'
import { usePaperlessStatus } from '@/api/queries'
import { useAuth } from '@/auth-context'
import { useTheme, type Theme } from '@/components/theme-provider'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { fillIn } from '@/i18n/format'
import { messages, type Locale } from '@/i18n/messages'
import { AiSettings } from './ai-settings'
import { AssistantSettings } from './assistant-settings'
import { NotificationSettings } from './notification-settings'
import { StorageSettings } from './storage-settings'

/** To paste under `environment:` in the compose file. Never PAPERLESS_URL: often internal to Docker. */
const COMPOSE_LINE = 'PAPERWRENCH_PAPERLESS_PUBLIC_URL: "https://paperless.example.org"'

export function SettingsPage() {
  const { locale, changeLocale } = useAuth()
  const { theme, setTheme } = useTheme()
  const status = usePaperlessStatus()
  const [error, setError] = useState('')
  const [savingLocale, setSavingLocale] = useState(false)
  const m = messages.system
  const result = status.data
  const diagnosis = status.isFetching ? messages.status.checking
    : status.isError || !result ? m.retryBackend
    : !result.configured ? m.configurePaperless
    : ['PAPERLESS_UNAUTHORIZED', 'PAPERLESS_FORBIDDEN'].includes(result.error_code ?? '') ? m.checkCredentials
    : !result.connected ? m.checkPaperless
    : !result.compatible ? m.checkVersion
    : messages.status.connected

  async function updateLocale(next: Locale) {
    setError('')
    setSavingLocale(true)
    try {
      await changeLocale(next)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setSavingLocale(false)
    }
  }

  return <div className="mx-auto max-w-4xl space-y-5">
    <h1 className="text-2xl font-semibold">{messages.nav.settings}</h1>
    <div className="grid gap-4 md:grid-cols-2">
      <section className="min-w-0 space-y-3 rounded-lg border bg-card p-4 shadow-sm">
        <h2 className="text-lg font-semibold">{m.preferences}</h2>
        <label className="block space-y-1">
          <span className="block">{messages.locale.language}</span>
          <select className="rounded-md border bg-background p-2" value={locale} disabled={savingLocale}
            onChange={(event) => void updateLocale(event.target.value as Locale)}>
            <option value="en">{messages.locale.english}</option>
            <option value="fr">{messages.locale.french}</option>
          </select>
        </label>
        <p className="text-sm text-muted-foreground">{m.languageScope}</p>
        <label className="block space-y-1">
          <span className="block">{m.theme}</span>
          <select className="rounded-md border bg-background p-2" value={theme}
            onChange={(event) => setTheme(event.target.value as Theme)}>
            <option value="light">{m.light}</option>
            <option value="dark">{m.dark}</option>
          </select>
        </label>
        <p className="text-sm text-muted-foreground">{m.themeScope}</p>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </section>
      <section className="min-w-0 space-y-3 rounded-lg border bg-card p-4 shadow-sm">
        <h2 className="text-lg font-semibold">{messages.auth.account}</h2>
        <AccountSettings />
      </section>
      <section className="min-w-0 space-y-3 rounded-lg border bg-card p-4 shadow-sm md:col-span-2">
        <h2 className="text-lg font-semibold">{m.paperless}</h2>
        <p className="text-sm text-muted-foreground">{m.operatorScope}</p>
        <p role="status">{diagnosis}</p>
        {result?.public_url && <p className="text-sm break-words">
          {fillIn(m.publicUrl, { url: result.public_url })}</p>}
        {result && !result.public_url && <div className="space-y-2 text-sm">
          <p>{m.publicUrlMissing}</p>
          <pre className="whitespace-pre-wrap break-all rounded bg-muted p-2">{COMPOSE_LINE}</pre>
          <p className="text-muted-foreground">{m.publicUrlRestart}</p>
        </div>}
        <Button type="button" variant="outline" disabled={status.isFetching} onClick={() => void status.refetch()}>
          {m.checkAgain}
        </Button>
      </section>
      <AiSettings />
      <AssistantSettings />
      <NotificationSettings />
      <StorageSettings />
    </div>
  </div>
}
