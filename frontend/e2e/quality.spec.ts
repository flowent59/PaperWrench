import { expect, test, type Page } from '@playwright/test'

import { checkPage, LAYOUTS, mockApi, type Locale } from './mock'

const labels = {
  en: { check: 'Check now', question: 'Is this the same document?', duplicates: 'Yes, it is a duplicate',
    removal: 'Move 1 copy to the trash', confirm: 'Yes, move to the trash', removed: 'Done: 1 document moved to the trash.',
    putBack: 'Put back', verdict: '1 missing document.', missing: 'Nov 2026: Missing',
    excuse: 'There was none', excused: 'Nov 2026: No document', allThere: 'Nothing is missing.',
    another: 'Expect another document', period: 'What tells the period?', written: /“April 2026” → Apr 2026/, unread: /Not understood: “soon”/,
    violations: '1 document to review.', prepare: 'See this correction', picked: '1 document picked by hand' },
  fr: { check: 'Vérifier maintenant', question: 'Est-ce le même document ?', duplicates: 'Oui, c’est un doublon',
    removal: 'Mettre 1 exemplaire à la corbeille', confirm: 'Oui, mettre à la corbeille',
    removed: 'C’est fait : 1 document mis à la corbeille.', putBack: 'Remettre en place', verdict: '1 document absent.', missing: 'nov. 2026 : Absent',
    excuse: 'Il n’y en a pas eu', excused: 'nov. 2026 : Pas de document', allThere: 'Rien ne manque.',
    another: 'Attendre un autre document', period: 'Qu’est-ce qui indique la période ?', written: /« April 2026 » → avr. 2026/, unread: /Pas compris\s:\s«\ssoon\s»/,
    violations: '1 document à revoir.', prepare: 'Voir cette correction', picked: '1 document choisi à la main' },
} as const

const reference = { source: 'custom_field', field_id: 1, display_name: 'Reference' }
const created = { source: 'core', name: 'created' }
const member = (document_id: number, title: string) => ({
  document_id, title, available: true, original_file_name: `${title}.pdf`,
  correspondent: { id: 5, name: 'Bank' }, document_type: null, added: '2026-12-01T10:00:00Z',
  values: { title, date: '2026-11-30' }, identical_to: [],
})

