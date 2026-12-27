import { expect, test, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

const labels = {
  en: { check: 'Check all documents', violations: '1 document with at least one violation.',
    prepare: 'Prepare this correction', ids: 'Document IDs (comma separated)',
    compare: 'Compare Statement', duplicates: 'These are duplicates', cancel: 'Cancel this decision',
    missing: 'All documents, Nov 2026: Missing', excuse: 'Mark as an exception',
    excused: 'All documents, Nov 2026: Exception' },
  fr: { check: 'Contrôler tous les documents', violations: '1 document avec au moins une violation.',
    prepare: 'Préparer cette correction', ids: 'ID de documents (séparés par des virgules)',
    compare: 'Comparer Statement', duplicates: 'Ce sont des doublons', cancel: 'Annuler cette décision',
    missing: 'Tous les documents, nov. 2026 : Manquant', excuse: 'Marquer comme exception',
    excused: 'Tous les documents, nov. 2026 : Exception' },
} as const

const reference = { source: 'custom_field', field_id: 1, display_name: 'Reference' }
const created = { source: 'core', name: 'created' }
const capability = (key: string, label: string, field_type: string, custom_field_id: number | null) => ({
  key, label, field_type, custom_field_id, source: custom_field_id ? 'custom_field' : 'core',
  reference_kind: null, select_options: [], operators: [],
})
const member = (document_id: number, title: string) => ({
  document_id, title, available: true, original_file_name: `${title}.pdf`,
  correspondent: { id: 5, name: 'Bank' }, document_type: null, added: '2026-12-01T10:00:00Z',
  values: { title, date: '2026-11-30' }, identical_to: [],
})

/** Every scan needs two calls, so each page shows its progress and its results. */
async function mockQuality(page: Page, locale: 'en' | 'fr') {
  const scans = new Map<string, { kind: string; target_id: number; steps: number }>()
  let review: unknown = { state: 'open', decision: null, reference_document_id: null }
  let excused = false
  const writes: string[] = []
  const view = (id: string) => {
    const scan = scans.get(id)
    if (!scan) return null
    const complete = scan.steps >= 2
    return { id, kind: scan.kind, target_id: scan.target_id, status: complete ? 'complete' : 'running',
      matched: 200, evaluated: Math.min(200, scan.steps * 100), error_code: null,
      summary: complete ? { violations: [1], documents: 1, groups: 1 } : {},
      created_at: '2026-12-27T10:00:00Z', updated_at: '2026-12-27T10:01:00Z',
      expires_at: '2027-01-03T10:00:00Z' }
  }
  await page.route('**/api/v1/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.replace('/api/v1', '')
    const method = request.method()
    if (method !== 'GET') writes.push(`${method} ${path}`)
    const json = (body: unknown) => route.fulfill({ json: body })
    const start = (kind: string, target_id: number) => {
      scans.set(kind, { kind, target_id, steps: 0 })
      return json(view(kind))
    }
    if (path === '/auth/me') return json({ user_id: 91, username: 'tester', display_name: 'Tester',
      expires_at: '2099-01-01T00:00:00Z', csrf_token: 'quality-csrf', locale })
    if (path === '/system/health') return json({ status: 'ok' })
    if (path === '/system/paperless') return json({ configured: true, connected: true, compatible: true })
    if (path === '/filters/capabilities') return json({
      fields: [capability('core:created', 'Created', 'date', null),
        capability('custom_field:1', 'Reference', 'text', 1)],
      search_modes: [], operator_semantics: {}, grouping: { and_supported: true,
        or_custom_fields_supported: true, or_core_fields_supported: false, or_mixed_supported: false,
        not_supported: false, max_conditions: 50, max_depth: 10, custom_field_max_depth: 10,
        custom_field_max_conditions: 20 },
    })
    if (path === '/metadata/custom-fields') return json([
      { id: 1, name: 'Reference', data_type: 'string', extra_data: {} }])
    if (path === '/scans/latest') return json(view(url.searchParams.get('kind') ?? ''))
    const advanced = /^\/scans\/(\w+)\/advance$/u.exec(path)?.[1]
    if (advanced) {
      const scan = scans.get(advanced)
      if (scan) scan.steps += 1
      return json(view(advanced))
    }

    const rule = { kind: 'pattern', field: reference, field_type: 'text', pattern: 'FA-[0-9]+', ignore_case: false }
    if (path === '/schemas') return json([{ id: 4, name: 'Invoices', description: null, applies_when: {},
      rules: [rule], created_at: '', updated_at: '' }])
    if (path === '/quality/schemas/4' && method === 'GET') return json({ schema_id: 4,
      schema_name: 'Invoices', page: 1, page_size: 25, page_count: 1, dataset_total: 200,
      evaluated_count: 25, violation_count: 0, items: [], rules: [] })
    if (path === '/quality/schemas/4/scans') return start('schema', 4)
    if (path === '/quality/scans/schema/findings') return json({ rules: [rule], outdated: false,
      page: 1, page_size: 25, total: 1, page_count: 1, items: [{ document_id: 7, title: 'Invoice',
        available: true, related_document_ids: [], related_count: 0, rule: { rule_index: 0,
          field: reference, kind: 'pattern', status: 'fail', value_kind: 'present', actual: 'fa-1',
          expected: 'FA-[0-9]+', code: 'PATTERN_MISMATCH' } }] })
    if (path === '/quality/scans/schema/corrections') return json({ violations: 1, proposals: [
      { operation: { operation: 'normalize', field: reference, mode: 'upper' }, total: 1, document_ids: [7] }] })

    if (path === '/duplicates/scans') return start('duplicates', 0)
    if (path === '/duplicates/scans/duplicates/search') return json({ query: {}, criteria: {
      combinations: [['date', 'title']], reference_field: null, amount_field: null, date_field: created } })
    if (path === '/duplicates/scans/duplicates/groups') return json({ page: 1, page_size: 10, total: 1,
      page_count: 1, counts: { open: 1 },
      items: [{ key: 'abc', size: 2, oversized: false, titles: ['Statement', 'Statement (2)'], review }] })
    if (path === '/duplicates/scans/duplicates/groups/abc') return json({ key: 'abc', size: 2,
      outdated: false, review, members: [member(7, 'Statement'), member(8, 'Statement (2)')],
      reasons: [{ combination: ['date', 'title'], document_ids: [7, 8] }] })
    if (path === '/duplicates/scans/duplicates/groups/abc/review') {
      review = { state: 'duplicates', decision: 'duplicates', reference_document_id: null }
      return json(review)
    }

    if (path === '/expectations') return json([{ id: 3, name: 'Statements', definition: {
      applies_when: {}, frequency: 'monthly', start: '2026-10-01', end: null, period_field: created,
      grace_days: 10, timezone: 'Europe/Paris', group_by: null, expected_groups: [] } }])
    if (path === '/expectations/3/scans') return start('expectation', 3)
    if (path === '/expectations/3/exceptions') { excused = true; return route.fulfill({ status: 204 }) }
    if (path === '/expectations/3/coverage') return json({ scan: view('expectation'), outdated: false,
      today: '2026-12-27', page: 1, page_size: 25, page_count: 1,
      periods: ['2026-10', '2026-11', '2026-12'].map(key => (
        { key, start: `${key}-01`, end: `${key}-30`, due: `${key}-30` })),
      rows: [{ index: 0, value: null, label: null, undated: 0, cells: [
        { period: '2026-10', state: 'covered', count: 2, reason: null },
        { period: '2026-11', state: excused ? 'excused' : 'missing', count: 0, reason: null },
        { period: '2026-12', state: 'upcoming', count: 0, reason: null }] }],
      totals: { covered: 1, missing: excused ? 0 : 1, upcoming: 1, excused: excused ? 1 : 0, undetermined: 0 },
      ungrouped: 0, undated: 0, out_of_range: 0, other_groups: [] })
    return json([])
  })
  return writes
}

