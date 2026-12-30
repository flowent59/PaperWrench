import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { job, mockApi, preview, renderPage, type Call } from '@/components/scans/test-utils'
import { messages } from '@/i18n/messages'

import { SuggestionsPage } from '.'

const m = messages.suggestions
const status = { enabled: true, host: 'ollama:11434', model: 'tiny', masking: true,
  max_characters: 8000, remaining_today: 42 }
const candidate = (id: number) => ({ document_id: id, title: `Invoice ${id}`, field_ids: [1, 4],
  text: `Text of ${id} [masked]`, shortened: false, masked: 1 })
const answer = (id: number) => ({ document_id: id, revision: `r${id}`, items: [
  { field_id: 1, value: `FA-${id}`, evidence: `Ref FA-${id}`, literal: true, rejection: null },
  { field_id: 4, value: 'opt-1', evidence: 'looks fine', literal: false, rejection: null }] })
function setup(routes: Record<string, unknown> = {}, at: Parameters<typeof renderPage>[1] = '/suggestions') {
  const calls = mockApi({
    'GET /suggestions/status': status,
    'GET /metadata/custom-fields': [
      { id: 1, name: 'Invoice number', data_type: 'string', extra_data: {} },
      { id: 4, name: 'Category', data_type: 'select', extra_data: {} },
      { id: 9, name: 'Linked documents', data_type: 'documentlink', extra_data: {} }],
    'POST /suggestions/candidates': { total: 200, examined: 100, items: [candidate(7), candidate(8)] },
    'POST /suggestions/documents/7': answer(7), 'POST /suggestions/documents/8': answer(8),
    'POST /suggestions/previews': preview(), 'POST /suggestions/apply': job(), 'GET /jobs/31': job(),
    'GET /previews/p1/documents': { page: 1, page_size: 25, total: 0, page_count: 1, items: [] },
    'DELETE /previews/p1': undefined, ...routes,
  })
  return { calls, page: renderPage(<SuggestionsPage />, at), user: userEvent.setup() }
}
type User = ReturnType<typeof userEvent.setup>

async function prepare(user: User) {
  await user.click(await screen.findByRole('checkbox', { name: 'Invoice number' }))
  await user.click(screen.getByRole('checkbox', { name: 'Category' }))
  await user.click(screen.getByRole('button', { name: m.prepare }))
}
async function agreeAndAsk(user: User) {
  await user.click(await screen.findByRole('checkbox', { name: 'I agree to send these texts to ollama:11434 (model tiny).' }))
  await user.click(screen.getByRole('button', { name: m.ask }))
}
const asked = (calls: Call[]) => calls.filter(call => call.path.startsWith('/suggestions/documents/')).map(call => call.path)

afterEach(() => { vi.unstubAllGlobals() })