/** Every scan needs two calls, so each page shows its progress and its results. */
async function mockQuality(page: Page, locale: Locale) {
  const scans = new Map<string, { kind: string; target_id: number; steps: number }>()
  let review: unknown = { state: 'open', decision: null, reference_document_id: null }
  let excused = false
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
  return mockApi(page, locale, async ({ method, path, url, route }) => {
    const start = (kind: string, target_id: number) => {
      scans.set(kind, { kind, target_id, steps: 0 })
      return view(kind)
    }
    // Without a scan the answer is an empty body, which is not "use the shared one".
    if (path === '/scans/latest') {
      await route.fulfill({ json: view(url.searchParams.get('kind') ?? '') })
      return null
    }
    const advanced = /^\/scans\/(\w+)\/advance$/u.exec(path)?.[1]
    if (advanced) {
      const scan = scans.get(advanced)
      if (scan) scan.steps += 1
      return view(advanced)
    }

    const rule = { kind: 'pattern', field: reference, field_type: 'text', pattern: 'FA-[0-9]+', ignore_case: false }
    if (path === '/schemas') return [{ id: 4, name: 'Invoices', description: null, applies_when: {},
      rules: [rule], created_at: '', updated_at: '' }]
    if (path === '/quality/schemas/4' && method === 'GET') return { schema_id: 4,
      schema_name: 'Invoices', page: 1, page_size: 25, page_count: 1, dataset_total: 200,
      evaluated_count: 25, violation_count: 0, items: [], rules: [] }
    if (path === '/quality/schemas/4/scans') return start('schema', 4)
    if (path === '/quality/scans/schema/findings') return { rules: [rule], outdated: false,
      page: 1, page_size: 25, total: 1, page_count: 1, items: [{ document_id: 7, title: 'Invoice',
        available: true, related_document_ids: [], related_count: 0, rule: { rule_index: 0,
          field: reference, kind: 'pattern', status: 'fail', value_kind: 'present', actual: 'fa-1',
          expected: 'FA-[0-9]+', code: 'PATTERN_MISMATCH' } }] }
    if (path === '/quality/scans/schema/corrections') return { violations: 1, proposals: [
      { operation: { operation: 'normalize', field: reference, mode: 'upper' }, total: 1, document_ids: [7] }] }

    if (path === '/duplicates/scans') return start('duplicates', 0)
    if (path === '/duplicates/scans/duplicates/search') return { query: {}, criteria: {
      combinations: [['date', 'title']], reference_field: null, amount_field: null, date_field: created } }
    if (path === '/duplicates/scans/duplicates/groups') return { page: 1, page_size: 10, total: 1,
      page_count: 1, counts: { open: 1 },
      items: [{ key: 'abc', size: 2, oversized: false, titles: ['Statement', 'Statement (2)'], review }] }
    if (path === '/duplicates/scans/duplicates/groups/abc') return { key: 'abc', size: 2,
      outdated: false, review, members: [member(7, 'Statement'), member(8, 'Statement (2)')],
      reasons: [{ combination: ['date', 'title'], document_ids: [7, 8] }] }
    if (path === '/duplicates/scans/duplicates/groups/abc/review') {
      review = { state: 'duplicates', decision: 'duplicates', reference_document_id: null }
      return review
    }
    if (path === '/duplicates/scans/duplicates/groups/abc/trash') {
      if (method === 'POST') return { id: 9, type: 'trash', status: 'completed', total: 1, restorable: 1, counts: { succeeded: 1 } }
      const copy = (document_id: number, title: string, extras: unknown[]) => (
        { document_id, title, revision: String(document_id), information: 2, shared: false, extras })
      return { keep: 8, reason: 'most_recent', can_delete: true, members: [
        copy(7, 'Statement', [{ field_key: 'core:notes', value: { kind: 'present', raw: 'Paid' }, kept: null, copyable: true }]),
        copy(8, 'Statement (2)', [])] }
    }

    if (path === '/expectations') return [{ id: 3, name: 'Statements', definition: {
      applies_when: {}, frequency: 'monthly', start: '2026-10-01', end: null, period_field: created,
      grace_days: 10, timezone: 'Europe/Paris', group_by: null, expected_groups: [] } }]
    if (path === '/expectations/period-fields') return { sampled: 25, fields: [
      { field: created, read: 25, unread: 0, examples: [{ title: 'Statement', value: '2026-05-04', period: '2026-05' }] },
      { field: reference, read: 24, unread: 1, examples: [{ title: 'Scan', value: 'soon', period: null },
        { title: 'Statement', value: 'April 2026', period: '2026-04' }] }] }
    if (path === '/expectations/3/scans') return start('expectation', 3)
    if (path === '/expectations/3/exceptions') {
      excused = true
      await route.fulfill({ status: 204 })
      return null
    }
    if (path === '/expectations/3/coverage') return { scan: view('expectation'), outdated: false,
      today: '2026-12-27', page: 1, page_size: 25, page_count: 1,
      periods: ['2026-10', '2026-11', '2026-12'].map(key => (
        { key, start: `${key}-01`, end: `${key}-30`, due: `${key}-30` })),
      rows: [{ index: 0, value: null, label: null, undated: 0, cells: [
        { period: '2026-10', state: 'covered', count: 2, reason: null },
        { period: '2026-11', state: excused ? 'excused' : 'missing', count: 0, reason: null },
        { period: '2026-12', state: 'upcoming', count: 0, reason: null }] }],
      totals: { covered: 1, missing: excused ? 0 : 1, upcoming: 1, excused: excused ? 1 : 0, undetermined: 0 },
      ungrouped: 0, undated: 0, out_of_range: 0, other_groups: [] }
    return undefined
  })
}

for (const [locale, viewport] of LAYOUTS) {
  test(`quality, duplicates and expected documents: ${locale} at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    const l = labels[locale]
    const writes = await mockQuality(page, locale)

    await page.goto('/duplicates')
    await page.getByRole('button', { name: l.check }).click()
    await expect(page.getByRole('heading', { name: l.question })).toBeVisible()
    await checkPage(page)
    await page.getByRole('button', { name: l.duplicates }).click()
    await expect(page.getByRole('button', { name: l.removal })).toBeEnabled()
    await checkPage(page)
    await page.getByRole('button', { name: l.removal }).click()
    await checkPage(page)
    await page.getByRole('button', { name: l.confirm }).click()
    await expect(page.getByText(l.removed)).toBeVisible()
    await expect(page.getByRole('button', { name: l.putBack })).toBeVisible()
    await checkPage(page)

    // What is watched is read as soon as the page opens.
    await page.goto('/expectations')
    await expect(page.getByText(l.verdict)).toBeVisible()
    await page.getByRole('button', { name: l.missing }).click()
    await checkPage(page)
    await page.getByRole('button', { name: l.excuse }).click()
    await expect(page.getByRole('button', { name: l.excused })).toBeVisible()
    await expect(page.getByText(l.allThere)).toBeVisible()
    // The period can be a text: what was understood shows before anything is saved.
    await page.getByRole('button', { name: l.another }).click()
    await page.getByRole('region', { name: l.period }).getByRole('button', { name: l.written }).click()
    await expect(page.getByText(l.unread)).toBeVisible()
    await checkPage(page)

    await page.goto('/quality')
    await expect(page.getByText(l.violations)).toBeVisible()
    await checkPage(page)
    await page.getByRole('link', { name: l.prepare }).click()
    await expect(page.getByText(l.picked)).toBeVisible()
    await checkPage(page)
    // Looking at a correction only opens the form: nothing is previewed or applied.
    expect(writes.filter(write => /preview|jobs|documents\/7$/u.test(write))).toEqual([])
  })
}
