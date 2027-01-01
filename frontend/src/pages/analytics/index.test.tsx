import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type {
  ChartDefinition, ChartResult, CountedDocument, CustomFieldRef, SavedAnalysis, StatementResult, WatchResult,
} from '@/api/types'
import { capabilities, mockApi, PICKER_FIELDS, renderPage } from '@/components/scans/test-utils'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { BoardPage } from './board-page'
import { ChartPage } from './chart-page'
import { AnalyticsPage } from './index'
import { StatementsPage } from './statements'
import { WatchPage } from './watch'

const m = messages.analytics
const total: CustomFieldRef = { source: 'custom_field', field_id: 2, display_name: 'Total' }
const euro = { kind: 'money', currency: 'EUR' } as const
const definition: ChartDefinition = { version: 1, sources: [{ applies_when: {}, field: total, divided_by: null,
  period_field: { source: 'core', name: 'created' } }], calculation: 'sum', display: 'bars', group_by: 'yearly',
  range: { kind: 'all' }, split_by: null, compare_years: false, cumulative: false, target: null, day_first: null }
const none = { no_period: 0, out_of_range: 0, no_value: 0, invalid_value: 0, no_divisor: 0 }
const result: ChartResult = { start: '2024-01-01', end: '2026-12-31', previous_start: null, previous_end: null,
  slots: ['2024', '2025', '2026'].map(key => ({ key, start: `${key}-01-01`, end: `${key}-12-31`, current: false })),
  series: [{ key: '0:money:EUR', source: 0, label: 'Total', others: false, unit: euro, total: '900', count: 2, share: null,
    previous: null, change: null, points: [
      { period: '2024', value: '400', count: 1, change: null }, { period: '2025', value: null, count: 0, change: null },
      { period: '2026', value: '500', count: 1, change: null }] }],
  gaps: [], matched: 3, counted: 2, excluded: { ...none, no_value: 1 } }
const counted = (id: number, title: string, value: string | null): CountedDocument => ({ document_id: id, title,
  correspondent: 'Bank', dated: '2026-02-03', series: '0:money:EUR', period: '2026', value, unit: value === null ? null : euro })

let saved: SavedAnalysis[] = []

function server(routes: Record<string, unknown> = {}) {
  return mockApi({
    'GET /filters/capabilities': capabilities(PICKER_FIELDS),
    'GET /analytics/saved': () => saved,
    'POST /analytics/saved': (call: { body: unknown }) => {
      const item = { ...(call.body as SavedAnalysis), id: 40 + saved.length }
      saved = [...saved, item]
      return item
    },
    'POST /analytics/fields': { documents: 3, fields: [{ field: total, data_type: 'monetary', filled: 2 }] },
    'POST /expectations/period-fields': { sampled: 0, fields: [] },
    'POST /analytics/charts/compute': result,
    ...routes,
  })
}

const page = (at: string) => renderPage(<Routes>
  <Route path="/analytics" element={<AnalyticsPage />} />
  <Route path="/analytics/charts/new" element={<ChartPage />} />
  <Route path="/analytics/charts/:chartId" element={<ChartPage />} />
  <Route path="/analytics/boards/:boardId" element={<BoardPage />} />
  <Route path="/analytics/watch" element={<WatchPage />} />
  <Route path="/analytics/statements/:statementId" element={<StatementsPage />} />
</Routes>, at.includes('?') ? { pathname: at.split('?')[0] as string, search: `?${at.split('?')[1]}` } : at)

beforeEach(() => { saved = [] })
afterEach(() => vi.unstubAllGlobals())

