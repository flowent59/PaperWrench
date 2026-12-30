/** Shared by the tests of the screens: a pretend server, and the smallest answers it can give. */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter } from 'react-router'
import { vi } from 'vitest'

import type {
  CreatedPreview, DocumentListItem, DocumentPage, FieldCapability, FieldType, FilterOperator, JobView, PreviewRow,
  Scan, ValueShape,
} from '@/api/types'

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

const op = (operator: FilterOperator, value_shape: ValueShape = 'none', multi = false) =>
  ({ operator, label: operator, value_shape, multi, note: null })
const emptyAs = (name: string, operator: FilterOperator = 'is_missing') => ({ unfilled: { states: ['null' as const],
  unavailable_reason: null, expression: { kind: 'condition' as const, field: { source: 'core' as const, name }, operator, value: null } } })
const customEmpty = (field_id: number) => ({ unfilled: { states: ['absent' as const, 'null' as const], unavailable_reason: null,
  expression: { kind: 'condition' as const, field: { source: 'custom_field' as const, field_id }, operator: 'is_missing' as const, value: null } } })

/** Fields with what the server allows on them, as the document picker needs. */
export const PICKER_FIELDS = [
  field('core:title', 'Title', 'text', { operators: [op('contains', 'text'), op('equals', 'text')] }),
  field('core:document_type', 'Type', 'reference', { reference_kind: 'document_type', ...emptyAs('document_type'),
    operators: [op('equals', 'reference_id'), op('in', 'reference_id', true), op('is_missing'), op('is_present')] }),
  field('core:correspondent', 'Correspondent', 'reference', { reference_kind: 'correspondent', ...emptyAs('correspondent'),
    operators: [op('equals', 'reference_id'), op('in', 'reference_id', true), op('is_missing'), op('is_present')] }),
  field('core:tags', 'Tags', 'tag_set', { reference_kind: 'tag', ...emptyAs('tags'),
    operators: [op('has_any_of', 'reference_id', true), op('has_all_of', 'reference_id', true), op('has_none_of', 'reference_id', true)] }),
  field('core:created', 'Document date', 'date', { operators: [
    op('equals', 'date'), op('greater_or_equal', 'date'), op('less_or_equal', 'date'), op('in_period', 'period')] }),
  field('custom_field:1', 'Invoice number', 'text', { ...customEmpty(1),
    operators: [op('contains', 'text'), op('equals', 'text'), op('starts_with', 'text'), op('has_value')] }),
  field('custom_field:2', 'Total', 'monetary', { ...customEmpty(2), operators: [
    op('equals', 'decimal'), op('greater_or_equal', 'decimal'), op('less_or_equal', 'decimal'), op('has_value')] }),
  field('custom_field:4', 'Category', 'select', { ...customEmpty(4), select_options: [{ id: 'opt-1', label: 'Approved' }],
    operators: [op('equals', 'select_option'), op('in', 'select_option', true), op('has_value')] }),
]

export const CUSTOM_FIELDS = [
  { id: 1, name: 'Invoice number', data_type: 'string', extra_data: {} },
  { id: 2, name: 'Total', data_type: 'monetary', extra_data: {} },
]

export function listItem(id: number, title: string, change: Partial<DocumentListItem> = {}): DocumentListItem {
  return { id, title, correspondent: null, document_type: null, tags: [], created: '2026-11-30', modified: null,
    added: null, archive_serial_number: null, custom_fields: [], user_can_change: true, ...change }
}

export function listed(items: DocumentListItem[], total = items.length): DocumentPage {
  return { items, page: 1, page_size: 25, total, page_count: Math.ceil(total / 25) }
}

export function capabilities(fields: FieldCapability[]) {
  return { fields, search_modes: [
    { mode: 'title', label: 'Title', description: '' }, { mode: 'content', label: 'Content', description: '' }],
    grouping: { and_supported: true, or_custom_fields_supported: true,
      or_core_fields_supported: false, or_mixed_supported: false, not_supported: false,
      max_conditions: 50, max_depth: 10, custom_field_max_depth: 10,
      custom_field_max_conditions: 20 }, operator_semantics: {} }
}

export function preview(change: Partial<CreatedPreview> = {}): CreatedPreview {
  return { id: 'p1', version: 1, created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 30 * 60_000).toISOString(), matched: 1, evaluated: 1, changed: 1, unchanged: 0,
    errors: 0, selection_fingerprint: 's', spec_fingerprint: 'x', target_fingerprint: 't', result_fingerprint: 'r',
    confirmed: false, requires_external_race_ack: true, preview_token: 'secret', ...change }
}

/** One document whose title changes. */
export function retitled(id: number, before: string, after: string): PreviewRow {
  return { document_id: id, title: before, status: 'change', issue: null, changes: [{ operation: 'set', status: 'change',
    field: { source: 'core', name: 'title' }, issue: null,
    before: { kind: 'present', raw: before }, intended: { kind: 'present', raw: after } }] }
}

export const rowsPage = <T,>(items: T[], total = items.length) =>
  ({ items, page: 1, page_size: 25, total, page_count: Math.ceil(total / 25) })

export function job(change: Partial<JobView> = {}): JobView {
  return { id: 31, type: 'transform', rollback_of_job_id: null, rollback_job_id: null, title: 'Document transformation',
    status: 'completed', total: 1, processed: 1, source_kind: 'dataset', dataset_query: {}, operations: [], preview: null,
    created_at: '2026-12-30T10:00:00Z', started_at: null, finished_at: null, resumable: false, pausable: false,
    stoppable: false, schedule_id: null, ...change,
    counts: { pending: 0, reading: 0, writing: 0, succeeded: 1, unchanged: 0, conflict: 0, permission: 0, missing: 0,
      failed: 0, ambiguous: 0, cancelled: 0, ...change.counts } }
}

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
    'GET /filters/capabilities': capabilities(FIELDS),
    'POST /filters/validate': { valid: true, compilable: true, issues: [], compiled: null },
    'POST /documents/query': listed([listItem(7, 'Scan 1'), listItem(8, 'Scan 2')]),
    'GET /collections': [],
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

/** `at` is the address of the page, with the state another page may have left. */
export function renderPage(page: ReactElement, at: string | { pathname: string; search?: string; state?: unknown } = '/') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[at]}>{page}</MemoryRouter></QueryClientProvider>)
}
