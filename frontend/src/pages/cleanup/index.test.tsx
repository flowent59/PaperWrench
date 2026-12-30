import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import type { CleanupItem } from '@/api/types'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { CleanupPage } from './index'
import { mergeTransformation } from './model'

const m = messages.cleanup

afterEach(() => vi.unstubAllGlobals())

function item(id: number, name: string, values: Partial<CleanupItem> = {}): CleanupItem {
  return { id, name, document_count: 0, user_can_change: true, is_inbox_tag: false,
    has_children: false, automatic: false, ...values }
}

function setup(view: object, remove: () => Response = () => new Response(null, { status: 204 })) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    if (String(input).endsWith('/delete')) return remove()
    if (String(input).includes('/cleanup/')) return new Response(JSON.stringify(view))
    return new Response(JSON.stringify({ error: { code: 'VALIDATION_ERROR' } }), { status: 422 })
  })
  vi.stubGlobal('fetch', fetchMock)
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={cache}><MemoryRouter><CleanupPage /></MemoryRouter></QueryClientProvider>)
  const posted = (path: string) => fetchMock.mock.calls
    .filter(([url, init]) => init?.method === 'POST' && String(url).endsWith(path))
    .map(([, init]) => JSON.parse(String(init?.body)))
  return { posted }
}

it('merges into the most used item through an ordinary preview', async () => {
  const { posted } = setup({ counts_complete: true, unused: [], close: [[1, 2, 3]], items: [
    item(1, 'Impot', { document_count: 1 }), item(2, 'Impôts', { document_count: 9 }), item(3, 'IMPOT')] })
  fireEvent.click(await screen.findByRole('button', { name: fillIn(m.mergeUnder, { name: 'Impôts' }) }))
  expect(screen.getByRole('radio', { name: /Impôts/ })).toBeChecked()
  fireEvent.click(screen.getByRole('button', { name: fillIn(m.leaveOut, { name: 'IMPOT' }) }))
  fireEvent.click(screen.getByRole('button', { name: messages.modify.check }))
  await waitFor(() => expect(posted('/previews')).toHaveLength(1))
  expect(JSON.stringify(posted('/previews')[0])).toContain(JSON.stringify(mergeTransformation('tags', 2, [1]).operations))
})

it('writes one reassignment for each kind', () => {
  expect(mergeTransformation('tags', 2, [1, 3]).operations).toEqual([
    { operation: 'tags_delta', field: { source: 'core', name: 'tags' }, add: [2], remove: [1, 3] }])
  expect(mergeTransformation('document-types', 2, [1]).operations).toEqual([
    { operation: 'set', field: { source: 'core', name: 'document_type' }, value: 2 }])
})

it('never merges away a tag that has sub-tags', async () => {
  setup({ counts_complete: true, unused: [], close: [[1, 2]], items: [
    item(1, 'Home', { has_children: true }), item(2, 'home', { document_count: 5 })] })
  fireEvent.click(await screen.findByRole('button', { name: fillIn(m.mergeUnder, { name: 'Home' }) }))
  expect(screen.getByRole('radio', { name: /Home/ })).toBeChecked()
  fireEvent.click(screen.getByRole('radio', { name: /home/ }))
  expect(screen.getByRole('alert')).toHaveTextContent('Home')
  expect(screen.queryByRole('button', { name: messages.modify.check })).not.toBeInTheDocument()
})

it('deletes only after a confirmation and explains a refusal', async () => {
  const { posted } = setup({ counts_complete: true, unused: [4], close: [], items: [item(4, 'Old', { automatic: true })] },
    () => new Response(JSON.stringify({ error: { code: 'CLEANUP_IN_TRASH' } }), { status: 409 }))
  fireEvent.click(await screen.findByRole('button', { name: fillIn(m.deleteLabel, { name: 'Old' }) }))
  const dialog = screen.getByRole('dialog', { name: fillIn(m.deleteTitle, { name: 'Old' }) })
  expect(dialog).toHaveTextContent(m.deleteAutomatic)
  expect(posted('/delete')).toHaveLength(0)
  fireEvent.click(within(dialog).getByRole('button', { name: m.deleteConfirm }))
  expect(await within(dialog).findByRole('alert')).toBeInTheDocument()
  expect(within(dialog).getByRole('button', { name: m.deleteConfirm })).toBeDisabled()
  expect(posted('/delete')).toEqual([{ name: 'Old' }])
})

it('cannot delete when some documents may be hidden', async () => {
  setup({ counts_complete: false, unused: [4], close: [], items: [item(4, 'Old')] })
  expect(await screen.findByText(m.partialCounts)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: fillIn(m.deleteLabel, { name: 'Old' }) })).toBeDisabled()
})
