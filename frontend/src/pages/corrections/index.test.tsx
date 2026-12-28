import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CsvImportReport } from '@/api/types'
import { mockApi, renderPage } from '@/components/scans/test-utils'
import { messages } from '@/i18n/messages'

import { CorrectionsPage } from '.'

const m = messages.corrections
const preview = { id: 'p1', version: 1, created_at: new Date().toISOString(),
  expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
  matched: 2, evaluated: 2, changed: 1, unchanged: 1, errors: 0, selection_fingerprint: 's',
  spec_fingerprint: 'x', target_fingerprint: 't', result_fingerprint: 'r', confirmed: false,
  requires_external_race_ack: true, preview_token: 'secret' }
const valid = { rows: 2, changed: 1, unchanged: 1, ignored_columns: [], issues: [], issue_count: 0, preview }
const rows = { page: 1, page_size: 25, total: 1, page_count: 1, items: [{ document_id: 7, title: 'Invoice',
  status: 'change', issue: null, changes: [
    { field: { source: 'custom_field', field_id: 1 }, status: 'change', issue: null,
      before: { kind: 'present', raw: 'fa-1' }, intended: { kind: 'present', raw: 'FA-1' } },
    { field: { source: 'core', name: 'correspondent' }, status: 'change', issue: null,
      before: { kind: 'null', raw: null }, intended: { kind: 'present', raw: 5 } }] }] }

function setup(report: CsvImportReport | object = valid) {
  const calls = mockApi({
    'GET /metadata/custom-fields': [
      { id: 1, name: 'Invoice number', data_type: 'string', extra_data: {} },
      { id: 9, name: 'Linked documents', data_type: 'documentlink', extra_data: {} }],
    'GET /corrections/exports': [], 'POST /corrections/exports': {},
    'POST /corrections/imports': report, 'GET /previews/p1/documents': rows,
    'POST /corrections/apply': { id: 31 }, 'DELETE /previews/p1': undefined,
  })
  const page = renderPage(<CorrectionsPage />)
  return { calls, page, user: userEvent.setup() }
}

async function importFile(user: ReturnType<typeof userEvent.setup>) {
  await user.upload(screen.getByLabelText(m.file), new File(['a,b'], 'corrected.csv', { type: 'text/csv' }))
  await user.click(screen.getByRole('button', { name: m.import }))
}

beforeEach(() => {
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => 'blob:csv') })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() })
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('CSV corrections', () => {
  it('exports the chosen fields and offers only those it can write', async () => {
    const { calls, user } = setup()
    expect(screen.getByRole('button', { name: m.export })).toBeDisabled()
    await user.click(await screen.findByRole('checkbox', { name: 'Invoice number' }))
    await user.click(screen.getByRole('checkbox', { name: 'Title' }))
    expect(screen.queryByRole('checkbox', { name: 'Linked documents' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: m.export }))
    await screen.findByText(m.exported)
    expect(calls.find(call => call.method === 'POST' && call.path === '/corrections/exports')?.body).toEqual({
      targets: { source: 'dataset', query: {} }, delimiter: ',',
      columns: [{ source: 'core', name: 'title' }, { source: 'custom_field', field_id: 1 }] })
  })

  it('applies nothing before the preview and both warnings are acknowledged', async () => {
    const { calls, page, user } = setup()
    await importFile(user)
    expect(await screen.findByText('FA-1')).toBeInTheDocument()
    expect(screen.getByText('Bank')).toBeInTheDocument()
    const apply = screen.getByRole('button', { name: m.apply })
    await user.click(screen.getByRole('checkbox', { name: m.acknowledge }))
    expect(apply).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: messages.jobs.acknowledgeRace }))
    expect(calls.some(call => call.path === '/corrections/apply')).toBe(false)
    await user.click(apply)
    expect(await screen.findByRole('link', { name: 'Follow Job #31' })).toHaveAttribute('href', '/jobs/31')
    expect(calls.find(call => call.path === '/corrections/apply')?.body).toMatchObject({
      preview_id: 'p1', preview_token: 'secret', acknowledge: true, acknowledge_external_race: true })
    page.unmount()
    expect(calls.some(call => call.method === 'DELETE')).toBe(false)
  })

  it('lists every problem with its row and column and offers nothing to apply', async () => {
    const { user } = setup({ ...valid, preview: null, issue_count: 2, issues: [
      { code: 'CSV_DOCUMENT_CHANGED', row: 3, document_id: 8, column: null },
      { code: 'CSV_UNKNOWN_MARKER', row: 4, document_id: 9, column: 'custom_field:1' }] })
    await importFile(user)
    expect(await screen.findByText(m.issueCount(2))).toBeInTheDocument()
    const row = screen.getByText(messages.errors.codes.CSV_UNKNOWN_MARKER).closest('tr') as HTMLElement
    expect(within(row).getByText('4')).toBeInTheDocument()
    expect(within(row).getByText('Invoice number')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: m.apply })).not.toBeInTheDocument()
  })

  it('discards the preview when another way of reading dates is chosen', async () => {
    const { calls, user } = setup()
    await importFile(user)
    await screen.findByText('FA-1')
    await user.selectOptions(screen.getByLabelText(m.dateFormat), 'dmy')
    expect(screen.queryByRole('button', { name: m.apply })).not.toBeInTheDocument()
    await waitFor(() => expect(calls.some(call => call.method === 'DELETE' && call.path === '/previews/p1')).toBe(true))
  })
})
