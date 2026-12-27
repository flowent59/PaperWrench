import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Expectation } from '@/api/types'
import { mockApi, renderPage, scan } from '@/components/scans/test-utils'

import { ExpectationsPage } from './index'
import { periodLabel } from './model'

const saved: Expectation = { id: 3, name: 'Statements', definition: {
  applies_when: {}, frequency: 'monthly', start: '2026-10-01', end: null,
  period_field: { source: 'core', name: 'created' }, grace_days: 10, timezone: 'Europe/Paris',
  group_by: { source: 'core', name: 'correspondent' }, expected_groups: [5],
} }
const done = scan({ kind: 'expectation', target_id: 3 })
const period = (key: string) => ({ key, start: `${key}-01`, end: `${key}-28`, due: `${key}-28` })
const coverage = {
  scan: done, outdated: false, today: '2026-12-27',
  periods: [period('2026-10'), period('2026-11')],
  rows: [{ index: 0, value: 5, label: 'Bank', undated: 0, cells: [
    { period: '2026-10', state: 'covered', count: 2, reason: null },
    { period: '2026-11', state: 'missing', count: 0, reason: null },
  ] }],
  totals: { covered: 1, missing: 1, upcoming: 0, excused: 0, undetermined: 0 },
  ungrouped: 0, undated: 0, out_of_range: 0,
  other_groups: [{ value: 6, label: 'Insurer', count: 3 }], page: 1, page_size: 25, page_count: 1,
}

afterEach(() => vi.unstubAllGlobals())

describe('expected documents', () => {
  it('creates an expectation from named groups', async () => {
    let list: Expectation[] = []
    const calls = mockApi({
      'GET /expectations': () => list,
      'POST /expectations': (call: { body: unknown }) => {
        list = [{ ...(call.body as Expectation), id: 3 }]
        return list[0]
      },
      'GET /scans/latest': null,
    })
    renderPage(<ExpectationsPage />)
    await screen.findByRole('option', { name: 'Correspondent' })
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Statements' } })
    fireEvent.change(screen.getByLabelText('First expected period (any day in it)'),
      { target: { value: '2026-10-01' } })
    fireEvent.change(screen.getByLabelText('One document per'), { target: { value: 'core:correspondent' } })
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    fireEvent.click(await screen.findByLabelText('Bank'))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByRole('button', { name: 'Check all documents' })).toBeInTheDocument()
    expect(calls.find(call => call.method === 'POST')?.body).toMatchObject({
      name: 'Statements', definition: { expected_groups: [5], frequency: 'monthly', end: null },
    })
  })

  it('names every cell, records an exception and adds a found group', async () => {
    const calls = mockApi({
      'GET /expectations': [saved],
      'GET /scans/latest': done,
      'GET /expectations/3/coverage': coverage,
      'GET /expectations/3/documents': { total: 1, items: [
        { document_id: 7, available: true, title: 'October', period_value: '2026-10-31' }] },
      'PUT /expectations/3/exceptions': undefined,
    })
    renderPage(<ExpectationsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Statements' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Bank, Oct 2026: Present, 2 documents' }))
    expect(await screen.findByText('October (#7)')).toHaveAttribute('href', '/documents/7')
    fireEvent.click(screen.getByRole('button', { name: 'Bank, Nov 2026: Missing' }))
    fireEvent.change(await screen.findByLabelText('Reason (optional)'), { target: { value: 'Closed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Mark as an exception' }))
    await waitFor(() => expect(calls.find(call => call.method === 'PUT')?.body)
      .toEqual({ group: 5, period: '2026-11', reason: 'Closed' }))

    fireEvent.click(screen.getByRole('button', { name: 'Add Insurer' }))
    expect(screen.getByText('Save the changes before checking.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Check again' })).toBeDisabled()
  })

  it('labels months, quarters and years', () => {
    expect(['2026-09', '2026-Q3', '2026'].map(periodLabel)).toEqual(['Sept 2026', 'Q3 2026', '2026'])
  })
})