describe('AI suggestions', () => {
  it('explains that nothing is configured and offers nothing to send', async () => {
    const { calls } = setup({ 'GET /suggestions/status': { ...status, enabled: false, host: null, model: null } })
    expect(await screen.findByText(m.disabledTitle)).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(calls.every(call => call.method === 'GET')).toBe(true)
  })

  it('shows the exact text and sends nothing before the agreement', async () => {
    const { calls, user } = setup()
    await prepare(user)
    expect(await screen.findByText('Text of 7 [masked]')).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: 'Linked documents' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: m.ask })).toBeDisabled()
    expect(asked(calls)).toEqual([])
    await agreeAndAsk(user)
    await screen.findByText('Invoice 8')
    expect(calls.find(call => call.path === '/suggestions/documents/7')?.body).toEqual({
      field_ids: [1, 4], host: 'ollama:11434', model: 'tiny' })
  })

  it('ticks nothing in advance and previews only the kept values', async () => {
    const { calls, page, user } = setup()
    await prepare(user)
    await agreeAndAsk(user)
    await screen.findByRole('checkbox', { name: 'Keep Invoice number: FA-8' })
    for (const box of screen.getAllByRole('checkbox', { name: /^Keep /u })) expect(box).not.toBeChecked()
    expect(screen.getAllByRole('checkbox', { name: 'Keep Category: Approved' })).toHaveLength(2)
    await waitFor(() => expect(screen.getByRole('button', { name: m.preview })).toBeDisabled())
    expect(screen.getAllByText(m.deduced)).toHaveLength(2)
    expect(screen.getAllByText(m.literal)).toHaveLength(2)
    await user.click(screen.getByRole('checkbox', { name: 'Keep Invoice number: FA-8' }))
    await user.click(screen.getByRole('button', { name: m.preview }))
    const yes = await screen.findByRole('button', { name: messages.modify.yes })
    expect(calls.some(call => call.path === '/suggestions/apply')).toBe(false)
    await waitFor(() => expect(yes).toBeEnabled())
    await user.click(yes)
    expect(await screen.findByText(messages.change.done(1, '1'))).toBeInTheDocument()
    expect(calls.find(call => call.path === '/suggestions/previews')?.body).toEqual({ documents: [
      { document_id: 8, revision: 'r8', values: [{ field_id: 1, value: 'FA-8' }] }] })
    page.unmount()
    expect(calls.some(call => call.method === 'DELETE')).toBe(false)
  })

  it('stops after the current document and does not ask about it again', async () => {
    let finish = (_value: unknown) => {}
    const { calls, user } = setup()
    const original = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/suggestions/documents/7')) await new Promise(resolve => { finish = resolve })
      return original(input, init)
    }))
    await prepare(user)
    await agreeAndAsk(user)
    await user.click(await screen.findByRole('button', { name: m.stop }))
    finish(null)
    await screen.findByText('Invoice 7')
    await waitFor(() => expect(screen.getByRole('button', { name: m.ask })).toBeEnabled())
    expect(asked(calls)).toEqual(['/suggestions/documents/7'])
    await user.click(screen.getByRole('button', { name: m.ask }))
    await screen.findByText('Invoice 8')
    expect(asked(calls)).toEqual(['/suggestions/documents/7', '/suggestions/documents/8'])
  })

  it('forgets results and the retained preview when the choice changes', async () => {
    const { calls, user } = setup()
    await prepare(user)
    await agreeAndAsk(user)
    await user.click(await screen.findByRole('checkbox', { name: 'Keep Invoice number: FA-8' }))
    await user.click(screen.getByRole('button', { name: m.preview }))
    await screen.findByRole('button', { name: messages.modify.yes })
    await user.click(screen.getByRole('checkbox', { name: 'Category' }))
    expect(screen.queryByRole('button', { name: messages.modify.yes })).not.toBeInTheDocument()
    await waitFor(() => expect(calls.some(call => call.method === 'DELETE')).toBe(true))
  })

  it('opens on the field and the documents of the page that led here', async () => {
    const query = { search: { mode: 'title' as const, text: 'invoice' } }
    const { calls, user } = setup({}, { pathname: '/suggestions', state: { query, fieldId: 4 } })
    expect(await screen.findByRole('checkbox', { name: 'Category' })).toBeChecked()
    await user.click(screen.getByRole('button', { name: m.prepare }))
    await waitFor(() => expect(calls.find(call => call.path === '/suggestions/candidates')?.body)
      .toEqual({ targets: { source: 'dataset', query }, field_ids: [4] }))
  })
})

describe('AI suggestion failures', () => {
  function failing(code: string) {
    const page = setup()
    const original = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith('/suggestions/documents/7')
        ? new Response(JSON.stringify({ error: { code, message: 'x', retryable: false } }), { status: 502,
          headers: { 'Content-Type': 'application/json' } })
        : original(input, init)))
    return page
  }

  it('goes on after an answer that concerns one document', async () => {
    const { user } = failing('AI_INVALID_ANSWER')
    await prepare(user)
    await agreeAndAsk(user)
    expect(await screen.findByText(messages.errors.codes.AI_INVALID_ANSWER)).toBeInTheDocument()
    expect(await screen.findByRole('checkbox', { name: 'Keep Invoice number: FA-8' })).toBeInTheDocument()
  })

  it('stops when the provider itself fails', async () => {
    const { calls, user } = failing('AI_REFUSED')
    await prepare(user)
    await agreeAndAsk(user)
    expect(await screen.findByText(messages.errors.codes.AI_REFUSED)).toBeInTheDocument()
    expect(asked(calls)).toEqual([])
    expect(screen.queryByText(m.resultsTitle)).not.toBeInTheDocument()
  })
})
