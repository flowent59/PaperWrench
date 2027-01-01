import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { PaperlessLink } from './paperless-link'
import { DocumentPreview } from './preview'

const m = messages.documentPreview

afterEach(() => vi.unstubAllGlobals())

function setup(publicUrl: string | null, children: React.ReactNode) {
  vi.stubGlobal('fetch', vi.fn(async () =>
    new Response(JSON.stringify({ configured: true, public_url: publicUrl }))))
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={cache}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>)
}

it('opens the Paperless page in a new tab, subfolder included', async () => {
  setup('https://example.org/paperless', <PaperlessLink documentId={7} title="Invoice" />)
  const link = await screen.findByRole('link', { name: fillIn(m.paperlessLabel, { name: 'Invoice (#7)' }) })
  expect(link).toHaveAttribute('href', 'https://example.org/paperless/documents/7/details')
  expect(link).toHaveAttribute('target', '_blank')
})

it('says how to turn the link on only where asked', async () => {
  setup(null, <><PaperlessLink documentId={7} title="Invoice" />
    <DocumentPreview documentId={7} title="Invoice" explainMissing /></>)
  expect(await screen.findByRole('link', { name: m.enableLink })).toHaveAttribute('href', '/settings')
  expect(screen.getAllByRole('link')).toHaveLength(1)
})
