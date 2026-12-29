import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import type { JobView } from '@/api/types'
import { messages } from '@/i18n/messages'

import { JobControls } from './controls'
import { RetryReview } from './retry'

const m = messages.retry
const job = {
  id: 7, type: 'transform', status: 'partial', retryable: 2, counts: { ambiguous: 3 },
  resumable: false, pausable: false, stoppable: false, schedule_id: null,
} as unknown as JobView

function setup({ changed = 1, failure = 0 } = {}) {
  const refresh = vi.fn()
  const showUncertain = vi.fn()
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/jobs/7/retry-preview')) return new Response(JSON.stringify({
      id: 'preview', preview_token: 'opaque', version: 1, changed, unchanged: 0, errors: 1,
      expires_at: new Date(Date.now() + 60000).toISOString(), confirmed: false,
      target_fingerprint: 'targets', result_fingerprint: 'results', requires_external_race_ack: false,
    }), { status: 201 })
    if (url.includes('/documents?')) return new Response(JSON.stringify({ items: [{
      document_id: 1, title: 'Invoice', status: 'change', issue: null, excluded_operations: {},
      changes: [{ field: { source: 'core', name: 'title' }, before: { kind: 'present', raw: 'Old' },
        intended: { kind: 'present', raw: 'New' } }],
    }], page_count: 1 }))
    if (url.endsWith('/jobs/7/retry') && init?.method === 'POST') return failure
      ? new Response(JSON.stringify({ error: { code: failure === 409 ? 'PREVIEW_STALE' : 'INTERNAL_ERROR' } }), { status: failure })
      : new Response(JSON.stringify({ id: 8 }), { status: 201 })
    return new Response(null, { status: 204 })
  })
  vi.stubGlobal('fetch', mock)
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><RetryReview job={job} refresh={refresh} showUncertain={showUncertain} /></MemoryRouter>
  </QueryClientProvider>)
  return { mock, refresh, showUncertain }
}
afterEach(() => vi.unstubAllGlobals())

it('sends nothing before the new preview is reviewed and confirmed', async () => {
  const { mock, refresh, showUncertain } = setup()
  expect(mock).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: m.showUncertain }))
  expect(showUncertain).toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: m.preview }))
  await screen.findByText(/Old → New/)
  const confirm = screen.getByRole('button', { name: m.confirm })
  expect(confirm).toBeDisabled()
  fireEvent.click(screen.getByLabelText(m.acknowledge))
  fireEvent.click(confirm)
  await waitFor(() => expect(refresh).toHaveBeenCalled())
  const request = mock.mock.calls.find(([url]) => String(url).endsWith('/retry'))?.[1]
  expect(JSON.parse(String(request?.body))).toMatchObject({ preview_id: 'preview', acknowledge: true })
})

it('has nothing to confirm when every document is still refused', async () => {
  setup({ changed: 0 })
  fireEvent.click(screen.getByRole('button', { name: m.preview }))
  await screen.findByText(m.none)
  fireEvent.click(screen.getByLabelText(m.acknowledge))
  expect(screen.getByRole('button', { name: m.confirm })).toBeDisabled()
})

it.each([409, 500])('never repeats a refused or uncertain confirmation (%i)', async (failure) => {
  const { refresh } = setup({ failure })
  fireEvent.click(screen.getByRole('button', { name: m.preview }))
  await screen.findByText(/Old → New/)
  fireEvent.click(screen.getByLabelText(m.acknowledge))
  fireEvent.click(screen.getByRole('button', { name: m.confirm }))
  await screen.findAllByRole('alert')
  expect(screen.getByRole('button', { name: m.confirm })).toBeDisabled()
  expect(refresh).not.toHaveBeenCalled()
})

it.each([
  ['PAPERLESS_UNREACHABLE', messages.jobs.causes.PAPERLESS_UNREACHABLE],
  [null, messages.jobs.interrupted],
])('explains why a Job was interrupted (%s)', (interrupted_by, text) => {
  render(<MemoryRouter><JobControls refresh={() => {}}
    job={{ ...job, status: 'interrupted', resumable: true, interrupted_by }} /></MemoryRouter>)
  expect(screen.getByRole('status')).toHaveTextContent(text)
  expect(screen.getByRole('button', { name: messages.jobs.resume })).toBeEnabled()
})
