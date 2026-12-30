import { expect, test, type Page } from '@playwright/test'

import { checkPage, envelope, job as jobView, LAYOUTS, mockApi, preview, type Locale } from './mock'

const labels = {
  en: { title: 'Title', reference: 'Reference', export: 'Download the table', exported: 'Table downloaded.',
    file: 'Your corrected table (.csv file)', check: 'Check the table', problem: 'This document changed in Paperless since the download.',
    refused: 'Nothing was changed.', ask: 'Change 1 document in Paperless?', apply: 'Yes, change them',
    progress: 'Changing: 12 of 40.', pause: 'Pause', paused: 'Paused. Nothing is sent', resume: 'Resume', stop: 'Stop',
    confirm: 'Yes, stop', stopped: 'Stopped. The remaining documents did not change.',
    restore: 'Undo the change of Title' },
  fr: { title: 'Titre', reference: 'Reference', export: 'Télécharger le tableau', exported: 'Tableau téléchargé.',
    file: 'Votre tableau corrigé (fichier .csv)', check: 'Vérifier le tableau', problem: 'Ce document a changé dans Paperless depuis le téléchargement.',
    refused: 'Rien n’a été modifié.', ask: 'Modifier 1 document dans Paperless ?', apply: 'Oui, modifier',
    progress: 'Modification en cours : 12 sur 40.', pause: 'Mettre en pause', paused: 'En pause. Rien n’est envoyé',
    resume: 'Reprendre', stop: 'Arrêter', confirm: 'Oui, arrêter', stopped: 'Arrêté. Les documents restants n’ont pas changé.',
    restore: 'Annuler le changement de Titre' },
} as const

const present = (raw: unknown) => ({ kind: 'present', raw, monetary: null, select_option_id: null, select_label: null })

/** The first import finds a problem; the second one, after a fix, gives a preview. */
async function mockCorrections(page: Page, locale: Locale) {
  let imports = 0
  let status = 'running'
  const job = () => jobView({ status, total: 40, processed: 12, source_kind: 'csv', dataset_query: null, schedule_id: 4,
    resumable: status === 'paused', pausable: status === 'running', stoppable: status !== 'cancelled' },
  { succeeded: 12, [status === 'cancelled' ? 'cancelled' : 'pending']: 28 })
  return mockApi(page, locale, async ({ method, path, route }) => {
    if (path === '/corrections/exports' && method === 'POST') {
      await route.fulfill({ contentType: 'text/csv', body: 'x' })
      return null
    }
    if (path === '/corrections/exports') return ([{ id: 'e1', created_at: '2026-12-27T10:00:00Z',
      expires_at: '2027-01-03T10:00:00Z', documents: 40, columns: [{ field: { source: 'core', name: 'title' }, data_type: null }] }])
    if (path === '/corrections/imports') {
      imports += 1
      return (imports === 1
        ? { rows: 40, changed: 0, unchanged: 0, ignored_columns: ['Notes'], issue_count: 1, preview: null,
          issues: [{ code: 'CSV_DOCUMENT_CHANGED', row: 3, document_id: 8, column: null }] }
        : { rows: 40, changed: 1, unchanged: 39, ignored_columns: [], issue_count: 0, issues: [], preview: preview({ matched: 40, evaluated: 40, unchanged: 39 }) })
    }
    if (path === '/previews/p1/documents') return (envelope([{ document_id: 7, title: 'Invoice',
      status: 'change', issue: null, changes: [{ field: { source: 'custom_field', field_id: 1 }, status: 'change',
        issue: null, before: present('fa-1'), intended: present('FA-1') }] }]))

    if (path === '/corrections/apply') return (job())
    const action = /^\/jobs\/31\/(pause|resume|stop)$/u.exec(path)?.[1]
    if (action) {
      status = { pause: 'paused', resume: 'running', stop: 'cancelled' }[action] as string
      return (job())
    }
    if (path === '/jobs/31') return (job())
    if (path.startsWith('/jobs/31/')) return (envelope([]))

    if (path === '/documents/7') return ({ id: 7, title: 'Invoice', correspondent: null, document_type: null,
      storage_path: null, tags: [], created: '2026-01-01', modified: null, added: null, archive_serial_number: null,
      original_file_name: 'invoice.pdf', owner: 1, user_can_change: true, revision: 'a', catalog_revision: 'b',
      definitions: [], custom_fields: [], editable_core_fields: ['title'], editable_custom_types: [] })
    if (path === '/documents/7/history') return (envelope([{ id: 1, job_id: 12, job_type: 'edit',
      job_title: 'Inspector edit', field_key: 'core:title', status: 'succeeded', before: present('invoice'),
      intended: present('Invoice'), written: present('Invoice'), error: null, http_status: null,
      at: '2026-12-27T10:00:00Z', restoration: 'available' }]))
    return undefined
  })
}

for (const [locale, viewport] of LAYOUTS) {
  test(`spreadsheet corrections, stopping a change and undoing an edit: ${locale} at ${viewport.width}px`, async ({ page }) => {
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
    await expect(page.getByText(l.refused)).toBeVisible()
    await expect(page.getByRole('button', { name: l.apply })).toHaveCount(0)
    await checkPage(page)

    await page.getByRole('button', { name: l.check }).click()
    await expect(page.getByText('FA-1', { exact: true })).toBeVisible()
    await expect(page.getByText(l.ask)).toBeVisible()
    await checkPage(page)
    expect(writes).not.toContain('POST /corrections/apply')
    await page.getByRole('button', { name: l.apply }).click()
    await expect(page.getByText(l.progress)).toBeVisible()

    await page.goto('/jobs/31')
    await page.getByRole('button', { name: l.pause, exact: true }).click()
    await expect(page.getByText(l.paused)).toBeVisible()
    await page.getByRole('button', { name: l.resume, exact: true }).click()
    await page.getByRole('button', { name: l.stop, exact: true }).click()
    await checkPage(page)
    expect(writes).not.toContain('POST /jobs/31/stop')
    await page.getByRole('button', { name: l.confirm }).click()
    await expect(page.getByText(l.stopped)).toBeVisible()

    await page.goto('/documents/7')
    await page.getByRole('button', { name: l.restore }).click()
    await checkPage(page)
    // Opening a restore reads nothing back and writes nothing.
    expect(writes.at(-1)).toBe('POST /jobs/31/stop')
  })
}
