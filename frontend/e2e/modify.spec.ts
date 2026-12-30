import { expect, test } from '@playwright/test'

import { checkPage, document, envelope, job, mockApi, preview, type Locale } from './mock'

const labels = {
  en: { replace: 'Correct a word', find: 'Replace', with: 'With', result: 'Here is what it will give',
    check: 'Check every document', ask: 'Change 1 document in Paperless?', yes: 'Yes, change them', no: 'No',
    done: 'Done: 1 document changed.', undo: 'Undo the changes', undoAsk: 'Put 1 document back as it was?', undoYes: 'Yes, undo',
    undone: '1 document put back as it was.', automate: 'Do it automatically from now on',
    type: 'Type', invoice: 'Invoice', chosen: 'Type: Invoice', found: '2 documents' },
  fr: { replace: 'Corriger un mot', find: 'Remplacer', with: 'Par', result: 'Voici ce que cela donnera',
    check: 'Vérifier tous les documents', ask: 'Modifier 1 document dans Paperless ?', yes: 'Oui, modifier', no: 'Non',
    done: 'C’est fait : 1 document modifié.', undo: 'Annuler les changements', undoAsk: 'Remettre 1 document comme avant ?',
    undoYes: 'Oui, annuler', undone: '1 document remis comme avant.', automate: 'Le refaire tout seul à l’avenir',
    type: 'Type', invoice: 'Invoice', chosen: 'Type : Invoice', found: '2 documents' },
} as const

const change = (before: string, after: string) => ({ document_id: 7, title: before, status: 'change', issue: null,
  changes: [{ field: { source: 'core', name: 'title' }, operation: 'replace', status: 'change', issue: null,
    before: { kind: 'present', raw: before }, intended: { kind: 'present', raw: after } }] })

for (const locale of ['en', 'fr'] as const satisfies readonly Locale[]) {
  for (const [layout, width] of [['desktop', 1440], ['tablet', 820], ['mobile', 390]] as const) {
    test(`changing documents, then going back: ${locale.toUpperCase()} on ${layout}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      const l = labels[locale]
      let attempts = 0
      const specs: { targets: { query: { filters?: unknown } }; operations: unknown[] }[] = []
      const writes = await mockApi(page, locale, async ({ method, path, body, route }) => {
        if (path === '/metadata/document-types') return [{ id: 1, name: 'Invoice', document_count: 2 }]
        if (path === '/documents/query') return envelope([document(7, 'Scan 7'), document(8, 'Bill 8')])
        if (path === '/transformations/documents/7/evaluate') return change('Scan 7', 'Bill 7')
        if (path === '/transformations/documents/8/evaluate') return { document_id: 8, changes: [] }
        if (path === '/previews' && method === 'POST') {
          specs.push(body() as typeof specs[number])
          attempts += 1
          if (attempts > 1) return preview()
          await route.fulfill({ status: 503, json: { error: { code: 'PAPERLESS_UNREACHABLE', message: 'Later' } } })
          return null
        }
        if (path === '/previews/p1/documents') return envelope([change('Scan 7', 'Bill 7')])
        if (path === '/previews/p2/documents') return envelope([change('Bill 7', 'Scan 7')])
        if (path === '/jobs' && method === 'POST') return job()
        if (path === '/jobs/31') return job()
        if (path === '/jobs/31/rollback-preview') return preview({ id: 'p2' })
        if (path === '/jobs/31/rollback' || path === '/jobs/32') return job({ id: 32, type: 'rollback' })
        return undefined
      })

      await page.goto('/modify')
      await expect(page.locator('html')).toHaveAttribute('lang', locale)
      await page.getByRole('button', { name: l.replace }).click()
      await page.getByRole('button', { name: l.type, exact: true }).click()
      await page.getByRole('checkbox', { name: l.invoice }).check()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('button', { name: l.chosen })).toBeVisible()
      await expect(page.getByText(l.found, { exact: true })).toBeVisible()
      await page.getByLabel(l.find, { exact: true }).fill('Scan')
      await page.getByLabel(l.with, { exact: true }).fill('Bill')

      // Real documents, before anything is checked or written.
      const result = page.getByRole('region', { name: l.result })
      await expect(result.getByText('Bill 7')).toBeVisible()
      await checkPage(page)
      expect(writes.filter(write => !write.includes('/transformations/'))).toEqual([])

      await result.getByRole('button', { name: l.check }).click()
      await expect(result.getByRole('alert')).toBeVisible()
      await result.getByRole('button', { name: l.check }).click()
      await expect(result.getByText(l.ask)).toBeVisible()
      await checkPage(page)
      expect(writes).not.toContain('POST /jobs')
      await result.getByRole('button', { name: l.yes }).click()
      await expect(result.getByText(l.done)).toBeVisible()
      await expect(result.getByRole('link', { name: l.automate })).toBeVisible()
      expect(specs[1]).toMatchObject({ targets: { query: { filters: { root: { children: [{ value: 1 }] } } } },
        operations: [{ operation: 'replace', find: 'Scan', replacement: 'Bill' }] })

      await result.getByRole('button', { name: l.undo }).click()
      await expect(result.getByText(l.undoAsk)).toBeVisible()
      await checkPage(page)
      expect(writes).not.toContain('POST /jobs/31/rollback')
      await result.getByRole('button', { name: l.undoYes }).click()
      await expect(result.getByText(l.undone)).toBeVisible()
      expect(writes.filter(write => write === 'POST /jobs')).toHaveLength(1)
    })
  }
}
