import { expect, test } from '@playwright/test'

import { checkPage, LAYOUTS, mockApi } from './mock'

const labels = {
  en: { prepare: 'Prepare', start: 'Start reading', review: 'Review the proposals', see: 'See what it gives for 1 document' },
  fr: { prepare: 'Préparer', start: 'Commencer la lecture', review: 'Relire les propositions', see: 'Voir ce que cela donne pour 1 document' },
} as const
const view = (change: object) => ({ source: 'ai', types: true, tags: true, field_ids: [], replace: false,
  waiting: 0, proposed: 0, unsure: 0, failed: 0, kept: 0, ...change })

for (const [locale, viewport] of LAYOUTS) {
  test(`documents are read, then reviewed: ${locale} at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    const l = labels[locale]
    let current: object | null = null
    const writes = await mockApi(page, locale, ({ method, path, route }) => {
      if (path === '/suggestions/status') return { enabled: true, host: 'ollama:11434', model: 'tiny', masking: true,
        max_characters: 8000, remaining_today: 42 }
      if (path === '/metadata/document-types') return [{ id: 1, name: 'Invoice' }, { id: 2, name: 'Contract' }]
      if (path === '/metadata/tags') return [{ id: 3, name: 'Bank' }, { id: 4, name: 'Home' }]
      if (path === '/filing/read') { current = view({ proposed: 1, kept: 1 }); return current }
      if (path === '/filing/missing') return [{ kind: 'document_type', name: 'Certificate of insurance', documents: 12, existing_id: null,
        data_type: null, examples: [{ document_id: 7, title: 'Scan '.repeat(30) }] }, { kind: 'custom_field', name: 'Total', documents: 1,
        existing_id: null, data_type: 'monetary', examples: [] }]
      if (path === '/filing/documents') return { items: [{ document_id: 7, title: 'Scan 7 '.repeat(12), status: 'proposed', error_code: null,
        current: { document_type: null, tag_ids: [] }, proposal: { document_type: { id: 1, evidence: 'x'.repeat(200) },
          tags: [{ id: 3, evidence: 'Bank transfer' }], fields: [] },
        choice: { kept: true, document_type: 1, tag_ids: [3], values: [] } }], total: 1, page_count: 1 }
      if (path === '/filing') {
        if (method === 'POST') { current = view({ waiting: 1 }); return { filing: current, matched: 1 } }
        void route.fulfill({ json: current })
        return null
      }
      return undefined
    })
    await page.goto('/filing')
    await expect(page.getByRole('button', { name: l.prepare })).toBeEnabled()
    await checkPage(page)
    await page.getByRole('button', { name: l.prepare }).click()
    await expect(page.getByRole('button', { name: l.start })).toBeVisible()
    await checkPage(page)
    expect(writes).not.toContain('POST /filing/read')
    await page.getByRole('button', { name: l.start }).click()
    await expect(page.getByRole('heading', { name: l.review })).toBeVisible()
    await expect(page.getByRole('button', { name: l.see })).toBeVisible()
    await checkPage(page)
  })
}
