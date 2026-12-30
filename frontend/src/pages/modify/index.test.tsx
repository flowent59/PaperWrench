import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  capabilities, CUSTOM_FIELDS, job, listed, listItem, mockApi, PICKER_FIELDS, preview, renderPage, retitled, rowsPage,
} from '@/components/scans/test-utils'
import { messages } from '@/i18n/messages'

import { ModifyRoute, type ModifyState } from './index'

const m = messages.modify

function setup(routes: Record<string, unknown> = {}, state?: ModifyState) {
  const calls = mockApi({ 'GET /filters/capabilities': capabilities(PICKER_FIELDS), 'GET /metadata/custom-fields': CUSTOM_FIELDS,
    'GET /metadata/document-types': [{ id: 1, name: 'Invoice' }], 'GET /suggestions/status': { enabled: false },
    'POST /transformations/validate': { valid: true, issues: [] },
    'POST /transformations/documents/7/evaluate': retitled(7, 'Scan 1', 'Bill 1'),
    'POST /transformations/documents/8/evaluate': { document_id: 8, changes: [] },
    'POST /previews': preview(), 'GET /previews/p1/documents': rowsPage([retitled(7, 'Scan 1', 'Bill 1')]),
    'DELETE /previews/p1': undefined, 'POST /jobs': job(), 'GET /jobs/31': job(), ...routes })
  const page = renderPage(<ModifyRoute />, { pathname: '/modify', state })
  return { calls, page }
}
const posted = (calls: ReturnType<typeof mockApi>, path: string) => calls.filter(call => call.method === 'POST' && call.path === path)

async function correctWord() {
  fireEvent.click(await screen.findByRole('button', { name: m.actions.replace }))
  fireEvent.change(screen.getByLabelText(m.find), { target: { value: 'Scan' } })
  fireEvent.change(screen.getByLabelText(m.replaceWith), { target: { value: 'Bill' } })
}

afterEach(() => vi.unstubAllGlobals())

