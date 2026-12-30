import { useState, type FormEvent } from 'react'

import { authApi } from '@/api/client'
import { useAuth } from '@/auth-context'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { messages } from '@/i18n/messages'

export function AccountSettings() {
  const { session } = useAuth()
  const [token, setToken] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  async function save(event: FormEvent) {
    event.preventDefault()
    setBusy(true); setError(null); setSaved(false)
    try {
      const next = await authApi.replaceCredentials(token, password)
      window.dispatchEvent(new CustomEvent('paperwrench:session-updated', { detail: next }))
      setToken(''); setPassword(''); setSaved(true)
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }

  async function remove() {
    setBusy(true); setError(null); setSaved(false)
    try { await authApi.deleteCredentials() }
    catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }

  return <div className="space-y-3">
      <p className="break-words text-sm">{messages.auth.username} <strong>{session.username}</strong></p>
      <details className="text-sm"><summary className="cursor-pointer focus-ring">{messages.auth.changeAccess}</summary>
      <form className="mt-3 space-y-3" onSubmit={save}>
        <p className="text-xs text-muted-foreground">{messages.auth.replaceHelp}</p>
        <label className="block text-sm">{messages.auth.token}
          <input className="mt-1 w-full rounded border bg-background p-2" type="password"
            autoComplete="off" required maxLength={4096} value={token} onChange={(event) => setToken(event.target.value)} />
        </label>
        <label className="block text-sm">{messages.auth.newPassword}
          <input className="mt-1 w-full rounded border bg-background p-2" type="password"
            autoComplete="new-password" required minLength={12} maxLength={1024} value={password}
            onChange={(event) => setPassword(event.target.value)} />
        </label>
        <Button type="submit" disabled={busy}>{messages.auth.saveCredentials}</Button>
        <Button type="button" variant="ghost" disabled={busy}
          onClick={() => { setToken(''); setPassword(''); setError(null) }}>{messages.system.cancelEdit}</Button>
      </form></details>
      <details className="text-sm"><summary className="cursor-pointer focus-ring">{messages.auth.deleteTitle}</summary>
      <div className="mt-3 space-y-3">
      <p className="text-xs text-muted-foreground">{messages.auth.deleteHelp}</p>
      <Button type="button" variant="outline" disabled={busy} onClick={() => { if (window.confirm(messages.auth.deleteHelp)) void remove() }}>
        {messages.auth.deleteCredentials}
      </Button></div></details>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {saved && <p role="status" className="text-sm">{messages.auth.saved}</p>}
  </div>
}
