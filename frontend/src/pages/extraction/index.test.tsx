import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { messages } from '@/i18n/messages'

import { ExtractionPage } from './index'

const m = messages.extraction
const fields = [{ id: 2, name: 'Montant', data_type: 'monetary', extra_data: {} }]
const operation = {
  operation: 'extract', field: { source: 'custom_field', field_id: 2, display_name: 'Montant' },
  source: 'content', overwrite: false, origin: null,
  pattern: { pattern: 'Net (\\d+)', group: 1, ignore_case: true, accept_identical: false,
    conversion: { kind: 'monetary', currency: 'EUR', decimal: 'comma', thousands: 'space' } },
}
const template = { id: 9, revision: 3, name: 'Net à payer', description: '', operation,
  updated_at: '2026-12-27T00:00:00Z' }

function setup(routes: Record<string, unknown> = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace(/^.*\/api\/v1/u, '')
    const key = `${init?.method ?? 'GET'} ${path}`
    const body = routes[key] ?? (path === '/metadata/custom-fields' ? fields : [])
    return new Response(JSON.stringify(body))
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><ExtractionPage /></QueryClientProvider>)
  return (suffix: string) => {
    const call = fetchMock.mock.calls.find(([url, init]) => String(url).endsWith(suffix) && init?.method)
    return call ? JSON.parse(String(call[1]?.body)) as Record<string, unknown> : null
  }
}

async function amountExample() {
  const button = screen.getByRole('button', { name: m.exampleNames.amount })
  await waitFor(() => expect(button).toBeEnabled())
  fireEvent.click(button)
}

afterEach(() => vi.unstubAllGlobals())

describe('extraction page', () => {
  it('tests an example on chosen documents and shows the match in context', async () => {
    const body = setup({ 'POST /extraction/test': { total: 12, items: [
      { document_id: 5, title: 'Facture', status: 'unique', error: null, truncated: false,
        matches: [{ before: 'Total: ', text: '120,00', after: ' EUR', value: 'EUR120.00', error: null }],
        change: { field: operation.field, operation: 'extract', status: 'change', issue: null,
          before: { kind: 'absent', raw: null }, intended: { kind: 'present', raw: 'EUR120.00' } } },
      { document_id: 6, title: 'Avoir', status: 'multiple', error: null, truncated: false, matches: [],
        change: { field: operation.field, operation: 'extract', status: 'unchanged',
          before: { kind: 'absent', raw: null }, intended: { kind: 'absent', raw: null },
          issue: { code: 'EXTRACTION_AMBIGUOUS', message: '', field_key: null } } },
    ] } })
    await amountExample()
    fireEvent.change(screen.getByLabelText(messages.transformations.ids), { target: { value: '5, 6, 5' } })
    fireEvent.click(screen.getByRole('button', { name: m.test }))
    const results = await screen.findByRole('region', { name: m.results })
    expect(within(results).getByText('120,00').tagName).toBe('MARK')
    expect(within(results).getByText(m.statuses.multiple)).toBeInTheDocument()
    expect(within(results).getByText(messages.errors.codes.EXTRACTION_AMBIGUOUS)).toBeInTheDocument()
    expect(body('/extraction/test')?.targets).toEqual({ source: 'ids', document_ids: [5, 6] })

    fireEvent.change(screen.getByLabelText(m.pattern), { target: { value: '(other)' } })
    expect(within(results).getByText(m.testOutdated)).toBeInTheDocument()
    expect(within(results).queryByText('120,00')).not.toBeInTheDocument()
  })

  it('says what is missing instead of offering a preview', async () => {
    setup()
    expect(await screen.findByText(m.enterIds)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: messages.preview.create })).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(messages.transformations.ids), { target: { value: '5' } })
    await amountExample()
    expect(screen.getByRole('button', { name: messages.preview.create })).toBeInTheDocument()
  })

  it('previews an opened template with its exact version', async () => {
    const body = setup({ 'GET /extraction/templates': [template] })
    fireEvent.click(await screen.findByRole('button', { name: `${m.open} ${template.name}` }))
    fireEvent.change(screen.getByLabelText(messages.transformations.ids), { target: { value: '5' } })
    fireEvent.click(await screen.findByRole('button', { name: messages.preview.create }))
    await waitFor(() => expect(body('/previews')).not.toBeNull())
    const [sent] = body('/previews')?.operations as { origin: unknown }[]
    expect(sent?.origin).toEqual({ template_id: 9, revision: 3, name: template.name })
  })

  it('saves an edited template against the version it was opened at', async () => {
    const body = setup({ 'GET /extraction/templates': [template],
      'PUT /extraction/templates/9': { ...template, revision: 4 } })
    fireEvent.click(await screen.findByRole('button', { name: `${m.open} ${template.name}` }))
    fireEvent.change(screen.getByLabelText(m.pattern), { target: { value: 'Brut (\\d+)' } })
    expect(await screen.findByText(m.unsaved)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: m.saveChanges.replace('{revision}', '4') }))
    await waitFor(() => expect(body('/extraction/templates/9')?.expected_revision).toBe(3))
    expect(await screen.findByText(m.saved)).toBeInTheDocument()
  })
})
