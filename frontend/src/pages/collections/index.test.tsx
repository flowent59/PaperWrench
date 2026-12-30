import { fireEvent, screen, waitFor } from '@testing-library/react'
import { Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CollectionView } from '@/api/types'
import { capabilities, listItem, mockApi, PICKER_FIELDS, renderPage } from '@/components/scans/test-utils'
import { messages } from '@/i18n/messages'

import { CollectionPage, CollectionsPage } from './index'

const m = messages.collections
const FILTERS = { root: { kind: 'group' as const, operator: 'and' as const, children: [{ kind: 'condition' as const,
  field: { source: 'core' as const, name: 'correspondent' }, operator: 'equals' as const, value: 5 }] } }
const collection = (change: Partial<CollectionView> = {}): CollectionView => ({ id: 7, name: 'Bank papers',
  description: null, kind: 'dynamic', filters: FILTERS, member_count: 2, created_at: '', updated_at: '', ...change })
const members = (items: unknown[], page = 1, pages = 1) => ({ page, page_size: 25, page_count: pages, total: items.length, items })
const base = { 'GET /filters/capabilities': capabilities(PICKER_FIELDS) }

/** What the page that changes documents receives. */
function Received() {
  return <output>{JSON.stringify(useLocation().state)}</output>
}
const pages = <Routes>
  <Route path="/collections" element={<CollectionsPage />} />
  <Route path="/collections/:collectionId" element={<CollectionPage />} />
  <Route path="/modify" element={<Received />} />
</Routes>

beforeEach(() => vi.stubGlobal('confirm', () => true))
afterEach(() => vi.unstubAllGlobals())

describe('collections', () => {
  it('creates a collection that fills itself, named after its search', async () => {
    const calls = mockApi({ ...base, 'POST /collections': collection(), 'GET /collections/7/documents': members([]) })
    renderPage(pages, '/collections')
    expect(await screen.findByText(m.empty)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: m.new }))
    fireEvent.click(await screen.findByRole('button', { name: 'Correspondent' }))
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Bank' }))
    expect(screen.getByLabelText(m.askName)).toHaveValue('Bank')
    const save = screen.getByRole('button', { name: m.save })
    await waitFor(() => expect(save).toBeEnabled())
    fireEvent.click(save)
    await waitFor(() => expect(calls.find(call => call.method === 'POST' && call.path === '/collections')?.body)
      .toEqual({ name: 'Bank', description: null, kind: 'dynamic', filters: { root: { ...FILTERS.root, children: [
        { ...FILTERS.root.children[0], field: { source: 'core', name: 'correspondent' } }] } } }))
  })

  it('says what each collection holds in plain words', async () => {
    mockApi({ ...base, 'GET /collections': [collection(), collection({ id: 8, name: 'Broken', member_count: null })] })
    renderPage(pages, '/collections')
    const link = await screen.findByRole('link', { name: 'Bank papers' })
    expect(link).toHaveTextContent(m.count(2, '2'))
    await waitFor(() => expect(link).toHaveTextContent('Bank papersFills itself2 documentsBank'))
    expect(screen.getByRole('link', { name: 'Broken' })).toHaveTextContent(m.unusable)
  })

  it('shows a collection list error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'x' } }), { status: 503 })))
    renderPage(pages, '/collections')
    expect(await screen.findByRole('alert')).toHaveTextContent(messages.errors.codes.INTERNAL_ERROR)
  })

  it('hands every document of a fixed list to the page that changes them', async () => {
    const calls = mockApi({ ...base, 'GET /collections': [collection({ kind: 'static', filters: null })],
      'GET /collections/7/documents': (call: { path: string }) => call.path.includes('page_size=100')
        ? call.path.includes('page=1&') ? members([{ document_id: 1, available: true }, { document_id: 9, available: false }], 1, 2)
          : members([{ document_id: 2, available: true }], 2, 2)
        : members([{ document_id: 1, available: true, document: listItem(1, 'Vacation 1') }]) })
    renderPage(pages, '/collections/7')
    expect(await screen.findByRole('link', { name: 'Vacation 1' })).toHaveAttribute('href', '/documents/1')
    fireEvent.click(await screen.findByRole('button', { name: m.modify }))
    expect(JSON.parse((await screen.findByRole('status')).textContent ?? ''))
      .toEqual({ targets: { source: 'ids', document_ids: [1, 2] } })
    expect(calls.every(call => call.method === 'GET')).toBe(true)
  })

  it('hands the search of a collection that fills itself, and changes it', async () => {
    const calls = mockApi({ ...base, 'GET /collections': [collection()], 'GET /collections/7/documents': members([]),
      'PUT /collections/7': collection() })
    renderPage(pages, '/collections/7')
    fireEvent.click(await screen.findByRole('button', { name: m.change }))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Correspondent' }))
    fireEvent.click(screen.getByRole('button', { name: m.save }))
    await waitFor(() => expect(calls.find(call => call.method === 'PUT')?.body).toMatchObject({
      name: 'Bank papers', filters: { root: { children: [] } } }))
    fireEvent.click(screen.getByRole('button', { name: m.modify }))
    expect(JSON.parse((await screen.findByRole('status')).textContent ?? ''))
      .toEqual({ targets: { source: 'dataset', query: { filters: FILTERS } } })
  })

  it('hides unavailable documents and removes a member', async () => {
    const calls = mockApi({ ...base, 'GET /collections': [collection({ kind: 'static', filters: null })],
      'GET /collections/7/documents': members([{ document_id: 1, available: true, document: listItem(1, 'Vacation 1') },
        { document_id: 99, available: false, document: null }]),
      'DELETE /collections/7/documents': collection() })
    renderPage(pages, '/collections/7')
    expect(await screen.findByText(m.unavailable)).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: `${m.remove} 99` }))
    await waitFor(() => expect(calls.find(call => call.method === 'DELETE')?.body).toEqual({ document_ids: [99] }))
  })
})
