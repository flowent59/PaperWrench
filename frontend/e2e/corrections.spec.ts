import { expect, test, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'

const labels = {
  en: { title: 'Title', reference: 'Reference', export: 'Export as CSV', exported: 'File downloaded.',
    file: 'Corrected CSV file', check: 'Check the file', problem: 'The document changed in Paperless since the export.',
    reviewed: 'I have reviewed the proposed changes.', race: 'I understand that concurrent external custom-field edits can be lost.',
    apply: 'Apply the corrections', follow: 'Follow Job #31', pause: 'Pause', paused: 'Paused. Nothing is sent',
    resume: 'Resume unsent targets', stop: 'Stop', confirm: 'Stop this Job', stopped: 'Stopped. Documents not sent',
    restore: 'Restore Title, Job #12', scope: 'Restores every field this Job changed on this document.' },
  fr: { title: 'Titre', reference: 'Reference', export: 'Exporter en CSV', exported: 'Fichier téléchargé.',
    file: 'Fichier CSV corrigé', check: 'Vérifier le fichier', problem: "Le document a changé dans Paperless depuis l'export.",
    reviewed: "J'ai vérifié les changements proposés.", race: 'Je comprends que les modifications externes simultanées de champs personnalisés peuvent être perdues.',
    apply: 'Appliquer les corrections', follow: 'Suivre la tâche #31', pause: 'Mettre en pause', paused: "En pause. Rien n'est envoyé",
    resume: 'Reprendre les cibles non envoyées', stop: 'Arrêter', confirm: 'Arrêter cette tâche', stopped: 'Arrêtée. Les documents non envoyés',
    restore: 'Restaurer Titre, tâche #12', scope: 'Restaure tous les champs que cette tâche a modifiés sur ce document.' },
} as const

const present = (raw: unknown) => ({ kind: 'present', raw, monetary: null, select_option_id: null, select_label: null })
const envelope = (items: unknown[]) => ({ items, page: 1, page_size: 25, total: items.length, page_count: 1 })

/** The first import finds a problem; the second one, after a fix, gives a preview. */
async function mockCorrections(page: Page, locale: 'en' | 'fr') {
  let imports = 0
  let status = 'running'
  const writes: string[] = []
  const job = () => ({ id: 31, type: 'transform', title: 'CSV corrections', status, rule_id: null,
    rollback_of_job_id: null, rollback_job_id: null, total: 40, processed: 12, source_kind: 'csv',
    dataset_query: null, operations: [], preview: null, created_at: '2026-12-27T10:00:00Z',
    started_at: '2026-12-27T10:00:01Z', finished_at: null, resumable: status === 'paused',
    pausable: status === 'running', stoppable: status !== 'cancelled', schedule_id: 4,
    counts: { pending: status === 'cancelled' ? 0 : 28, reading: 0, writing: 0, succeeded: 12, unchanged: 0,
      conflict: 0, permission: 0, missing: 0, failed: 0, ambiguous: 0, cancelled: status === 'cancelled' ? 28 : 0 } })
  await page.route('**/api/v1/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname.replace('/api/v1', '')
    const method = request.method()
    if (method !== 'GET') writes.push(`${method} ${path}`)
    const json = (body: unknown) => route.fulfill({ json: body })
    if (path === '/auth/me') return json({ user_id: 91, username: 'tester', display_name: 'Tester',
      expires_at: '2099-01-01T00:00:00Z', csrf_token: 'corrections-csrf', locale })
    if (path === '/system/health') return json({ status: 'ok' })
    if (path === '/system/paperless') return json({ configured: true, connected: true, compatible: true })
    if (path === '/filters/capabilities') return json({ fields: [{ key: 'core:title', label: 'Title',
      field_type: 'text', source: 'core', custom_field_id: null, reference_kind: null, select_options: [],
      operators: [] }], search_modes: [], operator_semantics: {}, grouping: { and_supported: true,
        or_custom_fields_supported: true, or_core_fields_supported: false, or_mixed_supported: false,
        not_supported: false, max_conditions: 50, max_depth: 10, custom_field_max_depth: 10,
        custom_field_max_conditions: 20 } })
    if (path === '/metadata/custom-fields') return json([
      { id: 1, name: 'Reference', data_type: 'string', extra_data: {} }])

    if (path === '/corrections/exports' && method === 'POST') return route.fulfill({ contentType: 'text/csv', body: 'x' })
    if (path === '/corrections/exports') return json([{ id: 'e1', created_at: '2026-12-27T10:00:00Z',
      expires_at: '2027-01-03T10:00:00Z', documents: 40, columns: [{ field: { source: 'core', name: 'title' }, data_type: null }] }])
    if (path === '/corrections/imports') {
      imports += 1
      return json(imports === 1
        ? { rows: 40, changed: 0, unchanged: 0, ignored_columns: ['Notes'], issue_count: 1, preview: null,
          issues: [{ code: 'CSV_DOCUMENT_CHANGED', row: 3, document_id: 8, column: null }] }
        : { rows: 40, changed: 1, unchanged: 39, ignored_columns: [], issue_count: 0, issues: [], preview: {
          id: 'p1', version: 1, created_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 1_800_000).toISOString(), matched: 40, evaluated: 40, changed: 1,
          unchanged: 39, errors: 0, selection_fingerprint: 's', spec_fingerprint: 'x', target_fingerprint: 't',
          result_fingerprint: 'r', confirmed: false, requires_external_race_ack: true, preview_token: 'token' } })
    }
    if (path === '/previews/p1/documents') return json(envelope([{ document_id: 7, title: 'Invoice',
      status: 'change', issue: null, changes: [{ field: { source: 'custom_field', field_id: 1 }, status: 'change',
        issue: null, before: present('fa-1'), intended: present('FA-1') }] }]))

    if (path === '/corrections/apply') return json(job())
    const action = /^\/jobs\/31\/(pause|resume|stop)$/u.exec(path)?.[1]
    if (action) {
      status = { pause: 'paused', resume: 'running', stop: 'cancelled' }[action] as string
      return json(job())
    }
    if (path === '/jobs/31') return json(job())
    if (path.startsWith('/jobs/31/')) return json(envelope([]))

    if (path === '/documents/7') return json({ id: 7, title: 'Invoice', correspondent: null, document_type: null,
      storage_path: null, tags: [], created: '2026-01-01', modified: null, added: null, archive_serial_number: null,
      original_file_name: 'invoice.pdf', owner: 1, user_can_change: true, revision: 'a', catalog_revision: 'b',
      definitions: [], custom_fields: [], editable_core_fields: ['title'], editable_custom_types: [] })
    if (path === '/documents/7/history') return json(envelope([{ id: 1, job_id: 12, job_type: 'edit',
      job_title: 'Inspector edit', field_key: 'core:title', status: 'succeeded', before: present('invoice'),
      intended: present('Invoice'), written: present('Invoice'), error: null, http_status: null,
      at: '2026-12-27T10:00:00Z', restoration: 'available' }]))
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
  test(`CSV corrections, Job controls and edit history: ${locale} at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    const l = labels[locale]
    const writes = await mockCorrections(page, locale)
    const file = { name: 'corrected.csv', mimeType: 'text/csv', buffer: Buffer.from('a;b') }

    await page.goto('/corrections')
    await page.getByRole('checkbox', { name: l.title, exact: true }).check()
    await page.getByRole('checkbox', { name: l.reference, exact: true }).check()
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: l.export }).click()
    expect((await download).suggestedFilename()).toMatch(/^paperwrench-corrections-.*\.csv$/u)
    await expect(page.getByText(l.exported)).toBeVisible()

    await page.getByLabel(l.file).setInputFiles(file)
    await page.getByRole('button', { name: l.check }).click()
    await expect(page.getByText(l.problem)).toBeVisible()
    await expect(page.getByRole('button', { name: l.apply })).toHaveCount(0)
    await checkPage(page)

    await page.getByRole('button', { name: l.check }).click()
    await expect(page.getByText('FA-1', { exact: true })).toBeVisible()
    await page.getByRole('checkbox', { name: l.reviewed }).check()
    await expect(page.getByRole('button', { name: l.apply })).toBeDisabled()
    await page.getByRole('checkbox', { name: l.race }).check()
    await checkPage(page)
    expect(writes).not.toContain('POST /corrections/apply')
    await page.getByRole('button', { name: l.apply }).click()
    await page.getByRole('link', { name: l.follow }).click()

    await page.getByRole('button', { name: l.pause, exact: true }).click()
    await expect(page.getByText(l.paused)).toBeVisible()
    await page.getByRole('button', { name: l.resume }).click()
    await page.getByRole('button', { name: l.stop, exact: true }).click()
    await checkPage(page)
    expect(writes).not.toContain('POST /jobs/31/stop')
    await page.getByRole('button', { name: l.confirm }).click()
    await expect(page.getByText(l.stopped)).toBeVisible()

    await page.goto('/documents/7')
    await page.getByRole('button', { name: l.restore }).click()
    await expect(page.getByText(l.scope)).toBeVisible()
    await checkPage(page)
    // Opening a restore reads nothing back and writes nothing.
    expect(writes.at(-1)).toBe('POST /jobs/31/stop')
  })
}
