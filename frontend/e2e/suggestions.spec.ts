import { expect, test, type Page } from '@playwright/test'

import { checkPage, envelope, job, LAYOUTS, mockApi, preview, type Locale } from './mock'

const labels = {
  en: { field: 'Reference', prepare: 'Find documents', text: 'Text sent for Invoice',
    agree: 'I agree to send these texts to ollama:11434 (model tiny).', ask: 'Ask for suggestions',
    keep: 'Keep Reference: FA-1', refused: 'Set aside: the passage quoted is not in the document.',
    preview: 'See what it gives', question: 'Change 1 document in Paperless?', apply: 'Yes, change them',
    done: 'Done: 1 document changed.' },
  fr: { field: 'Reference', prepare: 'Chercher les documents', text: 'Texte envoyé pour Invoice',
    agree: "J'accepte d'envoyer ces textes à ollama:11434 (modèle tiny).", ask: 'Demander des suggestions',
    keep: 'Garder Reference : FA-1', refused: "Écartée : le passage cité n'est pas dans le document.",
    preview: 'Voir ce que cela donne', question: 'Modifier 1 document dans Paperless ?', apply: 'Oui, modifier',
    done: 'C’est fait : 1 document modifié.' },
} as const

const present = (raw: unknown) => ({ kind: 'present', raw, monetary: null, select_option_id: null, select_label: null })

async function mockSuggestions(page: Page, locale: Locale) {
  return mockApi(page, locale, ({ path }) => {
    if (path === '/suggestions/status') return ({ enabled: true, host: 'ollama:11434', model: 'tiny',
      masking: true, max_characters: 8000, remaining_today: 42 })
    if (path === '/suggestions/candidates') return ({ total: 1, examined: 1, items: [{ document_id: 7,
      title: 'Invoice', field_ids: [1, 2], text: `Reference FA-1\n${'x'.repeat(400)}`, shortened: true, masked: 2 }] })
    if (path === '/suggestions/documents/7') return ({ document_id: 7, revision: 'r', items: [
      { field_id: 1, value: 'FA-1', evidence: 'Reference FA-1', literal: true, rejection: null },
      { field_id: 2, value: null, evidence: null, literal: false, rejection: 'no_evidence' }] })
    if (path === '/suggestions/previews') return preview()
    if (path === '/previews/p1/documents') return envelope([{ document_id: 7, title: 'Invoice', status: 'change', issue: null, changes: [{
        field: { source: 'custom_field', field_id: 1 }, status: 'change', issue: null,
        before: { ...present(null), kind: 'absent' }, intended: present('FA-1') }] }])
    if (path === '/suggestions/apply') return job()
    if (path === '/jobs/31') return job()
    return undefined
  })
}

for (const [locale, viewport] of LAYOUTS) {
  test(`AI suggestions are sent, reviewed and applied on request: ${locale} at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    const l = labels[locale]
    const writes = await mockSuggestions(page, locale)
    await page.goto('/suggestions')
    await page.getByRole('checkbox', { name: l.field, exact: true }).check()
    await page.getByRole('button', { name: l.prepare }).click()
    await page.getByText(l.text).click()
    await checkPage(page)
    await expect(page.getByRole('button', { name: l.ask })).toBeDisabled()
    expect(writes).toEqual(['POST /suggestions/candidates'])

    await page.getByRole('checkbox', { name: l.agree }).check()
    await page.getByRole('button', { name: l.ask }).click()
    await expect(page.getByText(l.refused)).toBeVisible()
    await expect(page.getByRole('checkbox', { name: l.keep })).not.toBeChecked()
    await page.getByRole('checkbox', { name: l.keep }).check()
    await checkPage(page)

    await page.getByRole('button', { name: l.preview }).click()
    await expect(page.getByText(l.question)).toBeVisible()
    await checkPage(page)
    expect(writes).not.toContain('POST /suggestions/apply')
    await page.getByRole('button', { name: l.apply }).click()
    await expect(page.getByText(l.done)).toBeVisible()
  })
}
