/** Whether people without an account may create one: the same for everyone. */

import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { authApi } from '@/api/client'
import { errorMessage } from '@/i18n/errors'
import { messages } from '@/i18n/messages'

const registrationKey = ['registration'] as const

export function RegistrationSettings() {
  const cache = useQueryClient()
  const setting = useQuery({ queryKey: registrationKey, queryFn: authApi.registration })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const m = messages.auth
  const view = setting.data

  async function change(open: boolean) {
    setBusy(true); setError('')
    try { cache.setQueryData(registrationKey, await authApi.setRegistration(open)) }
    catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }

  return <section className="space-y-3 rounded-lg border p-4 md:col-span-2" aria-label={m.registration}>
    <h2 className="text-lg font-medium">{m.registration}</h2>
    {view && <label className="flex items-center gap-3">
      <input type="checkbox" role="switch" checked={view.open} disabled={busy || !view.can_change}
        onChange={(event) => void change(event.target.checked)}
        className="focus-ring relative h-5 w-9 shrink-0 cursor-pointer appearance-none rounded-full bg-muted-foreground/60 transition-colors before:absolute before:left-0.5 before:top-0.5 before:h-4 before:w-4 before:rounded-full before:bg-background before:transition-transform checked:bg-primary checked:before:translate-x-4 disabled:cursor-not-allowed disabled:opacity-60" />
      <span>{m.registrationSwitch}</span>
    </label>}
    <p className="text-sm text-muted-foreground">{m.registrationHelp}</p>
    {view && !view.can_change && <p className="text-sm text-muted-foreground">{m.registrationAdmin}</p>}
    {(error || setting.isError) && <p role="alert" className="text-sm text-destructive">
      {error || errorMessage(setting.error)}</p>}
  </section>
}