async function checkPage(page: Page) {
  const accessibility = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()
  expect(accessibility.violations.map(item => item.id)).toEqual([])
  for (const element of ['html', 'main']) {
    expect(await page.locator(element).evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0)
  }
}

for (const [locale, viewport] of [
  ['en', { width: 1440, height: 1000 }],
  ['fr', { width: 390, height: 844 }],
] as const) {
  test(`quality, duplicates and expected documents: ${locale} at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    const l = labels[locale]
    const writes = await mockQuality(page, locale)

    await page.goto('/duplicates')
    await page.getByRole('button', { name: l.check }).click()
    await page.getByRole('button', { name: l.compare }).click()
    await page.getByRole('button', { name: l.duplicates }).click()
    await expect(page.getByRole('button', { name: l.cancel })).toBeVisible()
    await checkPage(page)

    await page.goto('/expectations')
    await page.getByRole('button', { name: 'Statements' }).click()
    await page.getByRole('button', { name: l.check }).click()
    await page.getByRole('button', { name: l.missing }).click()
    await checkPage(page)
    await page.getByRole('button', { name: l.excuse }).click()
    await expect(page.getByRole('button', { name: l.excused })).toBeVisible()

    await page.goto('/quality')
    await page.getByRole('button', { name: l.check }).click()
    await expect(page.getByText(l.violations)).toBeVisible()
    await checkPage(page)
    await page.getByRole('link', { name: l.prepare }).click()
    await expect(page.getByLabel(l.ids)).toHaveValue('7')
    // Preparing a correction only opens the form: nothing is previewed or applied.
    expect(writes.filter(write => /preview|jobs|documents/u.test(write))).toEqual([])
  })
}
