/** Shared by the tests of the quality, duplicate and expectation screens. */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { vi } from 'vitest'

import type { FieldCapability, FieldType, Scan } from '@/api/types'

export function field(key: string, label: string, type: FieldType, extra = {}): FieldCapability {
  const id = key.startsWith('custom_field:') ? Number(key.slice(13)) : null
  return { key, label, field_type: type, source: id === null ? 'core' : 'custom_field',
    custom_field_id: id, reference_kind: null, select_options: [], operators: [], ...extra }
}

export const FIELDS = [
  field('core:created', 'Created date', 'date'),
  field('core:correspondent', 'Correspondent', 'reference', { reference_kind: 'correspondent' }),
  field('custom_field:1', 'Invoice number', 'text'),
  field('custom_field:2', 'Total', 'monetary'),
  field('custom_field:3', 'Net total', 'monetary'),
  field('custom_field:4', 'Category', 'select', {
    select_options: [{ id: 'opt-1', label: 'Approved' }],
  }),
]

export function scan(change: Partial<Scan>): Scan {
  return { id: 'scan-1', kind: 'schema', target_id: 4, status: 'complete', matched: 200,
    evaluated: 200, error_code: null, summary: {}, created_at: '2026-12-27T10:00:00Z',
    updated_at: '2026-12-27T10:01:00Z', expires_at: '2027-01-03T10:00:00Z', ...change }
}

export interface Call { method: string; path: string; body: unknown }

/** `routes` maps `METHOD /path` to an answer, or to a function called for each request. */
export function mockApi(routes: Record<string, unknown>): Call[] {
  const calls: Call[] = []
  const shared: Record<string, unknown> = {
    'GET /filters/capabilities': { fields: FIELDS, search_modes: [],
      grouping: { and_supported: true, or_custom_fields_supported: true,
        or_core_fields_supported: false, or_mixed_supported: false, not_supported: false,
        max_conditions: 50, max_depth: 10, custom_field_max_depth: 10,
        custom_field_max_conditions: 20 }, operator_semantics: {} },
    'GET /metadata/correspondents': [{ id: 5, name: 'Bank', slug: 'bank' }],
  }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^.*\/api\/v1/u, '')
    const method = init?.method ?? 'GET'
    const call = { method, path, body: typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : init?.body ?? null }
    calls.push(call)
    const all = { ...shared, ...routes }
    const key = [`${method} ${path}`, `${method} ${path.split('?')[0]}`].find(item => item in all)
    if (key === undefined) {
      if (path.startsWith('/metadata/')) return new Response('[]', { status: 200 })
      throw new Error(`Unexpected request: ${method} ${path}`)
    }
    const answer = all[key]
    const body: unknown = typeof answer === 'function' ? (answer as (call: Call) => unknown)(call) : answer
    return body === undefined
      ? new Response(null, { status: 204 })
      : new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }))
  return calls
}

export function renderPage(page: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter>{page}</MemoryRouter></QueryClientProvider>)
}
