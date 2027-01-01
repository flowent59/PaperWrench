import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import type { FilingItem, FilingView } from '@/api/types'
import { capabilities, CUSTOM_FIELDS, job, mockApi, PICKER_FIELDS, preview, renderPage, retitled, rowsPage } from '@/components/scans/test-utils'
import { errorCodeMessage } from '@/i18n/errors'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { FilingPage } from '.'

const m = messages.filing
const view = (change: Partial<FilingView>): FilingView => ({ source: 'ai', types: true, tags: true, field_ids: [1], replace: false,
  waiting: 0, proposed: 0, unsure: 0, failed: 0, kept: 0, ...change })
const proposed: FilingItem = { document_id: 7, title: 'Scan 7', status: 'proposed', error_code: null,
  current: { document_type: null, tag_ids: [] },
  proposal: { document_type: { id: 1, evidence: 'Invoice no 12' }, tags: [{ id: 3, evidence: 'Bank transfer' }],
    fields: [{ field_id: 1, value: 'F-12', evidence: 'no F-12' }] },
  choice: { kept: true, document_type: 1, tag_ids: [3], values: [{ field_id: 1, value: 'F-12' }] } }
const BASE = {
  'GET /suggestions/status': { enabled: true, host: 'ai.lan', model: 'tiny', masking: true, max_characters: 8000, remaining_today: 90 },
  'GET /filters/capabilities': capabilities(PICKER_FIELDS),
  'GET /metadata/document-types': [{ id: 1, name: 'Invoice' }, { id: 2, name: 'Contract' }],
  'GET /metadata/tags': [{ id: 3, name: 'Bank' }, { id: 4, name: 'Home' }],
  'GET /metadata/custom-fields': CUSTOM_FIELDS,
  'GET /filing/documents': { items: [proposed], total: 1, page_count: 1 },
  'PUT /filing/documents/7': undefined,
  'GET /filing/missing': [],
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function open() { this.open = true }
  HTMLDialogElement.prototype.close = function close() { this.open = false }
})
afterEach(() => vi.unstubAllGlobals())

it('starts from the documents without a type, and reads only once asked', async () => {
  let current: FilingView | null = null
  const calls = mockApi({ ...BASE, 'GET /filing': () => current,
    'POST /filing': () => { current = view({ waiting: 2 }); return { filing: current, matched: 2 } },
    'POST /filing/read': () => { current = view({ waiting: current!.waiting - 1, proposed: current!.proposed + 1, kept: 1 }); return current } })
  renderPage(<FilingPage />)
  const user = userEvent.setup()
  await user.click(await screen.findByLabelText('Invoice number'))
  const prepare = screen.getByRole('button', { name: m.prepare })
  await waitFor(() => expect(prepare).toBeEnabled())
  await user.click(prepare)
  const start = await screen.findByRole('button', { name: m.start })
  const asked = calls.find(call => call.method === 'POST' && call.path === '/filing')?.body
  expect(asked).toMatchObject({ types: true, tags: true, field_ids: [1], replace: false })
  expect(JSON.stringify(asked)).toContain('"name":"document_type"')
  expect(calls.some(call => call.path === '/filing/read')).toBe(false)
  await user.click(start)
  expect(await screen.findByRole('heading', { name: /Review/ })).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('heading', { name: m.readTitle })).not.toBeInTheDocument())
  expect(calls.filter(call => call.path === '/filing/read').map(call => call.body)).toEqual([
    { host: 'ai.lan', model: 'tiny', language: 'en' }, { host: 'ai.lan', model: 'tiny', language: 'en' }])
})

it('stops on a provider error and can be resumed', async () => {
  mockApi({ ...BASE, 'GET /filing': view({ waiting: 2 }) })
  const next = globalThis.fetch
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => String(input).endsWith('/filing/read')
    ? Promise.resolve(new Response(JSON.stringify({ error: { code: 'AI_UNREACHABLE', message: 'no' } }), { status: 502 }))
    : next(input, init)))
  renderPage(<FilingPage />)
  await userEvent.click(await screen.findByRole('button', { name: m.start }))
  expect(await screen.findByRole('alert')).toHaveTextContent(errorCodeMessage('AI_UNREACHABLE'))
  expect(screen.getByRole('button', { name: m.start })).toBeEnabled()
})

