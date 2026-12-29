import { expect, test, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

const labels = {
  en: { field: 'Reference', prepare: 'Find documents', text: 'Text sent for Invoice (#7)',
    agree: 'I agree to send these texts to ollama:11434 (model tiny).', ask: 'Ask for suggestions',
    keep: 'Keep Reference: FA-1', refused: 'Set aside: the passage quoted is not in the document.',
    preview: 'Preview the kept values', reviewed: 'I have reviewed the proposed values.',
    race: 'I understand that concurrent external custom-field edits can be lost.',
    apply: 'Apply the values', follow: 'Follow Job #31' },
  fr: { field: 'Reference', prepare: 'Chercher les documents', text: 'Texte envoyé pour Invoice (#7)',
    agree: "J'accepte d'envoyer ces textes à ollama:11434 (modèle tiny).", ask: 'Demander des suggestions',
    keep: 'Garder Reference : FA-1', refused: "Écartée : le passage cité n'est pas dans le document.",
    preview: 'Prévisualiser les valeurs gardées', reviewed: "J'ai vérifié les valeurs proposées.",
    race: 'Je comprends que les modifications externes simultanées de champs personnalisés peuvent être perdues.',
    apply: 'Appliquer les valeurs', follow: 'Suivre la tâche #31' },
} as const

const present = (raw: unknown) => ({ kind: 'present', raw, monetary: null, select_option_id: null, select_label: null })

async function mockSuggestions(page: Page, locale: 'en' | 'fr') {
  const writes: string[] = []
  await page.route('**/api/v1/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    if (request.method() !== 'GET') writes.push(`${request.method()} ${path}`)
    const json = (body: unknown) => route.fulfill({ json: body })
    if (path === '/auth/me') return json({ user_id: 91, username: 'tester', display_name: 'Tester',
      expires_at: '2099-01-01T00:00:00Z', csrf_token: 'suggestions-csrf', locale })
    if (path === '/system/health') return json({ status: 'ok' })
    if (path === '/system/paperless') return json({ configured: true, connected: true, compatible: true })
    if (path === '/filters/capabilities') return json({ fields: [], search_modes: [], operator_semantics: {},
      grouping: { and_supported: true, or_custom_fields_supported: true, or_core_fields_supported: false,
        or_mixed_supported: false, not_supported: false, max_conditions: 50, max_depth: 10,
        custom_field_max_depth: 10, custom_field_max_conditions: 20 } })
    if (path === '/metadata/custom-fields') return json([
      { id: 1, name: 'Reference', data_type: 'string', extra_data: {} },
      { id: 2, name: 'Total', data_type: 'monetary', extra_data: {} }])
    if (path === '/suggestions/status') return json({ enabled: true, host: 'ollama:11434', model: 'tiny',
      masking: true, max_characters: 8000, remaining_today: 42 })
    if (path === '/suggestions/candidates') return json({ total: 1, examined: 1, items: [{ document_id: 7,
      title: 'Invoice', field_ids: [1, 2], text: `Reference FA-1\n${'x'.repeat(400)}`, shortened: true, masked: 2 }] })
    if (path === '/suggestions/documents/7') return json({ document_id: 7, revision: 'r', items: [
      { field_id: 1, value: 'FA-1', evidence: 'Reference FA-1', literal: true, rejection: null },
      { field_id: 2, value: null, evidence: null, literal: false, rejection: 'no_evidence' }] })
    if (path === '/suggestions/previews') return json({ id: 'p1', version: 1,
      created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 1_800_000).toISOString(),
      matched: 1, evaluated: 1, changed: 1, unchanged: 0, errors: 0, selection_fingerprint: 's',
      spec_fingerprint: 'x', target_fingerprint: 't', result_fingerprint: 'r', confirmed: false,
      requires_external_race_ack: true, preview_token: 'token' })
    if (path === '/previews/p1/documents') return json({ page: 1, page_size: 25, total: 1, page_count: 1,
      items: [{ document_id: 7, title: 'Invoice', status: 'change', issue: null, changes: [{
        field: { source: 'custom_field', field_id: 1 }, status: 'change', issue: null,
        before: { ...present(null), kind: 'absent' }, intended: present('FA-1') }] }] })
    if (path === '/suggestions/apply') return json({ id: 31 })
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
    await page.getByRole('checkbox', { name: l.reviewed }).check()
    await page.getByRole('checkbox', { name: l.race }).check()
    await checkPage(page)
    expect(writes).not.toContain('POST /suggestions/apply')
    await page.getByRole('button', { name: l.apply }).click()
    await expect(page.getByRole('link', { name: l.follow })).toBeVisible()
  })
}
