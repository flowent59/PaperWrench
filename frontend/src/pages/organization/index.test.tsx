import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { OrganizationDraft, PlanItem } from '@/api/types'
import { AuthContext } from '@/auth-context'
import { mockApi, renderPage } from '@/components/scans/test-utils'
import { errorCodeMessage } from '@/i18n/errors'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { OrganizationPage } from '.'

const m = messages.organization
const item = (change: Partial<PlanItem>): PlanItem => ({ kind: 'document_type', name: 'Invoice', data_type: null,
  existing_id: null, documents: 3, seen_as: [], kept: true, ...change })
const DRAFT: OrganizationDraft = { source: 'ai', total: 250, read: 3, items: [item({ seen_as: ['Bill'] }),
  item({ name: 'Letter', existing_id: 4 }), item({ kind: 'custom_field', name: 'Total', data_type: 'monetary' })] }
const sent = (id: number) => ({ document_id: id, title: `scan ${id}`, text: `text ${id}`, shortened: false, masked: 0 })
const reading = (id: number) => ({ document_id: id, kind: 'Invoice', subject: null, details: [] })
const refused = (code: string) => new Response(JSON.stringify({ error: { code, message: 'no' } }), { status: 502 })
const BASE = {
  'GET /organization/draft': null, 'PUT /organization/draft': undefined, 'DELETE /organization/draft': undefined,
  'GET /organization/overview': { documents: 250, without_type: 40, tags_used_once: 6, close_names: 2 },
  'GET /suggestions/status': { enabled: true, host: 'ai.lan', model: 'tiny', masking: true, max_characters: 8000, remaining_today: 90 },
  'POST /organization/sample': { total: 250, items: [sent(1), sent(2), sent(3)] },
}

/** The shared pretend server only answers 200. */
function failing(path: string, answers: Response[]) {
  const next = globalThis.fetch
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const answer = String(input).endsWith(path) ? answers.shift() : undefined
    return answer ? Promise.resolve(answer) : next(input, init)
  }))
}

function show() {
  renderPage(<AuthContext.Provider value={{ locale: 'en', changeLocale: vi.fn(), logout: vi.fn(),
    session: { user_id: 1, username: 'a', display_name: 'A', locale: 'en', csrf_token: '', expires_at: '2099-01-01T00:00:00Z' },
  }}><OrganizationPage /></AuthContext.Provider>)
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function open() { this.open = true }
  HTMLDialogElement.prototype.close = function close() { this.open = false }
})
afterEach(() => vi.unstubAllGlobals())

it('sends nothing before the texts are shown, skips an unreadable one, then proposes', async () => {
  const calls = mockApi({ ...BASE, 'POST /organization/documents/1': reading(1), 'POST /organization/documents/3': reading(3),
    'POST /organization/proposal': { items: DRAFT.items } })
  failing('/organization/documents/2', [refused('AI_INVALID_ANSWER')])
  show()
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: new RegExp(m.fromDocuments) }))
  await user.click(screen.getByRole('button', { name: m.pick }))
  expect(await screen.findByText('text 1')).toBeInTheDocument()
  expect(calls.some(call => call.path.startsWith('/organization/documents'))).toBe(false)
  await user.click(screen.getByRole('button', { name: m.send(3, '3') }))
  expect(await screen.findByRole('heading', { name: m.reviewTitle })).toBeInTheDocument()
  expect(calls.find(call => call.path === '/organization/proposal')?.body).toEqual({
    host: 'ai.lan', model: 'tiny', language: 'en', readings: [reading(1), reading(3)] })
  expect(calls.find(call => call.method === 'PUT')?.body).toEqual({ ...DRAFT, read: 2 })
})

it('stops at an error that concerns every document, and resumes without reading twice', async () => {
  const calls = mockApi({ ...BASE, 'POST /organization/documents/1': reading(1), 'POST /organization/documents/2': reading(2),
    'POST /organization/documents/3': reading(3), 'POST /organization/proposal': { items: [] } })
  failing('/organization/documents/2', [refused('AI_UNREACHABLE')])
  show()
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: new RegExp(m.fromDocuments) }))
  await user.click(screen.getByRole('button', { name: m.pick }))
  await user.click(await screen.findByRole('button', { name: m.send(3, '3') }))
  expect(await screen.findByRole('alert')).toHaveTextContent(errorCodeMessage('AI_UNREACHABLE'))
  expect(screen.getByRole('button', { name: m.useRead(1, '1') })).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: m.resume }))
  expect(await screen.findByText(m.noProposal)).toBeInTheDocument()
  expect(calls.filter(call => call.path === '/organization/documents/1')).toHaveLength(1)
})

it('starts from a ready-made base and recognizes what Paperless has', async () => {
  const calls = mockApi({ ...BASE, 'GET /suggestions/status': { enabled: false },
    'GET /metadata/document-types': [{ id: 9, name: 'invoice' }] })
  show()
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: new RegExp(m.fromDocuments) }))
  expect(screen.getByRole('link', { name: m.openSettings })).toHaveAttribute('href', '/settings')
  await user.click(screen.getByRole('button', { name: new RegExp(m.fromStarter) }))
  await user.click(screen.getByLabelText(m.starter.home.name))
  await user.click(screen.getByLabelText(m.starter.vehicle.name))
  await user.click(screen.getByRole('button', { name: m.seeProposal }))
  expect(await screen.findByText(fillIn(m.already, { names: 'invoice' }))).toBeInTheDocument()
  const { items } = calls.find(call => call.method === 'PUT')!.body as OrganizationDraft
  expect(items.filter(one => one.name === 'Total amount')).toEqual([
    item({ kind: 'custom_field', name: 'Total amount', data_type: 'monetary', documents: 0 })])
})

it('renames, sets aside and adds, then creates only what is kept', async () => {
  const calls = mockApi({ ...BASE, 'GET /organization/draft': DRAFT, 'POST /organization/create': { items: [
    { kind: 'document_type', name: 'Bill', status: 'created' }, { kind: 'tag', name: 'Bank', status: 'forbidden' }] } })
  show()
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: fillIn(m.renameLabel, { name: 'Invoice' }) }))
  const input = screen.getByLabelText(fillIn(m.newName, { name: 'Invoice' }))
  await user.clear(input)
  await user.type(input, 'letter{Enter}')
  expect(screen.getByRole('alert')).toHaveTextContent(m.taken)
  await user.clear(input)
  await user.type(input, 'Bill{Enter}')
  await user.click(screen.getByRole('button', { name: fillIn(m.removeLabel, { name: 'Total' }) }))
  await user.type(screen.getByLabelText(m.addLabel.tag), 'Bank{Enter}')
  await user.click(screen.getByRole('button', { name: m.create(2, '2') }))
  expect(calls.some(call => call.path === '/organization/create')).toBe(false)
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: m.createConfirm }))
  expect(await screen.findByText(m.created(1, '1'))).toBeInTheDocument()
  expect(screen.getByText(new RegExp(m.failed.forbidden))).toBeInTheDocument()
  expect(calls.find(call => call.path === '/organization/create')?.body).toEqual({ items: [
    { kind: 'document_type', name: 'Bill', data_type: null }, { kind: 'tag', name: 'Bank', data_type: null }] })
  // Only what failed is kept for another try.
  await waitFor(() => expect((calls.filter(call => call.method === 'PUT').at(-1)?.body as OrganizationDraft).items
    .map(one => one.name)).toEqual(['Bank']))
})
