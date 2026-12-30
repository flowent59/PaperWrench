import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { DocumentSchema } from '@/api/types'
import { capabilities, CUSTOM_FIELDS, listed, listItem, mockApi, PICKER_FIELDS, renderPage } from '@/components/scans/test-utils'
import { messages } from '@/i18n/messages'

import { SchemasPage } from './index'

const m = messages.schemas
const number = (raw: string) => ({ custom_fields: [{ field_id: 1, kind: 'present' as const, raw, monetary: null,
  select_option_id: null, select_label: null }] })
const saved: DocumentSchema = {
  id: 8, name: 'Invoices', description: 'Kept as is', applies_when: {}, created_at: '', updated_at: '',
  rules: [{ kind: 'required', field: { source: 'custom_field', field_id: 1 }, field_type: 'text' },
    { kind: 'range', field: { source: 'custom_field', field_id: 2 }, field_type: 'monetary', minimum: '1', maximum: null }],
}
const routes = {
  'GET /filters/capabilities': capabilities(PICKER_FIELDS), 'GET /metadata/custom-fields': CUSTOM_FIELDS, 'GET /schemas': [saved],
  'POST /documents/query': listed([listItem(1, 'Right', number('FA-0001')), listItem(2, 'Odd', number('1 / 2')), listItem(3, 'None')]),
}

function Saved() {
  return <output>{JSON.stringify(useLocation().state)}</output>
}
const pages = <Routes><Route path="/schemas" element={<SchemasPage />} /><Route path="/quality" element={<Saved />} /></Routes>

afterEach(() => vi.unstubAllGlobals())

describe('what to watch', () => {
  it('ticks a field, shows an example, and sees the documents to complete at once', async () => {
    const calls = mockApi({ ...routes, 'POST /schemas': saved })
    renderPage(pages, '/schemas')
    const result = await screen.findByRole('region', { name: m.result })
    expect(await within(result).findByText(m.start)).toBeInTheDocument()
    const save = screen.getByRole('button', { name: m.save })
    expect(save).toBeDisabled()

    fireEvent.click(await screen.findByRole('checkbox', { name: /^Invoice number/ }))
    expect(await within(result).findByText(m.verdict(1, '1'))).toBeInTheDocument()
    expect(within(result).getByText('Invoice number is missing')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: m.precise }))
    fireEvent.click(screen.getByRole('button', { name: m.details.like }))
    expect(screen.getByText(m.needsExample)).toBeInTheDocument()
    expect(save).toBeDisabled()
    fireEvent.change(screen.getByLabelText(new RegExp(m.exampleLabel)), { target: { value: 'FA-2026' } })
    expect(within(result).getByText(m.verdict(2, '2'))).toBeInTheDocument()
    expect(within(result).getByText('Invoice number looks unusual: 1 / 2')).toBeInTheDocument()

    fireEvent.click(save)
    expect(JSON.parse((await screen.findByRole('status')).textContent ?? '')).toEqual({ check: 8 })
    expect(calls.find(call => call.method === 'POST' && call.path === '/schemas')?.body).toMatchObject({
      name: 'All documents: Invoice number', rules: [{ kind: 'required' },
        { kind: 'pattern', pattern: '[A-Za-zÀ-ÿ]{2}-[0-9]{4}', ignore_case: false }] })
  })

  it('keeps the advanced conditions of a saved check', async () => {
    const calls = mockApi({ ...routes, 'PUT /schemas/8': saved })
    renderPage(pages, '/schemas?id=8')
    expect(await screen.findByRole('checkbox', { name: /^Invoice number/ })).toBeChecked()
    expect(screen.getByLabelText('Field of condition 2')).toHaveValue('custom_field:2')
    fireEvent.click(screen.getByRole('button', { name: m.save }))
    await waitFor(() => expect(calls.find(call => call.method === 'PUT')?.body).toEqual({
      name: 'Invoices', description: 'Kept as is', applies_when: {}, rules: saved.rules }))
  })

  it('refuses a selection the server cannot run', async () => {
    mockApi({ ...routes, 'POST /filters/validate': { valid: true, compilable: false, issues: [], compiled: null },
      'GET /schemas': [{ ...saved, applies_when: { filters: { root: { kind: 'group', operator: 'and', children: [
        { kind: 'condition', field: { source: 'custom_field', field_id: 1 }, operator: 'equals', value: 'x' }] } } } }] })
    renderPage(pages, '/schemas?id=8')
    expect(await screen.findByText(messages.picker.cannotRun)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: m.save })).toBeDisabled()
  })
})
