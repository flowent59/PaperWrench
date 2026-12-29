import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { notificationsApi } from '@/api/client'
import type { NotificationState } from '@/api/types'
import { errorCodeMessage } from '@/i18n/errors'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { NotificationSettings } from './notification-settings'

const m = messages.notifications
const SAVED: NotificationState = { available: true, settings: {
  kind: 'json', host: 'home.example', on_finished: true, on_failed: true, on_approval: false,
  last_sent_at: null, last_error: null,
} }

function show(state: NotificationState) {
  const read = vi.spyOn(notificationsApi, 'read').mockResolvedValue(state)
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <NotificationSettings />
  </QueryClientProvider>)
  return read
}

afterEach(() => vi.restoreAllMocks())

it('saves an address without ever showing it again', async () => {
  const read = show({ available: true, settings: null })
  const save = vi.spyOn(notificationsApi, 'save').mockImplementation(async () => {
    read.mockResolvedValue(SAVED)
    return SAVED
  })
  const user = userEvent.setup()
  await user.type(await screen.findByLabelText(m.address), 'https://home.example/api/webhook/secret')
  await user.click(screen.getByLabelText(m.approval))
  await user.click(screen.getByRole('button', { name: m.save }))
  expect(save).toHaveBeenCalledWith({ kind: 'json', on_finished: true, on_failed: true, on_approval: false },
    'https://home.example/api/webhook/secret')
  expect(await screen.findByText(new RegExp(fillIn(m.keep, { host: 'home.example' })))).toBeInTheDocument()
  expect(screen.getByLabelText(m.address)).toHaveValue('')
})

it('tests only what is saved and explains a failure', async () => {
  const read = show(SAVED)
  const test = vi.spyOn(notificationsApi, 'test').mockImplementation(async () => {
    read.mockResolvedValue({ ...SAVED, settings: { ...SAVED.settings!, last_error: 'NOTIFICATION_REFUSED' } })
    return { error_code: 'NOTIFICATION_REFUSED' }
  })
  const user = userEvent.setup()
  const button = await screen.findByRole('button', { name: m.test })
  await user.click(screen.getByLabelText(m.approval))
  expect(button).toBeDisabled()
  await user.click(screen.getByLabelText(m.approval))
  await user.click(button)
  expect(test).toHaveBeenCalledOnce()
  expect(await screen.findByRole('alert')).toHaveTextContent(errorCodeMessage('NOTIFICATION_REFUSED'))
  expect(screen.queryByText(m.testSent)).not.toBeInTheDocument()
})

it('says why notifications are unavailable', async () => {
  show({ available: false, settings: null })
  expect(await screen.findByText(m.unavailable)).toBeInTheDocument()
  expect(screen.queryByLabelText(m.address)).not.toBeInTheDocument()
})
