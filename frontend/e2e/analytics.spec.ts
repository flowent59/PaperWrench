import { expect, test } from '@playwright/test'

import { checkPage, LAYOUTS, mockApi } from './mock'

const labels = {
  en: { example: 'Income per month', value: /^Montant.*Filled in/u, drawing: /^Drawing/u,
    keep: 'Keep', figures: 'See the figures', cell: /2026: €500/u, back: 'Back: Charts', check: 'To check',
    higher: /Higher than usual/u, statement: 'Yearly statement', incomplete: 'This total may be incomplete' },
  fr: { example: 'Revenus par mois', value: /^Montant.*Rempli/u, drawing: /^Dessin/u,
    keep: 'Garder', figures: 'Voir les chiffres', cell: /2026\s: 500/u, back: 'Retour : Graphiques', check: 'À vérifier',
    higher: /Plus élevé que d’habitude/u, statement: 'Bilan annuel', incomplete: 'Ce total est peut-être incomplet' },
} as const

const field = { source: 'custom_field', field_id: 2, display_name: 'Montant' }
const unit = { kind: 'money', currency: 'EUR' }
const source = { applies_when: {}, field, divided_by: null, period_field: { source: 'core', name: 'created' } }
const months = ['01', '02', '03'].map(month => `2026-${month}`)
const series = { key: '0:money:EUR', source: 0, label: 'Montant', others: false, unit, total: '900', count: 2, share: null,
  previous: null, change: { value: '100', percent: 12.5 }, points: [
    { period: months[0], value: '400', count: 1, change: null }, { period: months[1], value: null, count: 0, change: null },
    { period: months[2], value: '500', count: 1, change: null }] }
const counted = { document_id: 7, title: 'Invoice', correspondent: null, dated: '2026-03-28', series: series.key,
  period: months[2], value: '500', unit }

for (const [locale, viewport] of LAYOUTS) {
  for (const theme of ['light', 'dark']) {
    test(`a chart is made, kept and opened: ${locale} at ${viewport.width}px, ${theme}`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await page.addInitScript(`localStorage.setItem('paperwrench.theme', '${theme}')`)
      const l = labels[locale]
      const saved: { id: number; kind: string; name: string }[] = [{ id: 5, kind: 'statement', name: '2026',
        definition: { version: 1, day_first: null, lines: [{ name: 'Income', calculation: 'sum', source }] } } as never]
      await mockApi(page, locale, ({ method, path, body }) => {
        if (path === '/analytics/saved' && method === 'GET') return saved
        if (path === '/analytics/saved') {
          const item = { ...body() as { kind: string; name: string }, id: 3 }
          saved.push(item)
          return item
        }
        if (path === '/analytics/fields') return { documents: 3, fields: [{ field, data_type: 'monetary', filled: 2 }] }
        if (path === '/expectations/period-fields') return { sampled: 0, fields: [] }
        if (path === '/analytics/charts/compute') return { start: '2026-01-01', end: '2026-03-31', previous_start: null, previous_end: null,
          slots: months.map(key => ({ key, start: `${key}-01`, end: `${key}-28`, current: false })), series: [series], gaps: [],
          matched: 3, counted: 2, excluded: { no_period: 0, out_of_range: 0, no_value: 1, invalid_value: 0, no_divisor: 0 } }
        if (path === '/analytics/charts/documents') return [counted]
        if (path === '/analytics/watch') return { today: '2026-12-20', regular: [], amount_choices: [{ field_id: 2, name: 'Montant' }],
          date_choices: [], settings: { amount_fields: [], date_fields: [] }, coming: [], unusual: [{ id: 'abc', dismissed: false,
            field_name: 'Montant', correspondent: 'Power', document_type: null, document_id: 7, title: 'Invoice', day: '2026-03-28',
            value: '500', unit, usual: '62', compared: [{ document_id: 6, day: '2026-02-28', value: '61' }] }] }
        if (path === '/analytics/statements/compute') return { year: 2026, under_way: false, previous_start: '2025-01-01',
          previous_end: '2025-12-31', rows: [{ name: 'Income', totals: [series], documents: [counted], to_check: { no_value: [counted] },
            missing: [{ expectation: 'Payslips', group: null, periods: ['2026-02'] }], incomplete: true }] }
        return undefined
      })
      await page.goto('/analytics')
      await checkPage(page)
      await page.getByText(l.example).click()
      await page.getByRole('button', { name: l.value }).click()
      await expect(page.getByRole('img', { name: l.drawing })).toBeVisible()
      await checkPage(page)

      await page.getByRole('button', { name: l.keep, exact: true }).click()
      await expect(page).toHaveURL('/analytics/charts/3')
      await page.getByText(l.figures).click()
      await page.getByRole('button', { name: l.cell }).click()
      await expect(page.getByRole('link', { name: 'Invoice' })).toBeVisible()
      await checkPage(page)
      await page.getByRole('link', { name: l.back }).click()
      await expect(page).toHaveURL('/analytics')

      await page.getByRole('link', { name: l.check, exact: true }).click()
      await expect(page.getByText(l.higher)).toBeVisible()
      await checkPage(page)

      await page.goto('/analytics/statements/5')
      await expect(page.getByText(l.incomplete)).toBeVisible()
      await expect(page.getByRole('link', { name: new RegExp(l.statement, 'u') })).toBeVisible()
      await checkPage(page)
    })
  }
}
