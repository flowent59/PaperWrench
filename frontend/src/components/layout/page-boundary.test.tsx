import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'

import { messages } from '@/i18n/messages'
import { PageBoundary } from './page-boundary'

it('offers a reload when a screen cannot be loaded', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  function Broken(): never { throw new Error('private-url') }
  render(<PageBoundary><Broken /></PageBoundary>)
  expect(screen.getByRole('alert')).toHaveTextContent(messages.app.pageFailed)
  expect(screen.getByRole('button', { name: messages.app.reload })).toBeVisible()
  expect(screen.queryByText(/private-url/)).not.toBeInTheDocument()
  log.mockRestore()
})
