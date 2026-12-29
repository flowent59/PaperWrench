import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import type { Transformation } from '@/api/types'
import { messages } from '@/i18n/messages'

import { SaveRule } from '@/pages/transformations/save-rule'

import { RulesPage } from './index'

afterEach(() => vi.unstubAllGlobals())

/** What the assistant receives when it is opened from a rule. */
function Assistant() {
  const { state } = useLocation()
  return <output>{JSON.stringify(state)}</output>
}

it('saves a filtered rule and requests its own mandatory preview', async () => {
  const spec: Transformation = {
    targets: { source: 'dataset', query: { search: { mode: 'title', text: 'invoice' } } },
    operations: [{ operation: 'set', field: { source: 'core', name: 'title' }, value: 'New' }],
  }
  const saved = { id: 7, name: 'Rename invoices', description: null, revision: 1,
    created_at: '2026-09-30T12:00:00Z', updated_at: '2026-09-30T12:00:00Z',
    definition: { target: { kind: 'filter', query: spec.targets.source === 'dataset'
      ? spec.targets.query : {} }, operations: spec.operations } }
  let rules: typeof saved[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    if (path.endsWith('/rules') && init?.method === 'POST') {
      rules = [saved]
      return new Response(JSON.stringify(saved), { status: 201 })
    }
    if (path.endsWith('/rules')) return new Response(JSON.stringify(rules))
    if (path.endsWith('/collections')) return new Response(JSON.stringify([]))
    if (path.endsWith('/rules/7/preview')) return new Response(JSON.stringify({
      id: 'a'.repeat(32), preview_token: 'token', transformation: spec,
      version: 1, created_at: saved.created_at,
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      matched: 1, evaluated: 1, changed: 1, unchanged: 0, errors: 0,
      selection_fingerprint: 's', spec_fingerprint: 'p', target_fingerprint: 't',
      result_fingerprint: 'r', confirmed: false,
    }), { status: 201 })
    if (path.includes('/previews/')) return new Response(JSON.stringify({
      items: [], page: 1, page_size: 25, total: 0, page_count: 0,
    }))
    return new Response(JSON.stringify([]))
  })
  vi.stubGlobal('fetch', fetchMock)
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={cache}><MemoryRouter initialEntries={['/transformations']}><Routes>
    <Route path="/transformations" element={<><SaveRule build={() => spec} /><Assistant /></>} />
    <Route path="/rules" element={<RulesPage />} />
  </Routes></MemoryRouter></QueryClientProvider>)
  fireEvent.change(screen.getByLabelText(messages.rules.name), {
    target: { value: 'Rename invoices' },
  })
  fireEvent.click(screen.getByRole('button', { name: messages.rules.save }))
  fireEvent.click(await screen.findByRole('link', { name: messages.rules.openRule }))
  await screen.findByRole('heading', { name: 'Rename invoices' })
  expect(JSON.parse(String(fetchMock.mock.calls.find(([url, options]) =>
    String(url).endsWith('/rules') && options?.method === 'POST')?.[1]?.body)).definition)
    .toEqual(saved.definition)
  fireEvent.click(screen.getByRole('button', { name: messages.preview.create }))
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) =>
    String(url).endsWith('/rules/7/preview'))).toBe(true))
  expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/previews'))).toBe(false)
  // The assistant opens on this rule, with its filter and operations.
  fireEvent.click(screen.getByRole('link', { name: messages.rules.modify }))
  expect(JSON.parse((await screen.findByRole('status', { name: '' })).textContent ?? ''))
    .toEqual({ targets: spec.targets, operations: spec.operations, rule: saved })
})

it('replaces the rule being modified, at the revision it was read', async () => {
  const operations: Transformation['operations'] = [
    { operation: 'set', field: { source: 'core', name: 'title' }, value: 'New' }]
  const rule = { id: 7, name: 'Rename invoices', description: null, revision: 3,
    created_at: '2026-09-30T12:00:00Z', updated_at: '2026-09-30T12:00:00Z',
    definition: { target: { kind: 'collection' as const, collection_id: 4 }, operations } }
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).endsWith('/rules/7') && init?.method
      ? new Response(JSON.stringify({ ...rule, revision: 4 }))
      : new Response(JSON.stringify(String(input).endsWith('/collections') ? [{ id: 4, name: 'Taxes' }] : [])))
  vi.stubGlobal('fetch', fetchMock)
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={cache}><MemoryRouter>
    <SaveRule rule={rule} build={() => ({ targets: { source: 'ids', document_ids: [1] }, operations })} />
  </MemoryRouter></QueryClientProvider>)
  await screen.findByRole('option', { name: 'Taxes' })
  const replace = screen.getByRole('button', { name: messages.rules.replace.replace('{name}', rule.name) })
  const sent = () => fetchMock.mock.calls.filter(([, init]) => init?.method)
    .map(([, init]) => JSON.parse(String(init?.body)))
  fireEvent.click(replace)
  expect(await screen.findByText(messages.rules.saved)).toBeInTheDocument()
  expect(sent()).toEqual([{ name: rule.name, description: '', definition: rule.definition, expected_revision: 3 }])
  fireEvent.click(replace)
  await waitFor(() => expect(sent()).toHaveLength(2))
  expect(sent()[1].expected_revision).toBe(4)
})
