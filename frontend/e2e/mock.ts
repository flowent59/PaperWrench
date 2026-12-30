/** What the mocked screens share: a signed-in person, the fields they can use, and the checks every page must pass. */

import AxeBuilder from '@axe-core/playwright'
import { expect, type Page, type Route } from '@playwright/test'

export type Locale = 'en' | 'fr'

const capability = (key: string, label: string, field_type: string, operators: [string, string, boolean?][], extra = {}) => {
  const custom = key.startsWith('custom_field:') ? Number(key.slice(13)) : null
  return { key, label, field_type, source: custom === null ? 'core' : 'custom_field', custom_field_id: custom,
    reference_kind: null, select_options: [],
    operators: operators.map(([operator, value_shape, multi = false]) => ({ operator, label: operator, value_shape, multi, note: null })),
    ...(key === 'core:title' || key === 'core:created' ? {} : { unfilled: { states: ['null'], unavailable_reason: null,
      expression: { kind: 'condition', operator: 'is_missing', value: null,
        field: custom === null ? { source: 'core', name: key.slice(5) } : { source: 'custom_field', field_id: custom } } } }),
    ...extra }
}
const references: [string, string, boolean?][] = [['equals', 'reference_id'], ['in', 'reference_id', true]]

export const CAPABILITIES = {
  fields: [
    capability('core:title', 'Title', 'text', [['contains', 'text'], ['equals', 'text']]),
    capability('core:document_type', 'Document type', 'reference', references, { reference_kind: 'document_type' }),
    capability('core:correspondent', 'Correspondent', 'reference', references, { reference_kind: 'correspondent' }),
    capability('core:created', 'Created', 'date', [['equals', 'date'], ['greater_or_equal', 'date'],
      ['less_or_equal', 'date'], ['in_period', 'period']]),
    capability('custom_field:1', 'Reference', 'text', [['contains', 'text'], ['equals', 'text'], ['has_value', 'none']]),
    capability('custom_field:2', 'Montant', 'monetary', [['equals', 'decimal'], ['greater_or_equal', 'decimal'],
      ['less_or_equal', 'decimal'], ['has_value', 'none']]),
  ],
  search_modes: [{ mode: 'title', label: 'Title', description: '' }, { mode: 'content', label: 'Content', description: '' }],
  operator_semantics: {},
  grouping: { and_supported: true, or_custom_fields_supported: true, or_core_fields_supported: false,
    or_mixed_supported: false, not_supported: false, max_conditions: 50, max_depth: 10, custom_field_max_depth: 10,
    custom_field_max_conditions: 20 },
}

export const envelope = (items: unknown[]) => ({ items, page: 1, page_size: 25, total: items.length, page_count: 1 })

export const document = (id: number, title: string) => ({ id, title, correspondent: null, document_type: null, tags: [],
  created: '2026-11-30', modified: null, added: null, archive_serial_number: null, custom_fields: [], user_can_change: true })

export const job = (change: object = {}, counts: object = { succeeded: 1 }) => ({ id: 31, type: 'transform', title: 'Documents',
  status: 'completed', total: 1, processed: 1, rule_id: null, schedule_id: null, rollback_of_job_id: null, rollback_job_id: null,
  source_kind: 'dataset', dataset_query: {}, operations: [], preview: null, created_at: '2026-12-27T10:00:00Z',
  started_at: null, finished_at: null, resumable: false, pausable: false, stoppable: false, ...change,
  counts: { pending: 0, reading: 0, writing: 0, succeeded: 0, unchanged: 0, conflict: 0, permission: 0, missing: 0,
    failed: 0, ambiguous: 0, cancelled: 0, ...counts } })

export const preview = (change: object = {}) => ({ id: 'p1', version: 1, preview_token: 'token',
  created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 1_800_000).toISOString(), matched: 1, evaluated: 1,
  changed: 1, unchanged: 0, errors: 0, confirmed: false, requires_external_race_ack: true, selection_fingerprint: 's',
  spec_fingerprint: 'x', target_fingerprint: 't', result_fingerprint: 'r', ...change })

interface Request { method: string; path: string; url: URL; body: () => unknown; route: Route }

/** `answer` returns the JSON of a request, `null` when it answered by itself, or `undefined` to use the shared one. */
export async function mockApi(page: Page, locale: Locale, answer: (request: Request) => unknown) {
  const writes: string[] = []
  await page.route('**/api/v1/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    const method = request.method()
    // Asking a question is not a change.
    if (method !== 'GET' && !['/filters/validate', '/documents/query', '/documents/by-ids'].includes(path)) writes.push(`${method} ${path}`)
    const own = await answer({ method, path, url, route, body: () => request.postDataJSON() })
    if (own === null) return
    const shared: Record<string, unknown> = {
      '/auth/me': { user_id: 91, username: 'tester', display_name: 'Tester', expires_at: '2099-01-01T00:00:00Z',
        csrf_token: 'mock-csrf', locale },
      '/system/health': { status: 'ok' },
      '/system/paperless': { configured: true, connected: true, compatible: true },
      '/filters/capabilities': CAPABILITIES,
      '/filters/validate': { valid: true, compilable: true, issues: [], compiled: null },
      '/documents/query': envelope([document(7, 'Invoice')]),
      '/suggestions/status': { enabled: false },
      '/metadata/custom-fields': [{ id: 1, name: 'Reference', data_type: 'string', extra_data: {} },
        { id: 2, name: 'Montant', data_type: 'monetary', extra_data: {} }],
      '/transformations/validate': { valid: true, issues: [] },
    }
    return route.fulfill({ json: own ?? shared[path] ?? [] })
  })
  return writes
}

/** Readable by everyone, and never wider than the screen. */
export async function checkPage(page: Page) {
  const accessibility = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()
  expect(accessibility.violations.map(item => ({ id: item.id, nodes: item.nodes.map(node => node.html.slice(0, 200)) }))).toEqual([])
  for (const element of ['html', 'main']) {
    expect(await page.locator(element).evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0)
  }
}

export const LAYOUTS = [
  ['en', { width: 1440, height: 1000 }],
  ['fr', { width: 390, height: 844 }],
] as const
