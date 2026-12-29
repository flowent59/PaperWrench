import { useQueryClient } from '@tanstack/react-query'
import { Fragment, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'

import { ApiError, authApi } from '@/api/client'
import type { AuthOptions, AuthSession } from '@/api/types'
import { AppVersion } from '@/components/app-version'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { getLocale, messages, setLocale as activateLocale, type Locale } from '@/i18n/messages'
import { errorMessage } from '@/i18n/errors'
import { AuthContext, type AuthContextValue } from '@/auth-context'

function LoginPage({ locale, onLocaleChange, onLogin }: {
  locale: Locale
  onLocaleChange: (locale: Locale) => void
  onLogin: (session: AuthSession) => void
}) {
  const [token, setToken] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [options, setOptions] = useState<AuthOptions | null>(null)
  const [mode, setMode] = useState<'signIn' | 'create' | 'recover'>('signIn')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const m = messages.auth

  useEffect(() => {
    let active = true
    void authApi.options().then((value) => { if (active) setOptions(value) })
      // Offer everything: the server still decides, and explains a refusal.
      .catch(() => { if (active) setOptions({ accounts_available: true, registration_open: true }) })
    return () => { active = false }
  }, [])

  function show(next: typeof mode) {
    setMode(next); setToken(''); setPassword(''); setError(null)
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    setSubmitting(true)
    setError(null)
    try {
      onLogin(mode === 'signIn'
        ? await authApi.login(username, password)
        : await authApi.register(token, password, locale))
      setToken('')
      setPassword('')
    } catch (cause) {
      setError(mode !== 'signIn' && cause instanceof ApiError && cause.code === 'AUTH_INVALID_CREDENTIALS'
        ? m.tokenRefused : errorMessage(cause, m.unreachable))
    } finally {
      setSubmitting(false)
    }
  }

  const text = {
    signIn: { title: m.title, help: m.description, submit: m.signIn, busy: m.signingIn },
    create: { title: m.createTitle, help: m.createHelp, submit: m.create, busy: m.creating },
    recover: { title: m.recoverTitle, help: m.recoverHelp, submit: m.recover, busy: m.signingIn },
  }[mode]
  const field = 'w-full rounded-md border border-input bg-background px-3 py-2'

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
            <span>{messages.locale.language}</span>
            <select aria-label={messages.locale.language} className="rounded border border-input bg-background px-2 py-1"
              onChange={(event) => onLocaleChange(event.target.value as Locale)} value={locale}>
              <option value="en">{messages.locale.english}</option>
              <option value="fr">{messages.locale.french}</option>
            </select>
          </label>
          <CardTitle>{text.title}</CardTitle>
          <CardDescription>{text.help}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {options && !options.accounts_available
            ? <p className="text-sm text-destructive" role="alert">{m.keyMissing}</p>
            : <form className="space-y-4" onSubmit={submit}>
              {mode === 'signIn' ? <label className="block space-y-2 text-sm font-medium">
                <span>{m.username}</span>
                <input autoComplete="username" autoFocus className={field} key="username"
                  required maxLength={255} value={username} onChange={(event) => setUsername(event.target.value)} />
              </label> : <div className="space-y-1">
                <label className="block space-y-2 text-sm font-medium">
                  <span>{m.token}</span>
                  <input autoComplete="off" autoFocus className={`${field} font-mono text-sm`} key="token"
                    name="paperless-token" type="password" aria-describedby="token-help"
                    required maxLength={4096} value={token} onChange={(event) => setToken(event.target.value)} />
                </label>
                <p id="token-help" className="text-xs text-muted-foreground">{m.tokenHelp}</p>
              </div>}
              <label className="block space-y-2 text-sm font-medium">
                <span>{mode === 'signIn' ? m.password : m.newPassword}</span>
                <input type="password" autoComplete={mode === 'signIn' ? 'current-password' : 'new-password'}
                  className={field} required minLength={mode === 'signIn' ? 1 : 12} maxLength={1024} value={password}
                  onChange={(event) => setPassword(event.target.value)} />
              </label>
              {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
              <Button className="w-full" type="submit"
                disabled={submitting || !password || !(mode === 'signIn' ? username : token.trim())}>
                {submitting ? text.busy : text.submit}
              </Button>
              {mode === 'signIn' ? <>
                {options?.registration_open && <Button className="w-full" type="button" variant="outline"
                  disabled={submitting} onClick={() => show('create')}>{m.create}</Button>}
                <Button className="w-full" type="button" variant="ghost" disabled={submitting}
                  onClick={() => show('recover')}>{m.forgotten}</Button>
                {options && !options.registration_open
                  && <p className="text-xs text-muted-foreground">{m.closed}</p>}
              </> : <Button className="w-full" type="button" variant="ghost" disabled={submitting}
                onClick={() => show('signIn')}>{m.backToSignIn}</Button>}
            </form>}
          <AppVersion className="text-center text-xs text-muted-foreground" />
        </CardContent>
      </Card>
    </main>
  )
}

export function AuthGate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSession | null | undefined>(undefined)
  const [locale, setLocaleState] = useState<Locale>(getLocale)
  const queryClient = useQueryClient()

  function applyLocale(next: Locale) {
    activateLocale(next)
    setLocaleState(next)
  }

  useEffect(() => {
    let active = true
    void authApi.me().then((value) => {
      if (!active) return
      const preferred = value.locale ?? getLocale()
      activateLocale(preferred)
      setLocaleState(preferred)
      setSession({ ...value, locale: preferred })
    }).catch(() => active && setSession(null))
    const unauthorized = () => {
      queryClient.clear()
      setSession(null)
    }
    const updated = (event: Event) => setSession((event as CustomEvent<AuthSession>).detail)
    window.addEventListener('paperwrench:session-updated', updated)
    window.addEventListener('paperwrench:unauthorized', unauthorized)
    return () => {
      active = false
      window.removeEventListener('paperwrench:unauthorized', unauthorized)
      window.removeEventListener('paperwrench:session-updated', updated)
    }
  }, [queryClient])

  const value = useMemo<AuthContextValue | null>(() => session ? ({
    session,
    locale,
    changeLocale: async (next) => {
      await authApi.updateLocale(next)
      applyLocale(next)
      setSession((current) => current ? { ...current, locale: next } : current)
    },
    logout: async () => {
      try { await authApi.logout() } finally {
        queryClient.clear()
        setSession(null)
      }
    },
  }) : null, [locale, queryClient, session])

  if (session === undefined) {
    return <main className="flex min-h-screen items-center justify-center">{messages.auth.checking}</main>
  }
  if (!value) {
    return <LoginPage locale={locale} onLocaleChange={applyLocale} onLogin={(next) => {
      const preferred = next.locale ?? locale
      applyLocale(preferred)
      setSession({ ...next, locale: preferred })
    }} />
  }
  return <AuthContext.Provider value={value}>
    <Fragment key={locale}>{children}</Fragment>
  </AuthContext.Provider>
}