describe('analyses', () => {
  it('starts from an example, draws the answer, and keeps only the question', async () => {
    const calls = server()
    page('/analytics')
    fireEvent.click(await screen.findByText(m.models.yearly_cost))
    // Nothing is calculated before something is asked.
    expect(await screen.findByText(m.startHere)).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: /Filled in on 2 of 3/u }))
    expect(await screen.findByRole('img', { name: /Total per year/u })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: m.keep }))
    expect(await screen.findByRole('heading', { level: 1, name: /Total per year/u })).toBeInTheDocument()
    expect(calls.filter(call => call.path === '/analytics/saved' && call.method === 'POST').map(call => call.body)).toEqual([
      { kind: 'chart', name: expect.stringMatching(/^Total per year/u) as string,
        definition: { ...definition, target: null } }])
  })

  it('opens the documents behind a figure, and those left aside', async () => {
    saved = [{ id: 3, kind: 'chart', name: 'Premium', definition }]
    const calls = server({ 'GET /system/paperless': { configured: true, public_url: 'https://example.org' },
      'POST /analytics/charts/documents': (call: { body: { excluded?: string } }) =>
      call.body.excluded ? [counted(9, 'Unreadable', null)] : [counted(8, 'Policy 2026', '500')] })
    page('/analytics/charts/3')
    fireEvent.click(await screen.findByText(m.table))
    const table = screen.getByRole('table')
    expect(within(table).getByText(m.noDocument)).toBeInTheDocument()
    fireEvent.click(within(table).getByRole('button', { name: /2026/u }))
    expect(await screen.findByRole('link', { name: 'Policy 2026' })).toHaveAttribute('href', '/documents/8')
    expect(await screen.findByRole('link', { name: fillIn(messages.documentPreview.paperlessLabel, { name: 'Policy 2026 (#8)' }) }))
      .toHaveAttribute('href', 'https://example.org/documents/8/details')
    expect(calls.filter(call => call.path === '/analytics/charts/documents').at(-1)?.body).toEqual({ definition, series: '0:money:EUR', period: '2026' })
    fireEvent.click(screen.getByRole('button', { name: `${m.excluded.no_value}: 1` }))
    expect(await screen.findByRole('link', { name: 'Unreadable' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 3 })).toHaveFocus()
  })

  it('arranges the charts of a board', async () => {
    saved = [{ id: 1, kind: 'chart', name: 'One', definition }, { id: 2, kind: 'chart', name: 'Two', definition },
      { id: 3, kind: 'board', name: 'Mine', definition: { version: 1, charts: [1] } }]
    const calls = server({ 'PUT /analytics/saved/3': (call: { body: unknown }) => {
      saved = [...saved.slice(0, 2), { ...(call.body as SavedAnalysis), id: 3 }]
      return saved[2]
    } })
    page('/analytics/boards/3')
    fireEvent.click(await screen.findByRole('button', { name: m.arrange }))
    fireEvent.click(screen.getByRole('button', { name: 'Two' }))
    fireEvent.click(screen.getByRole('button', { name: `${m.moveUp}: Two` }))
    fireEvent.click(screen.getByRole('button', { name: m.keep }))
    await waitFor(() => expect(screen.getAllByRole('heading', { level: 2 }).map(item => item.textContent)).toEqual(['Two', 'One']))
    expect(calls.find(call => call.method === 'PUT')?.body).toEqual({ kind: 'board', name: 'Mine', definition: { version: 1, charts: [2, 1] } })
  })

  it('sets a signal aside and puts it back', async () => {
    const w = messages.watch
    let dismissed = false
    const found = (): WatchResult => ({ today: '2026-12-20', coming: [], regular: [], amount_choices: [{ field_id: 2, name: 'Total' }], date_choices: [],
      settings: { amount_fields: [], date_fields: [] }, unusual: [{ id: 'abc', dismissed, field_name: 'Total', correspondent: 'Bank',
        document_type: null, document_id: 8, title: 'Power October', day: '2026-10-15', value: '182', unit: euro, usual: '62',
        compared: [{ document_id: 7, day: '2026-09-15', value: '61' }] }] })
    server({ 'GET /analytics/watch': found,
      'PUT /analytics/watch/dismissed/abc': () => { dismissed = true }, 'DELETE /analytics/watch/dismissed/abc': () => { dismissed = false } })
    page('/analytics/watch')
    expect(await screen.findByText('Higher than usual: about €62.00.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: `${w.dismiss}: Power October` }))
    expect(await screen.findByText(w.noUnusual)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: w.showDismissed(1, '1') }))
    fireEvent.click(screen.getByRole('button', { name: `${w.restore}: Power October` }))
    expect(await screen.findByRole('button', { name: `${w.dismiss}: Power October` })).toBeInTheDocument()
  })

  it('shows what may be missing from a yearly statement', async () => {
    const s = messages.statements
    saved = [{ id: 5, kind: 'statement', name: 'Taxes', definition: { version: 1, day_first: null, lines: [
      { name: 'Salaries', calculation: 'sum', source: definition.sources[0] as ChartDefinition['sources'][0] }] } }]
    const statement: StatementResult = { year: 2026, under_way: false, previous_start: '2025-01-01', previous_end: '2025-12-31',
      rows: [{ name: 'Salaries', totals: [{ ...(result.series[0] as ChartResult['series'][0]), change: { value: '-100', percent: -10 } }],
        documents: [counted(8, 'Payslip', '900')], to_check: { no_value: [counted(9, 'Blank', null)] },
        missing: [{ expectation: 'Payslips', group: null, periods: ['2026-08'] }], incomplete: true }] }
    server({ 'POST /analytics/statements/compute': statement })
    page('/analytics/statements/5')
    const line = await screen.findByRole('region', { name: 'Salaries' })
    expect(within(line).getByText('-€100.00 (-10%) compared with 2025')).toBeInTheDocument()
    expect(within(line).getByText(s.incomplete)).toBeInTheDocument()
    expect(within(line).getByText('Payslips: no document for Aug 2026')).toBeInTheDocument()
    expect(within(line).getByRole('link', { name: 'Blank' })).toBeInTheDocument()
    expect(screen.getByText(s.reminder)).toBeInTheDocument()
  })
})