describe('changing documents', () => {
  it('goes from the action to real documents, a question, the change and its undo', async () => {
    const { calls, page } = setup()
    const result = await screen.findByRole('region', { name: m.result })
    expect(within(result).getByText(m.start)).toBeInTheDocument()
    await correctWord()
    expect((await within(result).findByText('Bill 1')).tagName).toBe('INS')
    expect(within(result).getByText('Scan 2')).toBeInTheDocument()
    expect(posted(calls, '/previews')).toHaveLength(0)

    fireEvent.click(within(result).getByRole('button', { name: m.check }))
    const question = await within(result).findByRole('group', { name: m.confirmLabel })
    expect(question).toHaveTextContent(m.ask(1, '1'))
    expect(question).toHaveTextContent(messages.change.race)
    expect(posted(calls, '/jobs')).toHaveLength(0)
    const yes = within(question).getByRole('button', { name: m.yes })
    await waitFor(() => expect(yes).toBeEnabled())
    fireEvent.click(yes)
    expect(await within(result).findByText(messages.change.done(1, '1'))).toBeInTheDocument()
    expect(within(result).getByRole('button', { name: messages.change.undo })).toBeInTheDocument()
    expect(within(result).getByRole('link', { name: m.automate })).toHaveAttribute('href', '/rules')
    expect(posted(calls, '/jobs').map(call => call.body)).toMatchObject([{ preview_id: 'p1', acknowledge: true,
      acknowledge_external_race: true, exclude_errors: false, transformation: {
        targets: { source: 'dataset', query: {} }, operations: [{ operation: 'replace', find: 'Scan', replacement: 'Bill' }] } }])
    page.unmount()
    expect(calls.some(call => call.method === 'DELETE')).toBe(false)
  })

  it('forgets the check as soon as an answer changes', async () => {
    const { calls } = setup()
    await correctWord()
    fireEvent.click(await screen.findByRole('button', { name: m.check }))
    await screen.findByRole('group', { name: m.confirmLabel })
    fireEvent.change(screen.getByLabelText(m.replaceWith), { target: { value: 'Note' } })
    expect(screen.queryByRole('group', { name: m.confirmLabel })).not.toBeInTheDocument()
    await waitFor(() => expect(calls.some(call => call.method === 'DELETE' && call.path === '/previews/p1')).toBe(true))
  })

  it('says which documents are left alone, and why nothing can change', async () => {
    const { calls } = setup({ 'POST /previews': preview({ changed: 0, errors: 1 }), 'GET /previews/p1/documents': rowsPage([{
      document_id: 7, title: 'Scan 1', status: 'error', issue: null, changes: [{ field: { source: 'core', name: 'title' },
        operation: 'template', status: 'error', before: { kind: 'present', raw: 'Scan 1' }, intended: null,
        issue: { code: 'TEMPLATE_UNRESOLVED', message: '', field_key: 'core:correspondent' } }] }]) })
    await correctWord()
    fireEvent.click(await screen.findByRole('button', { name: m.check }))
    expect(await screen.findByText(m.impossible)).toBeInTheDocument()
    expect(await screen.findByText('Left as is, no correspondent.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: m.yes })).not.toBeInTheDocument()
    expect(posted(calls, '/jobs')).toHaveLength(0)
  })

  it('does not offer to try again when the answer was lost', async () => {
    const { calls } = setup()
    const original = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/jobs') && init?.method === 'POST') { calls.push({ method: 'POST', path: '/jobs', body: null }); throw new TypeError('lost') }
      return original(input, init)
    }))
    await correctWord()
    fireEvent.click(await screen.findByRole('button', { name: m.check }))
    const yes = await screen.findByRole('button', { name: m.yes })
    await waitFor(() => expect(yes).toBeEnabled())
    fireEvent.click(yes)
    expect(await screen.findByText(messages.jobs.uncertainApply)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: m.yes })).not.toBeInTheDocument()
    expect(posted(calls, '/jobs')).toHaveLength(1)
  })

  it('reads a value pointed at in an example', async () => {
    const { calls } = setup({ 'POST /documents/query': listed([listItem(7, 'Bill')]),
      'GET /documents/7/text': { document_id: 7, title: 'Bill', text: 'Total : 79,60 EUR' } },
    { action: 'fill', fieldKey: 'custom_field:2' })
    fireEvent.click(await screen.findByRole('button', { name: m.ways.read }))
    fireEvent.click(await screen.findByRole('button', { name: /79,60/ }))
    fireEvent.click(await screen.findByRole('button', { name: m.check }))
    await waitFor(() => expect(posted(calls, '/previews')[0]?.body).toMatchObject({ operations: [{ operation: 'extract',
      field: { source: 'custom_field', field_id: 2 }, overwrite: false }] }))
  })

  it('takes the documents and the change another page prepared', async () => {
    const { calls } = setup({ 'POST /documents/by-ids': { ...listed([listItem(7, 'Scan 1')]), unavailable_count: 0 } }, {
      targets: { source: 'ids', document_ids: [7] },
      operations: [{ operation: 'normalize', field: { source: 'core', name: 'title' }, mode: 'trim' }] })
    expect(await screen.findByText(m.tickedDocuments(1, '1'))).toBeInTheDocument()
    expect(await screen.findByText(m.advancedOperations)).toBeInTheDocument()
    expect(await screen.findByText('Bill 1')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: m.startOver }))
    expect(screen.getByRole('button', { name: m.actions.rename })).toBeInTheDocument()
    expect(posted(calls, '/documents/query')).toHaveLength(0)
  })

  it('opens the spreadsheet in place of the result', async () => {
    setup({ 'GET /corrections/exports': [] }, { action: 'sheet' })
    expect(await screen.findByRole('button', { name: messages.corrections.export })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: m.result })).not.toBeInTheDocument()
  })
})
