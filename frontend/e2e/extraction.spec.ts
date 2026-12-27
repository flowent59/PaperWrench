import { expect, test, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

const labels = {
  en: { amount: 'Amount', name: 'Template name', save: 'Save the template', saved: 'Template saved.',
    ids: 'Document IDs (comma separated)', test: 'Test on the first documents',
    results: 'Test results', ambiguous: 'Several values', noText: 'No text',
    apply: 'Fill in the documents' },
  fr: { amount: 'Montant', name: 'Nom du modèle', save: 'Enregistrer le modèle',
    saved: 'Modèle enregistré.', ids: 'ID de documents (séparés par des virgules)',
    test: 'Tester sur les premiers documents', results: 'Résultats du test',
    ambiguous: 'Plusieurs valeurs', noText: 'Sans texte', apply: 'Remplir les documents' },
} as const

const amount = { source: 'custom_field', field_id: 2 }
const match = (text: string, value: string) => (
  { before: 'Total TTC : ', text, after: ' EUR', value, error: null }
)
const change = {
  field: amount, operation: 'extract', status: 'change', issue: null,
  before: { kind: 'null', raw: null }, intended: { kind: 'present', raw: 'EUR1234.50' },
}

async function mockExtraction(page: Page, locale: 'en' | 'fr') {
  const templates: unknown[] = []
  const jobs: { transformation: { operations: { origin?: unknown }[] } }[] = []
  await page.route('**/api/v1/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    const post = request.method() === 'POST'
    if (path === '/auth/me') return route.fulfill({ json: {
      user_id: 91, username: 'tester', display_name: 'Tester',
      expires_at: '2099-01-01T00:00:00Z', csrf_token: 'extraction-csrf', locale,
    } })
    if (path === '/system/health') return route.fulfill({ json: { status: 'ok' } })
    if (path === '/system/paperless') return route.fulfill({ json: {
      configured: true, connected: true, compatible: true,
    } })
    if (path === '/metadata/custom-fields') return route.fulfill({ json: [{
      id: 2, name: 'Montant', data_type: 'monetary', extra_data: {},
    }] })
    if (path === '/extraction/templates' && post) {
      const saved = { ...request.postDataJSON(), id: 7, revision: 1, updated_at: '2026-12-27T10:00:00Z' }
      templates.push(saved)
      return route.fulfill({ status: 201, json: saved })
    }
    if (path === '/extraction/templates') return route.fulfill({ json: templates })
    if (path === '/extraction/test') return route.fulfill({ json: { total: 3, items: [
      { document_id: 1, title: 'Invoice A', status: 'unique', error: null, truncated: false,
        matches: [match('1 234,50', 'EUR1234.50')], change },
      { document_id: 2, title: 'Invoice B', status: 'multiple', error: null, truncated: false,
        matches: [match('10,00', 'EUR10.00'), match('12,00', 'EUR12.00')], change: null },
      { document_id: 3, title: 'Scan', status: 'no_text', error: null, truncated: false,
        matches: [], change: null },
    ] } })
    if (path === '/transformations/validate') return route.fulfill({ json: { valid: true, issues: [] } })
    if (path === '/previews' && post) return route.fulfill({ status: 201, json: {
      id: 'preview-91', version: 1, preview_token: 'opaque',
      created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 600000).toISOString(),
      matched: 1, evaluated: 1, changed: 1, unchanged: 0, errors: 0, confirmed: false,
      selection_fingerprint: 'selection', spec_fingerprint: 'spec',
      target_fingerprint: 'targets', result_fingerprint: 'results',
    } })
    if (path === '/previews/preview-91/documents') return route.fulfill({ json: {
      items: [{ document_id: 1, title: 'Invoice A', status: 'change', issue: null, changes: [change] }],
      page: 1, page_size: 25, total: 1, page_count: 1,
    } })
    if (path === '/jobs' && post) {
      jobs.push(request.postDataJSON())
      return route.fulfill({ status: 201, json: { id: 91 } })
    }
    if (path.startsWith('/metadata/') || path === '/filters/capabilities') {
      return route.fulfill({ json: [] })
    }
    return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND', message: 'Not found' } } })
  })
  return jobs
}

for (const [locale, width] of [['en', 1440], ['fr', 390]] as const) {
  test(`extraction from example to Job in ${locale.toUpperCase()} at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    const jobs = await mockExtraction(page, locale)
    const l = labels[locale]
    await page.goto('/extraction')
    await page.getByRole('button', { name: l.amount, exact: true }).click()
    await page.getByLabel(l.name).fill('Total TTC')
    await page.getByRole('button', { name: l.save }).click()
    await expect(page.getByText(l.saved)).toBeVisible()

    await page.getByLabel(l.ids).fill('1,2,3')
    await page.getByRole('button', { name: l.test }).click()
    const results = page.getByRole('region', { name: l.results })
    await expect(results.getByText('EUR1234.50').first()).toBeVisible()
    await expect(results.getByText(l.ambiguous)).toBeVisible()
    await expect(results.getByText(l.noText)).toBeVisible()

    const apply = page.getByRole('region', { name: l.apply })
    await apply.getByRole('button').first().click()
    await expect(apply.getByText('EUR1234.50')).toBeVisible()
    const accessibility = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()
    expect(accessibility.violations.map(item => item.id)).toEqual([])
    expect(await page.locator('html').evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0)

    expect(jobs).toHaveLength(0)
    for (const box of await apply.getByRole('checkbox').all()) await box.check()
    await apply.getByRole('button').last().click()
    await expect(apply.locator('a[href="/jobs/91"]')).toBeVisible()
    expect(jobs).toHaveLength(1)
    expect(jobs[0].transformation.operations[0].origin)
      .toEqual({ template_id: 7, revision: 1, name: 'Total TTC' })
  })
}
