import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AccountSettings } from '@/account-settings'
import { ApiError, authApi, systemApi } from '@/api/client'
import type { AuthSession } from '@/api/types'
import { AuthGate } from '@/auth'
import { useAuth } from '@/auth-context'
import { messages, setLocale } from '@/i18n/messages'

const session: AuthSession = {
  user_id: 42, username: 'alice', display_name: 'Alice', locale: 'en',
  csrf_token: 'csrf-test', expires_at: '2030-01-01T00:00:00Z',
}

function Content() {
  const { session: current } = useAuth()
  return <><p>signed in: {current.username}</p><AccountSettings /></>
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><AuthGate><Content /></AuthGate></QueryClientProvider>)
}

beforeEach(() => {
  setLocale('en')
  vi.spyOn(authApi, 'me').mockRejectedValue(new Error('No session'))
  vi.spyOn(authApi, 'options').mockResolvedValue({ accounts_available: true, registration_open: true })
  vi.spyOn(authApi, 'login').mockResolvedValue(session)
  vi.spyOn(authApi, 'register').mockResolvedValue(session)
  vi.spyOn(systemApi, 'health').mockResolvedValue({
    status: 'ok', version: '9.8.7', database: 'ok', jobs: 'ok', scheduler: 'ok',
  })
  vi.spyOn(authApi, 'replaceCredentials').mockResolvedValue(session)
  vi.spyOn(authApi, 'deleteCredentials').mockResolvedValue(undefined)
})

afterEach(() => { cleanup(); vi.restoreAllMocks(); setLocale('en') })

describe('local accounts', () => {
  it.each(['en', 'fr'] as const)('asks for the Paperless token only to create the account (%s)', async (locale) => {
    setLocale(locale)
    const user = userEvent.setup()
    mount()
    const create = await screen.findByRole('button', { name: messages.auth.create })
    expect(screen.queryByLabelText(messages.auth.token)).not.toBeInTheDocument()
    await user.click(create)
    expect(screen.queryByLabelText(messages.auth.username)).not.toBeInTheDocument()
    await user.type(screen.getByLabelText(messages.auth.token), 'private-paperless-token')
    await user.type(screen.getByLabelText(messages.auth.newPassword), 'local-long-password')
    await user.click(screen.getByRole('button', { name: messages.auth.create }))
    await waitFor(() => expect(authApi.register).toHaveBeenCalledWith(
      'private-paperless-token', 'local-long-password', locale))
    expect(await screen.findByText('signed in: alice')).toBeInTheDocument()
  })

  it('signs in with the local account and clears secrets when changing form', async () => {
    vi.mocked(authApi.login).mockRejectedValue(new ApiError(401, { code: 'AUTH_INVALID_CREDENTIALS' }))
    const user = userEvent.setup()
    mount()
    await user.type(await screen.findByLabelText(messages.auth.username), 'alice')
    await user.type(screen.getByLabelText(messages.auth.password), 'local-long-password')
    await user.click(screen.getByRole('button', { name: messages.auth.signIn }))
    expect(await screen.findByRole('alert')).toHaveTextContent(messages.errors.codes.AUTH_INVALID_CREDENTIALS)
    expect(authApi.login).toHaveBeenCalledWith('alice', 'local-long-password')
    await user.click(screen.getByRole('button', { name: messages.auth.forgotten }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByLabelText(messages.auth.newPassword)).toHaveValue('')
  })

  it('keeps recovery but not creation when registration is closed', async () => {
    vi.mocked(authApi.options).mockResolvedValue({ accounts_available: true, registration_open: false })
    const user = userEvent.setup()
    mount()
    expect(await screen.findByText(messages.auth.closed)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: messages.auth.create })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: messages.auth.forgotten }))
    await user.type(screen.getByLabelText(messages.auth.token), 'new-paperless-token')
    await user.type(screen.getByLabelText(messages.auth.newPassword), 'another-long-password')
    await user.click(screen.getByRole('button', { name: messages.auth.recover }))
    await waitFor(() => expect(authApi.register).toHaveBeenCalledWith(
      'new-paperless-token', 'another-long-password', 'en'))
  })

  it('explains a missing master key instead of offering a form that cannot work', async () => {
    vi.mocked(authApi.options).mockResolvedValue({ accounts_available: false, registration_open: true })
    mount()
    expect(await screen.findByRole('alert')).toHaveTextContent('PAPERWRENCH_CREDENTIAL_KEY')
    expect(screen.queryByLabelText(messages.auth.password)).not.toBeInTheDocument()
  })

  it('shows the version the server runs before signing in', async () => {
    mount()
    expect(await screen.findByText('Version 9.8.7')).toBeInTheDocument()
  })

  it('replaces saved credentials and clears the secret fields', async () => {
    vi.mocked(authApi.me).mockResolvedValue(session)
    const user = userEvent.setup()
    mount()
    await user.click(await screen.findByText(messages.auth.changeAccess))
    await user.type(await screen.findByLabelText(messages.auth.token), 'replacement-token')
    await user.type(screen.getByLabelText(messages.auth.newPassword), 'replacement-password')
    await user.click(screen.getByRole('button', { name: messages.auth.saveCredentials }))
    expect(await screen.findByRole('status')).toHaveTextContent(messages.auth.saved)
    expect(authApi.replaceCredentials).toHaveBeenCalledWith('replacement-token', 'replacement-password')
    expect(screen.getByLabelText(messages.auth.token)).toHaveValue('')
    expect(screen.getByLabelText(messages.auth.newPassword)).toHaveValue('')
  })

  it('deletes the account only once confirmed', async () => {
    vi.mocked(authApi.me).mockResolvedValue(session)
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true)
    const user = userEvent.setup()
    mount()
    await user.click(await screen.findByText(messages.auth.deleteTitle))
    const remove = screen.getByRole('button', { name: messages.auth.deleteCredentials })
    await user.click(remove)
    expect(authApi.deleteCredentials).not.toHaveBeenCalled()
    await user.click(remove)
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(authApi.deleteCredentials).toHaveBeenCalledOnce()
  })
})
