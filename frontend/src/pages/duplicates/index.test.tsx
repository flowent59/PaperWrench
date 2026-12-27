import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { DuplicateReview } from '@/api/types'
import { mockApi, renderPage, scan } from '@/components/scans/test-utils'

import { DuplicatesPage } from './index'

const done = scan({ kind: 'duplicates', target_id: 0, summary: { groups: 1, documents: 2 } })
const open: DuplicateReview = { state: 'open', decision: null, reference_document_id: null }
const member = (id: number, title: string, amount: string) => ({
  document_id: id, available: true, title, original_file_name: `${title}.pdf`,
  correspondent: { id: 5, name: 'Bank' }, document_type: null, added: '2026-12-01T10:00:00Z',
  values: { title, amount, date: '2026-11-30' }, identical_to: id === 7 ? [8] : [7],
})

afterEach(() => vi.unstubAllGlobals())

describe('duplicates workshop', () => {
  it('asks for the fields a combination needs before searching', async () => {
    const calls = mockApi({
      'GET /scans/latest': null,
      'POST /duplicates/scans': { ...done, status: 'running' },
      'POST /scans/scan-1/advance': done,
      'GET /duplicates/scans/scan-1/groups': { items: [], page: 1, page_size: 10, total: 0,
        page_count: 0, counts: {} },
    })
    renderPage(<DuplicatesPage />)
    fireEvent.click(await screen.findByLabelText('Same reference'))
    const start = screen.getByRole('button', { name: 'Check all documents' })
    expect(start).toBeDisabled()
    await screen.findByRole('option', { name: 'Invoice number' })
    fireEvent.change(screen.getByLabelText('Reference field'), { target: { value: 'custom_field:1' } })
    expect(start).toBeEnabled()
    fireEvent.click(start)
    expect(await screen.findByText(/No probable duplicate was found/)).toBeInTheDocument()
    expect(calls.find(call => call.path === '/duplicates/scans')?.body).toMatchObject({ criteria: {
      combinations: [['reference'], ['date', 'title'], ['correspondent', 'title']],
      reference_field: { source: 'custom_field', field_id: 1 }, amount_field: null,
    } })
  })

  it('compares a group and records a decision with its reference', async () => {
    let review = open
    const calls = mockApi({
      'GET /scans/latest': done,
      'GET /duplicates/scans/scan-1/search': { query: {}, criteria: {
        combinations: [['date', 'title']], reference_field: null, amount_field: null,
        date_field: { source: 'core', name: 'created' } } },
      'GET /duplicates/scans/scan-1/groups': () => ({
        items: [{ key: 'abc', size: 2, oversized: false, titles: ['Statement', 'Statement (2)'], review }],
        page: 1, page_size: 10, total: 1, page_count: 1, counts: { [review.state]: 1 } }),
      'GET /duplicates/scans/scan-1/groups/abc': () => ({ key: 'abc', size: 2, outdated: false, review,
        members: [member(7, 'Statement', 'EUR10.00'), member(8, 'Statement (2)', 'EUR10.00')],
        reasons: [{ combination: ['date', 'title'], document_ids: [7, 8] }] }),
      'PUT /duplicates/scans/scan-1/groups/abc/review': () => {
        review = { state: 'duplicates', decision: 'duplicates', reference_document_id: 7 }
        return review
      },
    })
    renderPage(<DuplicatesPage />)
    expect(await screen.findByLabelText('Same title and same date')).toBeChecked()
    expect(screen.getByLabelText('Same correspondent and same title')).not.toBeChecked()
    fireEvent.click(await screen.findByRole('button', { name: 'Compare Statement' }))
    expect(await screen.findByText('date + title: documents #7, #8')).toBeInTheDocument()
    expect(screen.getByText('Same file as #8')).toBeInTheDocument()
    expect(within(screen.getByRole('row', { name: /^Title/ })).getByText('Different value')).toBeInTheDocument()
    expect(within(screen.getByRole('row', { name: /^Amount/ })).queryByText('Different value')).toBeNull()

    fireEvent.change(screen.getByLabelText(/Document to keep as reference/), { target: { value: '7' } })
    fireEvent.click(screen.getByRole('button', { name: 'These are duplicates' }))
    expect(await screen.findByRole('button', { name: 'Cancel this decision' })).toBeInTheDocument()
    await waitFor(() => expect(calls.find(call => call.method === 'PUT')?.body)
      .toEqual({ decision: 'duplicates', reference_document_id: 7 }))
  })
})
