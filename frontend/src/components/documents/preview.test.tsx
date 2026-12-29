import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { fillIn } from '@/i18n/format'
import { errorMessage } from '@/i18n/errors'
import { messages } from '@/i18n/messages'
import { ApiError } from '@/api/client'

import { DocumentPreview } from './preview'

const m = messages.documentPreview
const NAME = 'Invoice (#7)'

afterEach(() => vi.unstubAllGlobals())

function setup(file: () => Response, publicUrl: string | null = null) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) =>
    String(input).endsWith('/preview') ? file()
      : new Response(JSON.stringify({ configured: true, public_url: publicUrl }))))
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={cache}>
    <DocumentPreview documentId={7} title="Invoice" /></QueryClientProvider>)
}

it('shows the file in a window and links to Paperless at its public address', async () => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:file', revokeObjectURL: vi.fn() }))
  const { container } = setup(() => new Response('%PDF'), 'https://docs.example.org')
  expect(container.querySelector('img')).toHaveAttribute('src', '/api/v1/documents/7/thumb')
  expect(await screen.findByRole('link', { name: fillIn(m.paperlessLabel, { name: NAME }) }))
    .toHaveAttribute('href', 'https://docs.example.org/documents/7/details')
  fireEvent.click(screen.getByRole('button', { name: fillIn(m.show, { name: NAME }) }))
  expect(await screen.findByTitle(NAME)).toHaveAttribute('src', 'blob:file')
  fireEvent.click(screen.getByRole('button', { name: messages.app.close }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('explains a refused file and does without a thumbnail or a public address', async () => {
  const { container } = setup(() => new Response(JSON.stringify(
    { error: { code: 'FILE_NOT_VIEWABLE' } }), { status: 415 }))
  fireEvent.error(container.querySelector('img') as HTMLImageElement)
  expect(screen.getByText(m.noThumbnail)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: fillIn(m.show, { name: NAME }) }))
  expect(await screen.findByRole('alert'))
    .toHaveTextContent(errorMessage(new ApiError(415, { code: 'FILE_NOT_VIEWABLE' })))
  expect(screen.queryByRole('link')).not.toBeInTheDocument()
})
