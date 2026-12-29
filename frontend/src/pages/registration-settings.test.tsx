import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { ApiError, authApi } from '@/api/client'
import { messages } from '@/i18n/messages'
import { RegistrationSettings } from './registration-settings'

function mount() {
  render(<QueryClientProvider client={new QueryClient()}><RegistrationSettings /></QueryClientProvider>)
}

afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('lets an administrator close account creation, and shows a refusal', async () => {
  vi.spyOn(authApi, 'registration').mockResolvedValue({ open: true, can_change: true })
  const set = vi.spyOn(authApi, 'setRegistration').mockResolvedValueOnce({ open: false, can_change: true })
    .mockRejectedValueOnce(new ApiError(403, { code: 'AUTH_NOT_ADMIN' }))
  const user = userEvent.setup()
  mount()
  const toggle = await screen.findByRole('switch', { name: messages.auth.registrationSwitch })
  expect(toggle).toBeChecked()
  await user.click(toggle)
  await waitFor(() => expect(toggle).not.toBeChecked())
  expect(set).toHaveBeenCalledWith(false)
  await user.click(toggle)
  expect(await screen.findByRole('alert')).toHaveTextContent(messages.errors.codes.AUTH_NOT_ADMIN)
  expect(toggle).not.toBeChecked()
})

it('shows the setting without letting others change it', async () => {
  vi.spyOn(authApi, 'registration').mockResolvedValue({ open: false, can_change: false })
  mount()
  expect(await screen.findByRole('switch')).toBeDisabled()
  expect(screen.getByText(messages.auth.registrationAdmin)).toBeInTheDocument()
})
