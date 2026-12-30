import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import * as React from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { DatasetQuery } from '@/api/types'
import { capabilities, listed, listItem, mockApi, PICKER_FIELDS, renderPage } from '@/components/scans/test-utils'
import { messages } from '@/i18n/messages'

import { DocumentPicker } from './index'

const m = messages.picker
const base = { 'GET /filters/capabilities': capabilities(PICKER_FIELDS),
  'GET /metadata/document-types': [{ id: 1, name: 'Invoice', document_count: 12 }, { id: 2, name: 'Payslip', document_count: 3 }],
  'POST /documents/query': listed([listItem(7, 'Bill 7')], 9) }

function Host({ start = {} }: { start?: DatasetQuery }) {
  const [query, setQuery] = React.useState(start)
  return <><DocumentPicker query={query} onChange={setQuery} /><output data-testid="query">{JSON.stringify(query)}</output></>
}
const current = () => JSON.parse(screen.getByTestId('query').textContent ?? '') as DatasetQuery

afterEach(() => vi.unstubAllGlobals())

describe('which documents?', () => {
  it('ticks values and shows the documents at once', async () => {
    const calls = mockApi(base)
    renderPage(<Host />)
    expect(await screen.findByText('9 documents')).toBeInTheDocument()
    expect(screen.getByText('Bill 7')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Type' }))
    const panel = screen.getByRole('region', { name: 'Type' })
    fireEvent.click(await within(panel).findByRole('checkbox', { name: 'Invoice' }))
    fireEvent.click(within(panel).getByRole('checkbox', { name: 'Payslip' }))
    expect(screen.getByRole('button', { name: 'Type: Invoice or Payslip' })).toHaveAttribute('aria-expanded', 'true')
    expect(current().filters?.root.children).toMatchObject([{ operator: 'in', value: [1, 2] }])
    await waitFor(() => expect(calls.at(-1)?.body).toMatchObject({ filters: { root: { children: [{ value: [1, 2] }] } } }))
    fireEvent.keyDown(panel, { key: 'Escape' })
    expect(screen.queryByRole('region', { name: 'Type' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Remove Type' }))
    expect(current().filters?.root.children).toEqual([])
  })

  it('takes the first suggestion with the Enter key', async () => {
    mockApi(base)
    renderPage(<Host />)
    await screen.findByRole('button', { name: 'Type' })
    const search = screen.getByRole('combobox', { name: m.searchLabel })
    fireEvent.change(search, { target: { value: 'invo' } })
    expect(await screen.findByRole('option', { name: /^Type: Invoice ?12 documents$/ })).toHaveAttribute('aria-selected', 'true')
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(search).toHaveValue('')
    expect(current().filters?.root.children).toMatchObject([{ operator: 'equals', value: 1 }])
  })

  it('refuses reversed amounts in plain words', async () => {
    mockApi(base)
    renderPage(<Host />)
    fireEvent.click(await screen.findByRole('button', { name: 'Total' }))
    fireEvent.change(screen.getByLabelText(m.min), { target: { value: '1 200,50' } })
    expect(current().filters?.root.children).toMatchObject([{ operator: 'greater_or_equal', value: '1200.50' }])
    fireEvent.change(screen.getByLabelText(m.max), { target: { value: '10' } })
    expect(screen.getByRole('alert')).toHaveTextContent(m.badRange)
  })

  it('starts from a collection that fills itself', async () => {
    const filters = { root: { kind: 'group', operator: 'and', children: [
      { kind: 'condition', field: { source: 'core', name: 'document_type' }, operator: 'equals', value: 2 }] } }
    mockApi({ ...base, 'GET /collections': [{ id: 1, name: 'Pay', kind: 'dynamic', filters }, { id: 2, name: 'By hand', kind: 'static', filters: null }] })
    renderPage(<Host />)
    fireEvent.click(await screen.findByRole('button', { name: m.fromCollection }))
    fireEvent.click(await screen.findByRole('button', { name: 'Pay' }))
    expect(screen.queryByRole('button', { name: 'By hand' })).not.toBeInTheDocument()
    expect(current().filters).toEqual(filters)
  })

  it('opens the advanced settings by itself for a filter the buttons cannot show', async () => {
    mockApi(base)
    renderPage(<Host start={{ filters: { root: { kind: 'group', operator: 'and', children: [
      { kind: 'condition', field: { source: 'custom_field', field_id: 1 }, operator: 'starts_with', value: 'FA' }] } } }} />)
    expect(await screen.findByText(m.advancedOnly)).toBeInTheDocument()
    expect(screen.getByDisplayValue('FA')).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: m.reset }))
    expect(await screen.findByRole('button', { name: 'Type' })).toBeInTheDocument()
  })
})
