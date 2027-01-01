import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import type { AssistantKey, AssistantsView } from '@/api/types'
import { mockApi, renderPage } from '@/components/scans/test-utils'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { AssistantSettings } from './assistant-settings'

const m = messages.assistants
const key: AssistantKey = { id: 4, name: 'Claude', reads_text: true, created_at: '2027-01-01T10:00:00Z', last_used_at: null }

afterEach(() => vi.unstubAllGlobals())

it('warns before the text is allowed, and shows the key once', async () => {
  let state: AssistantsView = { allowed: true, keys: [], calls: [] }
  const calls = mockApi({ 'GET /assistants': () => state,
    'POST /assistants/keys': () => { state = { ...state, keys: [key] }; return { ...key, secret: 'pwk_secret' } },
    'DELETE /assistants/keys/4': () => { state = { ...state, keys: [] }; return undefined } })
  renderPage(<AssistantSettings />)
  const user = userEvent.setup()
  await user.type(await screen.findByLabelText(new RegExp(m.name)), 'Claude')
  expect(screen.getByText(m.warning)).toBeInTheDocument()
  await user.click(screen.getByLabelText(m.allowText))
  expect(screen.getByText(m.warningText)).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: m.create }))
  const created = within(await screen.findByRole('group', { name: m.createdTitle }))
  expect(created.getByLabelText(m.secret)).toHaveTextContent('pwk_secret')
  expect(created.getByLabelText(m.claudeCode)).toHaveTextContent(`${window.location.origin}/mcp --header "Authorization: Bearer pwk_secret"`)
  expect(calls.find(call => call.method === 'POST')?.body).toEqual({ name: 'Claude', reads_text: true })
  await user.click(screen.getByRole('button', { name: m.done }))
  expect(screen.queryByText('pwk_secret')).not.toBeInTheDocument()

  await user.click(screen.getByRole('button', { name: fillIn(m.revokeLabel, { name: 'Claude' }) }))
  expect(calls.some(call => call.method === 'DELETE')).toBe(false)
  await user.click(screen.getByRole('button', { name: m.revokeConfirm }))
  await waitFor(() => expect(screen.queryByText(m.neverUsed, { exact: false })).not.toBeInTheDocument())
})

it('names what was asked, and hides the form when the administrator closed it', async () => {
  mockApi({ 'GET /assistants': { allowed: false, keys: [], calls: [
    { id: 1, key_name: 'Claude', tool: 'read_document', documents: 1, succeeded: false, called_at: '2027-01-01T10:00:00Z' }] } })
  renderPage(<AssistantSettings />)
  expect(await screen.findByText(m.closed)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: m.create })).not.toBeInTheDocument()
  expect(screen.getByText(`${m.tools.read_document} (${m.refused})`)).toBeInTheDocument()
})
