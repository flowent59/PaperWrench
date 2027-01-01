import { expect, test } from '@playwright/test'

import { checkPage, LAYOUTS, mockApi } from './mock'

const labels = {
  en: { address: /Address of the AI server/, find: 'Find the models', model: 'Model', save: 'Save', saved: 'Setting saved. You can test it.',
    documents: /From my documents/, pick: 'Choose the documents', send: 'Send these 2 texts', review: 'Review the organization',
    remove: 'Remove Housing', create: 'Create 1 name in Paperless', yes: 'Yes, create', done: 'Done: 1 name created.' },
  fr: { address: /Adresse du serveur d’IA/, find: 'Chercher les modèles', model: 'Modèle', save: 'Enregistrer', saved: 'Réglage enregistré. Vous pouvez le tester.',
    documents: /Partir de mes documents/, pick: 'Choisir les documents', send: 'Envoyer ces 2 textes', review: 'Valider l’organisation',
    remove: 'Retirer Housing', create: 'Créer 1 nom dans Paperless', yes: 'Oui, créer', done: 'C’est fait : 1 nom créé.' },
} as const

const NONE = { editable: true, source: 'none', url: null, model: null, has_key: false, daily_documents: 100, timeout: 120 }
const planned = (kind: string, name: string, data_type: string | null = null) =>
  ({ kind, name, data_type, existing_id: null, documents: 2, seen_as: ['Bill'], kept: true })

for (const [locale, viewport] of LAYOUTS) {
  test(`an AI is connected on screen: ${locale} at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    const l = labels[locale]
    let state: object = NONE
    await mockApi(page, locale, ({ method, path, body }) => {
      if (path === '/notifications') return { available: false, settings: null }
      if (path === '/maintenance') return { database_bytes: 1000, reusable_bytes: 0, jobs: 0, retention_days: null,
        backups: { available: false, interval_hours: 24, keep: 7, last_error: null, items: [] } }
      if (path === '/ai-settings/models') return { names: ['big', 'tiny'] }
      if (path === '/assistants') return { allowed: true, keys: [{ id: 1, name: 'Claude '.repeat(8), reads_text: true,
        created_at: '2027-01-01T10:00:00Z', last_used_at: null }], calls: [] }
      if (path !== '/ai-settings') return undefined
      if (method === 'PUT') state = { ...NONE, ...body() as object, key: undefined, source: 'saved' }
      return state
    })
    await page.goto('/settings')
    await page.getByLabel(l.address).fill('http://ollama:11434')
    await page.getByRole('button', { name: l.find }).click()
    await page.getByRole('combobox', { name: l.model }).selectOption('tiny')
    await checkPage(page)
    await page.getByRole('region', { name: /intell/i }).getByRole('button', { name: l.save }).click()
    await expect(page.getByText(l.saved)).toBeVisible()
  })

  test(`an organization is proposed, reviewed and created: ${locale} at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    const l = labels[locale]
    const writes = await mockApi(page, locale, ({ method, path, route }) => {
      if (path === '/suggestions/status') return { enabled: true, host: 'ollama:11434', model: 'tiny', masking: true,
        max_characters: 8000, remaining_today: 42 }
      if (path === '/organization/overview') return { documents: 250, without_type: 40, tags_used_once: 6, close_names: 2 }
      if (path === '/organization/draft') {
        void route.fulfill(method === 'GET' ? { json: null } : { status: 204 })
        return null
      }
      if (path === '/organization/sample') return { total: 250, items: [7, 8].map(id => ({ document_id: id,
        title: `Scan ${id}`, text: 'x'.repeat(400), shortened: false, masked: 0 })) }
      const id = /^\/organization\/documents\/(\d+)$/u.exec(path)?.[1]
      if (id) return { document_id: Number(id), kind: 'Invoice', subject: 'Housing', details: [] }
      if (path === '/organization/proposal') return { items: [planned('document_type', 'Invoice'), planned('tag', 'Housing')] }
      if (path === '/organization/create') return { items: [{ kind: 'document_type', name: 'Invoice', status: 'created' }] }
      return undefined
    })
    await page.goto('/organization')
    await page.getByRole('button', { name: l.documents }).click()
    await page.getByRole('button', { name: l.pick }).click()
    await expect(page.getByRole('button', { name: l.send })).toBeVisible()
    await checkPage(page)
    expect(writes).toEqual(['POST /organization/sample'])

    await page.getByRole('button', { name: l.send }).click()
    await expect(page.getByRole('heading', { name: l.review })).toBeVisible()
    await page.getByRole('button', { name: l.remove }).click()
    await checkPage(page)
    await page.getByRole('button', { name: l.create }).click()
    expect(writes).not.toContain('POST /organization/create')
    await page.getByRole('button', { name: l.yes }).click()
    await expect(page.getByText(l.done)).toBeVisible()
    await checkPage(page)
  })
}
