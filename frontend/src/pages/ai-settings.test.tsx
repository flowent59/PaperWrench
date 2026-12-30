import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import type { AiSettingsView } from '@/api/types'
import { mockApi, renderPage } from '@/components/scans/test-utils'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { AiSettings } from './ai-settings'

const m = messages.ai
const NONE: AiSettingsView = { editable: true, source: 'none', url: null, model: null, has_key: false,
  daily_documents: 100, timeout: 120 }
const SAVED: AiSettingsView = { ...NONE, source: 'saved', url: 'http://ai.lan:11434/v1', model: 'tiny:latest', has_key: true }

afterEach(() => vi.unstubAllGlobals())

it('finds the models of an address, saves one and tests it', async () => {
  const calls = mockApi({ 'GET /ai-settings': NONE, 'POST /ai-settings/models': { names: ['big', 'tiny:latest'] },
    'PUT /ai-settings': SAVED, 'POST /ai-settings/test': { seconds: 2.5 } })
  renderPage(<AiSettings />)
  const user = userEvent.setup()
  await user.type(await screen.findByLabelText(new RegExp(m.address)), 'http://ai.lan:11434')
  await user.type(screen.getByLabelText(new RegExp(m.key.slice(0, 10))), 'secret')
  await user.click(screen.getByRole('button', { name: m.find }))
  await user.selectOptions(await screen.findByRole('combobox', { name: m.model }), 'tiny:latest')
  await user.click(screen.getByRole('button', { name: m.save }))
  expect(await screen.findByText(m.saved)).toBeInTheDocument()
  expect(calls.find(call => call.method === 'PUT')?.body).toEqual({ url: 'http://ai.lan:11434', key: 'secret',
    model: 'tiny:latest', daily_documents: 100, timeout: 120 })
  expect(screen.queryByDisplayValue('secret')).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: m.test }))
  expect(await screen.findByText(fillIn(m.tested, { seconds: '2.5' }))).toBeInTheDocument()
})

it('keeps the saved key unless asked to remove it', async () => {
  const calls = mockApi({ 'GET /ai-settings': SAVED, 'PUT /ai-settings': { ...SAVED, has_key: false } })
  renderPage(<AiSettings />)
  const user = userEvent.setup()
  await user.click(await screen.findByText(m.advanced))
  await user.type(screen.getByLabelText(new RegExp(m.daily)), '0')
  expect(screen.getByRole('button', { name: m.test })).toBeDisabled()
  await user.click(screen.getByRole('button', { name: m.save }))
  await waitFor(() => expect(calls.at(-1)?.method).toBe('PUT'))
  expect(calls.at(-1)?.body).toMatchObject({ key: null, daily_documents: 1000 })
})

it('shows others which model is used, without a form', async () => {
  mockApi({ 'GET /ai-settings': { ...SAVED, editable: false, url: null } })
  renderPage(<AiSettings />)
  expect(await screen.findByText(fillIn(m.current, { model: 'tiny:latest' }))).toBeInTheDocument()
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
})