it('keeps each correction, then shows the result before writing it', async () => {
  const calls = mockApi({ ...BASE, 'GET /filing': view({ proposed: 1, kept: 1 }),
    'POST /filing/previews': preview(), 'GET /previews/p1/documents': rowsPage([retitled(7, 'a', 'b')]),
    'DELETE /previews/p1': undefined, 'POST /filing/apply': job(), 'GET /jobs/31': job() })
  renderPage(<FilingPage />)
  const user = userEvent.setup()
  const card = within((await screen.findByText('Scan 7')).closest('li')!)
  expect(card.getByText(fillIn(m.passage, { text: 'Invoice no 12' }))).toBeInTheDocument()
  await user.selectOptions(card.getByLabelText(fillIn(m.typeLabel, { title: 'Scan 7' })), 'Contract')
  await user.click(card.getByLabelText('Bank'))
  await user.selectOptions(card.getByLabelText(fillIn(m.addTagLabel, { title: 'Scan 7' })), 'Home')
  await user.click(card.getByRole('button', { name: fillIn(m.fixLabel, { field: 'Invoice number', title: 'Scan 7' }) }))
  const value = card.getByLabelText(messages.modify.valueLabel)
  await user.clear(value)
  await user.type(value, 'F-13')
  await user.click(card.getByRole('button', { name: m.keepValue }))
  await waitFor(() => expect(calls.filter(call => call.method === 'PUT').at(-1)?.body).toEqual({
    kept: true, document_type: 2, tag_ids: [4], values: [{ field_id: 1, value: 'F-13' }] }))

  await user.click(screen.getByRole('button', { name: m.preview(1, '1') }))
  const yes = await screen.findByRole('button', { name: messages.modify.yes })
  expect(calls.some(call => call.path === '/filing/apply')).toBe(false)
  await waitFor(() => expect(yes).toBeEnabled())
  await user.click(yes)
  await waitFor(() => expect(calls.find(call => call.path === '/filing/apply')?.body).toMatchObject({
    preview_id: 'p1', acknowledge: true }))
  expect(await screen.findByRole('button', { name: m.again })).toBeInTheDocument()
})

it('asks for names first when Paperless has none', async () => {
  mockApi({ ...BASE, 'GET /filing': null, 'GET /metadata/document-types': [], 'GET /metadata/tags': [] })
  renderPage(<FilingPage />)
  expect(await screen.findByRole('link', { name: m.organize })).toHaveAttribute('href', '/organization')
})

it('creates missing names only once confirmed, renamed or refused first', async () => {
  const n = messages.missing
  const seen = (kind: string, name: string, documents: number, change = {}) => ({ kind, name, documents, existing_id: null,
    data_type: null, examples: [{ document_id: 7, title: 'Scan 7' }], ...change })
  let left = [seen('document_type', 'Quote', 3), seen('document_type', 'Poem', 1), seen('tag', 'House', 2),
    seen('tag', 'Bank', 2, { existing_id: 3 }), seen('custom_field', 'Total', 2, { data_type: 'monetary' })]
  const calls = mockApi({ ...BASE, 'GET /filing': view({ unsure: 1 }), 'GET /filing/missing': () => left,
    'POST /filing/missing': () => { left = left.slice(1, 2); return { items: [
      { kind: 'document_type', name: 'Estimate', status: 'created' }, { kind: 'tag', name: 'House', status: 'forbidden' }] } } })
  renderPage(<FilingPage />)
  const user = userEvent.setup()
  // Seen once only: never ticked in advance.
  expect(await screen.findByLabelText(fillIn(n.keep, { name: 'Poem' }))).not.toBeChecked()
  const total = screen.getByLabelText(fillIn(n.keep, { name: 'Total' }))
  expect(total).not.toBeChecked()
  await user.click(total)
  const name = screen.getByLabelText(fillIn(n.name, { name: 'Quote' }))
  await user.clear(name)
  expect(screen.getByRole('button', { name: n.accept })).toBeDisabled()
  await user.type(name, 'Estimate')
  await user.click(screen.getByRole('button', { name: n.accept }))
  expect(calls.some(call => call.method === 'POST')).toBe(false)
  await user.click(screen.getByRole('button', { name: n.confirm }))
  expect(await screen.findByText(n.done)).toBeInTheDocument()
  expect(calls.find(call => call.method === 'POST')?.body).toEqual({ items: [
    { kind: 'document_type', proposed: 'Quote', name: 'Estimate', data_type: null },
    { kind: 'tag', proposed: 'House', name: 'House', data_type: null },
    { kind: 'tag', proposed: 'Bank', name: 'Bank', data_type: null },
    { kind: 'custom_field', proposed: 'Total', name: 'Total', data_type: 'monetary' }] })
  expect(screen.getByText(messages.organization.failed.forbidden, { exact: false })).toBeInTheDocument()
})
