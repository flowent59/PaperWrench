import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { DashboardSnapshot } from '@/api/types'
import { capabilities, job, PICKER_FIELDS, rowsPage, scan } from '@/components/scans/test-utils'

import { messages } from '@/i18n/messages'

import { DashboardPage } from './dashboard'

const baseQuery = {
  filters: { root: { kind: 'group' as const, operator: 'and' as const, children: [
    { kind: 'condition' as const, field: { source: 'core' as const, name: 'added' },
      operator: 'greater_or_equal' as const, value: '2026-09-01' },
  ] } },
}

const snapshot: DashboardSnapshot = {
  range: '30d', start: '2026-09-01', end: '2026-10-01',
  generated_at: '2026-09-30T08:00:00Z', cache_ttl_seconds: 60,
  total_visible: 1234, documents_in_range: 12,
  trend: [{ start: '2026-09-01', end: '2026-09-02', count: 12, query: baseQuery }],
  breakdowns: [
    { dimension: 'correspondent', items: [{ id: 7, label: 'Hospital', count: 8, query: baseQuery }] },
    { dimension: 'document_type', items: [{ id: 3, label: 'Invoice', count: 10, query: baseQuery }] },
    { dimension: 'tags', items: [{ id: null, label: null, count: 2, query: baseQuery }] },
  ],
  custom_fields: [{ field_id: 11, label: 'Amount', data_type: 'integer', present: 7,
    missing: 5, present_query: baseQuery, missing_query: baseQuery }],
}

function response(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

const quiet: Record<string, unknown> = {
  '/schemas': [], '/expectations': [], '/schedules': [], '/rules': [], '/filters/capabilities': capabilities(PICKER_FIELDS),
  '/filters/count': { count: 0, compiled: null }, '/jobs?page=1&page_size=25&scope=all&state=all': rowsPage([]),
}

function setup(change: Record<string, unknown> = {}) {
  const others = { ...quiet, ...change }
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const path = String(input).replace(/^.*\/api\/v1/u, '')
    if (path in others) return response(others[path])
    if (path.startsWith('/metadata/')) return response([])
    if (path.startsWith('/scans/latest')) return response(null)
    return response({ ...snapshot, range: path.includes('range=90d') ? '90d' : '30d' })
  })
  vi.stubGlobal('fetch', fetchMock)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={queryClient}><MemoryRouter><DashboardPage /></MemoryRouter></QueryClientProvider>)
  return fetchMock
}

afterEach(() => vi.unstubAllGlobals())

describe('analytics dashboard', () => {
  it('renders localized numbers, breakdowns and exact Explorer links', async () => {
    setup()
    await screen.findByText('1,234')
    expect(screen.getByText('Hospital')).toBeInTheDocument()
    expect(screen.getByText('Amount')).toBeInTheDocument()
    const link = screen.getByRole('link', { name: /Hospital: 8/ })
    expect(link).toHaveAttribute('href', expect.stringContaining('/documents?quality_query='))
  })

  it('requests a new bounded snapshot when the range changes', async () => {
    const fetchMock = setup()
    await screen.findByText('1,234')
    fireEvent.click(screen.getByRole('button', { name: 'Last 90 days' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('range=90d'), expect.anything(),
    ))
  })

  it('starts from what the person wants to do, and says when nothing is waiting', async () => {
    setup()
    const m = messages.dashboard
    for (const [task, page] of [['find', '/documents'], ['modify', '/modify'], ['check', '/quality'], ['automate', '/rules']] as const) {
      expect(screen.getByRole('link', { name: new RegExp(m.tasks[task]) })).toHaveAttribute('href', page)
    }
    expect(await screen.findByText(m.allGood)).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: m.lastChange })).not.toBeInTheDocument()
  })

  it('gathers what deserves a look without starting any check', async () => {
    const m = messages.dashboard
    const fetchMock = setup({
      '/schemas': [{ id: 4, name: 'Invoices', description: null, applies_when: {}, rules: [] }],
      '/scans/latest?kind=schema&target_id=4': scan({ summary: { documents: 3 } }),
      '/filters/count': { count: 2, compiled: null },
      '/schedules': [{ id: 1, rule_id: 9, status: 'needs_approval', notification: null }],
      '/rules': [{ id: 9, name: 'Rename bills' }],
      '/jobs?page=1&page_size=25&scope=all&state=all': rowsPage([job()]),
    })
    const attention = await screen.findByRole('region', { name: m.attention })
    expect(await within(attention).findByText(m.toComplete(3, '3', 'Invoices'))).toBeInTheDocument()
    expect(await within(attention).findByText(m.unfiled(2, '2'))).toBeInTheDocument()
    expect(await within(attention).findByText(/Rename bills/)).toBeInTheDocument()
    const last = await screen.findByRole('region', { name: m.lastChange })
    expect(within(last).getByRole('button', { name: messages.change.undo })).toBeInTheDocument()
    const posts = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    expect(posts.map(([url]) => String(url))).toEqual(['/api/v1/filters/count'])
  })
})
