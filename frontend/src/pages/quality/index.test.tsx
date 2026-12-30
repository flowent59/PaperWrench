import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { DocumentSchema, ScanFinding } from '@/api/types'
import { capabilities, mockApi, PICKER_FIELDS, renderPage, scan } from '@/components/scans/test-utils'
import { messages } from '@/i18n/messages'

import { QualityPageView } from './index'
import { exactIdsHref, exactQueryHref, qualityLocation } from './navigation'

const m = messages.quality
const total = { source: 'custom_field' as const, field_id: 2 }
const category = { source: 'custom_field' as const, field_id: 4 }
const schema: DocumentSchema = {
  id: 4, name: 'Invoices', description: null, applies_when: {}, created_at: '', updated_at: '',
  rules: [{ kind: 'required', field: total, field_type: 'monetary' },
    { kind: 'equals', field: category, field_type: 'select', value: 'opt-1' }],
}
const finding = (document_id: number, rule: Partial<ScanFinding['rule']>, change: Partial<ScanFinding> = {}): ScanFinding => ({
  document_id, title: `Invoice ${document_id}`, available: true, related_document_ids: [], related_count: 0,
  rule: { rule_index: 0, field: total, kind: 'required', status: 'fail', value_kind: 'absent', actual: null,
    expected: null, code: 'REQUIRED', ...rule } as ScanFinding['rule'], ...change })
const findings = (items: ScanFinding[]) => ({ items, rules: schema.rules, page: 1, page_size: 25, total: items.length,
  page_count: 1, outdated: false })
const done = scan({ summary: { documents: 7, violations: [7, 1] } })
const routes = {
  'GET /filters/capabilities': capabilities(PICKER_FIELDS), 'GET /schemas': [schema], 'GET /scans/latest': done,
  'GET /quality/scans/scan-1/findings?rule_index=0&page=1': findings([1, 2, 3, 4, 5, 6, 7].map(id => finding(id, {}))),
  'GET /quality/scans/scan-1/findings?rule_index=1&page=1': findings([
    finding(9, { rule_index: 1, field: category, kind: 'equals', value_kind: 'null' })]),
  'GET /quality/scans/scan-1/corrections': { proposals: [{ total: 1, document_ids: [9],
    operation: { operation: 'set', field: category, value: 'opt-1' } }] },
}

/** What the page that changes documents receives. */
function Received() {
  return <output>{JSON.stringify(useLocation().state)}</output>
}
const pages = <Routes><Route path="/quality" element={<QualityPageView />} />
  <Route path="/modify" element={<Received />} /></Routes>

afterEach(() => vi.unstubAllGlobals())

describe('missing information', () => {
  it('lists what to complete, a few documents at a time', async () => {
    const calls = mockApi(routes)
    renderPage(pages, '/quality')
    expect(await screen.findByText(m.withViolations(7, '7'))).toBeInTheDocument()
    const missing = await screen.findByRole('region', { name: 'Total is missing' })
    expect(within(missing).getAllByRole('listitem')).toHaveLength(5)
    expect(within(missing).getByRole('link', { name: 'Complete Invoice 1' })).toHaveAttribute('href', '/documents/1')
    fireEvent.click(within(missing).getByRole('button', { name: m.showAll(2, '2') }))
    expect(within(missing).getAllByRole('listitem')).toHaveLength(7)
    expect(within(missing).getByRole('link', { name: m.openIds })).toHaveAttribute('href', exactIdsHref([1, 2, 3, 4, 5, 6, 7]))
    // Looking never starts a check again.
    expect(calls.some(call => call.method === 'POST')).toBe(false)
  })

  it('fills the same field for all of them at once', async () => {
    mockApi(routes)
    renderPage(pages, '/quality')
    const missing = await screen.findByRole('region', { name: 'Total is missing' })
    fireEvent.click(within(missing).getByRole('link', { name: m.completeAll }))
    expect(JSON.parse((await screen.findByRole('status')).textContent ?? '')).toMatchObject({
      action: 'fill', fieldKey: 'custom_field:2', targets: { source: 'dataset', query: { filters: { root: { children: [
        { field: total, operator: 'is_missing' }] } } } } })
  })

  it('proposes the correction the check itself implies', async () => {
    mockApi(routes)
    renderPage(pages, '/quality')
    const wrong = await screen.findByRole('region', { name: 'Expected: Category equal to Approved' })
    expect(within(wrong).getByText('Currently: empty')).toBeInTheDocument()
    expect(await within(wrong).findByText('Set “Category” to Approved')).toBeInTheDocument()
    fireEvent.click(within(wrong).getByRole('link', { name: m.prepare }))
    expect(JSON.parse((await screen.findByRole('status')).textContent ?? '')).toEqual({
      targets: { source: 'ids', document_ids: [9] }, operations: [{ operation: 'set', field: category, value: 'opt-1' }] })
  })

  it('starts the first check by itself, and says when all is well', async () => {
    const calls = mockApi({ ...routes, 'GET /scans/latest': null,
      'POST /quality/schemas/4/scans': scan({ summary: { documents: 0, violations: [0, 0] } }) })
    renderPage(pages, '/quality')
    expect(await screen.findByText(`✓ ${m.conforming}`)).toBeInTheDocument()
    await waitFor(() => expect(calls.filter(call => call.method === 'POST')).toHaveLength(1))
  })

  it('explains what to do when nothing is watched', async () => {
    mockApi({ ...routes, 'GET /schemas': [] })
    renderPage(pages, '/quality')
    expect(await screen.findByRole('link', { name: m.addFirst })).toHaveAttribute('href', '/schemas')
  })

  it('round-trips exact query and IDs without treating invalid IDs as a selection', () => {
    const query = { search: { mode: 'title' as const, text: 'vacation' }, filters: {
      root: { kind: 'group' as const, operator: 'and' as const, children: [
        { kind: 'condition' as const, field: { source: 'custom_field' as const, field_id: 2 },
          operator: 'is_missing' as const },
      ] },
    } }
    expect(qualityLocation(exactQueryHref(query).split('?')[1] ?? '').query?.search?.text).toBe('vacation')
    expect(qualityLocation('?quality_ids=7,3,7').ids).toEqual([7, 3])
    expect(qualityLocation('?quality_ids=7,nope').ids).toBeNull()
    expect(qualityLocation('?quality_ids=7,nope').invalid).toBe(true)
    expect(qualityLocation('?quality_query=%7B%7D').invalid).toBe(true)
  })
})
