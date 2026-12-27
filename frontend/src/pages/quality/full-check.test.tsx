import { fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { mockApi, renderPage, scan } from '@/components/scans/test-utils'

import { FullCheck } from './full-check'

const ref = { source: 'custom_field', field_id: 1, display_name: 'Invoice number' }
const rules = [
  { kind: 'required', field: ref, field_type: 'text' },
  { kind: 'unique', field: ref, field_type: 'text', with_fields: [] },
]
const findings = { rules, outdated: false, page: 1, page_size: 25, total: 2, page_count: 1, items: [
  { document_id: 7, title: 'Invoice A', available: true, related_document_ids: [8], related_count: 1,
    rule: { rule_index: 1, field: ref, kind: 'unique', status: 'fail', value_kind: 'present',
      actual: ['F-1'], expected: null, code: 'NOT_UNIQUE' } },
  { document_id: 8, title: null, available: false, related_document_ids: [7], related_count: 1,
    rule: { rule_index: 1, field: ref, kind: 'unique', status: 'fail', value_kind: 'present',
      actual: null, expected: null, code: 'NOT_UNIQUE' } },
] }

afterEach(() => vi.unstubAllGlobals())

describe('whole-scope quality check', () => {
  it('drives the scan to its end, then shows the first violated rule', async () => {
    const calls = mockApi({
      'GET /scans/latest': null,
      'POST /quality/schemas/4/scans': scan({ status: 'running', matched: null, evaluated: 0 }),
      'POST /scans/scan-1/advance': () => calls.filter(call => call.path.endsWith('/advance')).length < 2
        ? scan({ status: 'running', evaluated: 100 })
        : scan({ summary: { violations: [0, 2], documents: 2 } }),
      'GET /quality/scans/scan-1/findings': findings,
      'GET /quality/scans/scan-1/corrections': { violations: 2, proposals: [] },
    })
    renderPage(<FullCheck schemaId={4} />)
    const start = await screen.findByRole('button', { name: 'Check all documents' })
    await vi.waitFor(() => expect(start).toBeEnabled())
    fireEvent.click(start)
    expect(await screen.findByText('2 documents with at least one violation.')).toBeInTheDocument()
    expect(screen.getByText('Invoice A (#7)')).toHaveAttribute('href', '/documents/7')
    expect(screen.getByText('Document unavailable (#8)')).toBeInTheDocument()
    expect(screen.getAllByText('Open them together')[0]).toHaveAttribute('href', '/documents?quality_ids=7,8')
    expect(await screen.findByText('No correction can be deduced safely for this rule.')).toBeInTheDocument()
    expect(calls.some(call => call.path.includes('rule_index=1'))).toBe(true)
  })

  it('keeps an interrupted scan resumable', async () => {
    mockApi({ 'GET /scans/latest': scan({ status: 'running', evaluated: 100 }) })
    renderPage(<FullCheck schemaId={4} />)
    expect(await screen.findByRole('button', { name: 'Resume' })).toBeInTheDocument()
    expect(screen.getByText('100 of 200 documents read')).toBeInTheDocument()
  })

  it('says why a scan stopped', async () => {
    mockApi({ 'GET /scans/latest': scan({ status: 'failed', error_code: 'SCAN_CHANGED' }) })
    renderPage(<FullCheck schemaId={4} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('changed during the check')
  })
})
