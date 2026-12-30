import { expect, test, type Page } from '@playwright/test'

import { checkPage, document, envelope, job, LAYOUTS, mockApi, preview, type Locale } from './mock'

const labels = {
  en: { examples: 'Start from an example', amount: 'Amount', name: 'Template name', save: 'Save the template', saved: 'Template saved.',
    test: 'Try on the first documents', results: 'Test results', ambiguous: 'Several values', noText: 'No text',
    apply: 'Here is what it will give', check: 'Check every document', ask: 'Change 1 document in Paperless?',
    yes: 'Yes, change them', done: 'Done: 1 document changed.' },
  fr: { examples: "Partir d'un exemple", amount: 'Montant', name: 'Nom du modèle', save: 'Enregistrer le modèle', saved: 'Modèle enregistré.',
    test: 'Essayer sur les premiers documents', results: 'Résultats du test', ambiguous: 'Plusieurs valeurs', noText: 'Sans texte',
    apply: 'Voici ce que cela donnera', check: 'Vérifier tous les documents', ask: 'Modifier 1 document dans Paperless ?',
    yes: 'Oui, modifier', done: 'C’est fait : 1 document modifié.' },
} as const

const amount = { source: 'custom_field', field_id: 2 }
const match = (text: string, value: string) => (
  { before: 'Total TTC : ', text, after: ' EUR', value, error: null }
)
const change = {
  field: amount, operation: 'extract', status: 'change', issue: null,
  before: { kind: 'null', raw: null }, intended: { kind: 'present', raw: 'EUR1234.50' },
}

async function mockExtraction(page: Page, locale: Locale) {
  const templates: unknown[] = []
  const jobs: { transformation: { operations: { origin?: unknown }[] } }[] = []
  await mockApi(page, locale, ({ method, path, body }) => {
    const post = method === 'POST'
    if (path === '/documents/query') return envelope([document(1, 'Invoice A'), document(2, 'Invoice B'), document(3, 'Scan')])
    if (path === '/extraction/templates' && post) {
      const saved = { ...body() as object, id: 7, revision: 1, updated_at: '2026-12-27T10:00:00Z' }
      templates.push(saved)
      return saved
    }
    if (path === '/extraction/templates') return templates
    if (path === '/extraction/test') return { total: 3, items: [
      { document_id: 1, title: 'Invoice A', status: 'unique', error: null, truncated: false,
        matches: [match('1 234,50', 'EUR1234.50')], change },
      { document_id: 2, title: 'Invoice B', status: 'multiple', error: null, truncated: false,
        matches: [match('10,00', 'EUR10.00'), match('12,00', 'EUR12.00')], change: null },
      { document_id: 3, title: 'Scan', status: 'no_text', error: null, truncated: false,
        matches: [], change: null },
    ] }
    if (/^\/transformations\/documents\/\d\/evaluate$/u.test(path)) return { document_id: 1, changes: [change] }
    if (path === '/previews' && post) return preview()
    if (path === '/previews/p1/documents') return envelope([
      { document_id: 1, title: 'Invoice A', status: 'change', issue: null, changes: [change] }])
    if (path === '/jobs' && post) {
      jobs.push(body() as typeof jobs[number])
      return job()
    }
    if (path === '/jobs/31') return job()
    return undefined
  })
  return jobs
}

for (const [locale, viewport] of LAYOUTS) {
  test(`reading template, from an example to the change: ${locale} at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    const jobs = await mockExtraction(page, locale)
    const l = labels[locale]
    await page.goto('/extraction')
    await page.getByRole('group', { name: l.examples }).getByRole('button', { name: l.amount, exact: true }).click()
    await page.getByLabel(l.name).fill('Total TTC')
    await page.getByRole('button', { name: l.save }).click()
    await expect(page.getByText(l.saved)).toBeVisible()

    await page.getByRole('button', { name: l.test }).click()
    const results = page.getByRole('region', { name: l.results })
    await expect(results.getByText('EUR1234.50').first()).toBeVisible()
    await expect(results.getByText(l.ambiguous)).toBeVisible()
    await expect(results.getByText(l.noText)).toBeVisible()
    await checkPage(page)

    const apply = page.getByRole('region', { name: l.apply })
    await apply.getByRole('button', { name: l.check }).click()
    await expect(apply.getByText(l.ask)).toBeVisible()
    await checkPage(page)
    expect(jobs).toHaveLength(0)
    await apply.getByRole('button', { name: l.yes }).click()
    await expect(apply.getByText(l.done)).toBeVisible()
    expect(jobs).toHaveLength(1)
    expect(jobs[0].transformation.operations[0].origin)
      .toEqual({ template_id: 7, revision: 1, name: 'Total TTC' })
  })
}
