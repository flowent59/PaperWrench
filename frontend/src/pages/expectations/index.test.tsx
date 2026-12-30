import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Expectation } from '@/api/types'
import { mockApi, renderPage, scan } from '@/components/scans/test-utils'

import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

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

const m = messages.expectations

describe('missing documents', () => {
  it('needs only documents and how often they come', async () => {
    let list: Expectation[] = []
    const calls = mockApi({
      'GET /expectations': () => list,
      'POST /expectations': (call: { body: unknown }) => { list = [{ ...(call.body as Expectation), id: 3 }]; return list[0] },
      'GET /scans/latest': null, 'POST /expectations/3/scans': done,
      'GET /expectations/3/coverage': { ...coverage, other_groups: [], rows: [{ ...coverage.rows[0], value: null, label: null }] },
    })
    renderPage(<ExpectationsPage />)
    fireEvent.click(await screen.findByRole('button', { name: m.newFirst }))
    fireEvent.click(screen.getByRole('button', { name: m.frequencies.quarterly }))
    fireEvent.change(screen.getByLabelText(m.start), { target: { value: '2026-10-01' } })
    const save = screen.getByRole('button', { name: m.save })
    await waitFor(() => expect(save).toBeEnabled())
    fireEvent.click(save)
    // The first check starts by itself: its result is what the person wants to see.
    expect(await screen.findByText(m.verdict(1, '1'))).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Nov 2026/ })).toHaveTextContent(m.states.missing)
    expect(calls.find(call => call.path === '/expectations' && call.method === 'POST')?.body).toMatchObject({
      name: 'All documents, one a quarter', definition: { frequency: 'quarterly', start: '2026-10-01', end: null,
        group_by: null, expected_groups: [], period_field: { source: 'core', name: 'created' } } })
  })

  it('expects one document for each chosen value', async () => {
    const calls = mockApi({ 'GET /expectations': [], 'POST /expectations': saved, 'GET /scans/latest': null })
    renderPage(<ExpectationsPage />)
    fireEvent.click(await screen.findByRole('button', { name: m.newFirst }))
    // The document picker has its own advanced settings, above.
    fireEvent.click(screen.getAllByText(m.advanced, { selector: 'summary' }).at(-1)!)
    await screen.findAllByRole('option', { name: 'Correspondent' })
    fireEvent.change(screen.getByLabelText(m.groupBy), { target: { value: 'core:correspondent' } })
    expect(screen.getByText(m.chooseGroups)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: m.save })).toBeDisabled()
    fireEvent.click(await screen.findByLabelText('Bank'))
    fireEvent.change(screen.getByLabelText(m.name), { target: { value: 'Statements' } })
    fireEvent.click(screen.getByRole('button', { name: m.save }))
    await waitFor(() => expect(calls.find(call => call.method === 'POST' && call.path === '/expectations')?.body).toMatchObject({
      name: 'Statements', definition: { expected_groups: [5], frequency: 'monthly', end: null } }))
  })

  it('names every cell, records an exception and adds a found value', async () => {
    const calls = mockApi({
      'GET /expectations': [saved],
      'GET /scans/latest': done,
      'GET /expectations/3/coverage': coverage,
      'GET /expectations/3/documents': { total: 1, items: [
        { document_id: 7, available: true, title: 'October', period_value: '2026-10-31' }] },
      'PUT /expectations/3/exceptions': undefined, 'PUT /expectations/3': saved, 'POST /expectations/3/scans': done,
    })
    renderPage(<ExpectationsPage />)
    fireEvent.click(await screen.findByRole('button', { name: `Bank, Oct 2026: ${m.states.covered}, 2 documents` }))
    expect(await screen.findByRole('link', { name: 'October' })).toHaveAttribute('href', '/documents/7')
    fireEvent.click(screen.getByRole('button', { name: fillIn(m.cell, { group: 'Bank', period: 'Nov 2026', state: m.states.missing }) }))
    fireEvent.change(await screen.findByLabelText(m.reason), { target: { value: 'Closed' } })
    fireEvent.click(screen.getByRole('button', { name: m.excuse }))
    await waitFor(() => expect(calls.find(call => call.path.endsWith('/exceptions'))?.body)
      .toEqual({ group: 5, period: '2026-11', reason: 'Closed' }))

    fireEvent.click(screen.getByRole('button', { name: /Insurer$/ }))
    await waitFor(() => expect(calls.find(call => call.method === 'PUT' && call.path === '/expectations/3')?.body)
      .toMatchObject({ definition: { expected_groups: [5, 6] } }))
  })

  it('labels months, quarters and years', () => {
    expect(['2026-09', '2026-Q3', '2026'].map(periodLabel)).toEqual(['Sept 2026', 'Q3 2026', '2026'])
  })
})
