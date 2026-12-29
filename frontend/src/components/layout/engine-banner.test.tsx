import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { messages } from '@/i18n/messages'

import { EngineBanner } from './engine-banner'

const m = messages.system.engine
afterEach(() => vi.unstubAllGlobals())

function show(health: object) {
  const mock = vi.fn(async () => new Response(JSON.stringify(health)))
  vi.stubGlobal('fetch', mock)
  render(<QueryClientProvider client={new QueryClient()}><EngineBanner /></QueryClientProvider>)
  return mock
}

it.each([
  [{ status: 'degraded', jobs: 'stopped', scheduler: 'error' }, m.jobsStopped],
  [{ status: 'degraded', jobs: 'recovering', scheduler: 'ok' }, m.jobsRecovering],
  [{ status: 'degraded', jobs: 'ok', scheduler: 'error' }, m.scheduler],
])('says what is not running', async (health, text) => {
  show(health)
  expect(await screen.findByRole('alert')).toHaveTextContent(text)
})

it('stays silent when everything runs', async () => {
  const mock = show({ status: 'ok', jobs: 'ok', scheduler: 'ok' })
  await waitFor(() => expect(mock).toHaveBeenCalled())
  expect(screen.queryByRole('alert')).toBeNull()
})
