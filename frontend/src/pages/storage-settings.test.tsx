import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { ApiError, maintenanceApi } from '@/api/client'
import type { StorageView } from '@/api/types'
import { formatBytes } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { StorageSettings } from './storage-settings'

const m = messages.storage
const view: StorageView = {
  database_bytes: 12_400_000, reusable_bytes: 0, jobs: 12, retention_days: null,
  backups: { available: true, interval_hours: 0, keep: 7, last_error: null, items: [] },
}

function setup(value: Partial<StorageView> = {}) {
  vi.spyOn(maintenanceApi, 'storage').mockResolvedValue({ ...view, ...value })
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <StorageSettings />
  </QueryClientProvider>)
  return userEvent.setup()
}

afterEach(() => vi.restoreAllMocks())

it('formats sizes in the active language', () => {
  expect(formatBytes(0, 'en')).toBe('0 byte')
  expect(formatBytes(12_400_000, 'en')).toBe('12.4 MB')
  expect(formatBytes(12_400_000, 'fr')).toMatch(/^12,4\sMo$/u)
})

it('shows what a duration removes before saving it', async () => {
  vi.spyOn(maintenanceApi, 'previewRetention').mockResolvedValue({ days: 365, jobs: 4 })
  const save = vi.spyOn(maintenanceApi, 'setRetention').mockResolvedValue({})
  const user = setup()
  await user.selectOptions(await screen.findByLabelText(m.retention), '365')
  expect(await screen.findByText(m.affected.replace('{count}', '4'))).toBeVisible()
  expect(screen.getByText(m.warning)).toBeVisible()
  expect(save).not.toHaveBeenCalled()
  const apply = screen.getByRole('button', { name: m.apply })
  expect(apply).toBeDisabled()
  await user.click(screen.getByLabelText(m.acknowledge))
  await user.click(apply)
  expect(save).toHaveBeenCalledWith(365, 4)
  expect(await screen.findByText(m.saved)).toBeVisible()
})

it('asks for a new look when the count changed', async () => {
  vi.spyOn(maintenanceApi, 'previewRetention').mockResolvedValue({ days: 90, jobs: 4 })
  vi.spyOn(maintenanceApi, 'setRetention').mockRejectedValue(
    new ApiError(409, { code: 'CONFLICT', message: '', params: null, details: null }))
  const user = setup()
  await user.selectOptions(await screen.findByLabelText(m.retention), '90')
  await user.click(await screen.findByLabelText(m.acknowledge))
  await user.click(screen.getByRole('button', { name: m.apply }))
  expect(await screen.findByRole('alert')).toHaveTextContent(m.changed)
  expect(screen.queryByRole('button', { name: m.apply })).not.toBeInTheDocument()
})

it('keeps the history forever without a confirmation', async () => {
  const save = vi.spyOn(maintenanceApi, 'setRetention').mockResolvedValue({})
  const user = setup({ retention_days: 90 })
  await user.selectOptions(await screen.findByLabelText(m.retention), '')
  expect(save).toHaveBeenCalledWith(null, 0)
})

it('backs up on demand and explains a failure', async () => {
  const backup = vi.spyOn(maintenanceApi, 'backup').mockResolvedValue(
    { name: 'x', kind: 'manual', created_at: '2026-12-29T10:00:00Z', bytes: 1 })
  const user = setup({ backups: { ...view.backups, last_error: 'BACKUP_NO_SPACE', items: [
    { name: 'paperwrench-auto-20261229T100000Z.db', kind: 'auto', created_at: '2026-12-29T10:00:00Z', bytes: 2000 },
  ] } })
  expect(await screen.findByRole('alert')).toHaveTextContent(messages.errors.codes.BACKUP_NO_SPACE)
  expect(screen.getByText('paperwrench-auto-20261229T100000Z.db')).toBeVisible()
  await user.click(screen.getByRole('button', { name: m.now }))
  expect(backup).toHaveBeenCalledOnce()
})
