import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ExtractOperation, Transformation } from '@/api/types'
import {
  capabilities, CUSTOM_FIELDS, mockApi, PICKER_FIELDS, preview, renderPage, retitled, rowsPage,
} from '@/components/scans/test-utils'
import { messages } from '@/i18n/messages'

import { TransformationsRoute, type PreciseState } from './index'

const m = messages.transformations

function setup(state?: PreciseState, routes: Record<string, unknown> = {}) {
  const calls = mockApi({ 'GET /filters/capabilities': capabilities(PICKER_FIELDS), 'GET /metadata/custom-fields': CUSTOM_FIELDS,
    'POST /transformations/validate': { valid: true, issues: [] },
    'POST /transformations/documents/7/evaluate': retitled(7, 'Scan 1', 'FA-1'),
    'POST /transformations/documents/8/evaluate': { document_id: 8, changes: [] },
    'POST /previews': preview(), 'GET /previews/p1/documents': rowsPage([retitled(7, 'Scan 1', 'FA-1')]),
    'DELETE /previews/p1': undefined, ...routes })
  renderPage(<TransformationsRoute />, { pathname: '/transformations', state })
  return calls
}
const choose = (name: string, value: string) => fireEvent.change(screen.getByRole('combobox', { name }), { target: { value } })

afterEach(() => vi.unstubAllGlobals())

describe('precise changes', () => {
  it('shows real documents while the change is written, with stable field identities', async () => {
    const calls = setup()
    expect(await screen.findByText(m.waiting)).toBeInTheDocument()
    choose(`${m.operation} 1`, 'template')
    fireEvent.change(screen.getByLabelText(m.template), { target: { value: 'Bill – {number}' } })
    // A placeholder without its field is an unfinished answer.
    expect(screen.queryByRole('button', { name: messages.modify.check })).not.toBeInTheDocument()
    choose('{number}', 'custom_field:1')
    expect((await screen.findByText('FA-1')).tagName).toBe('INS')
    const evaluated = calls.find(call => call.path === '/transformations/documents/7/evaluate')?.body as Transformation
    expect(evaluated.operations).toMatchObject([{ operation: 'template', template: 'Bill – {number}',
      bindings: { number: { source: 'custom_field', field_id: 1 } } }])
    expect(calls.some(call => call.path === '/previews')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: messages.modify.check }))
    expect(await screen.findByRole('group', { name: messages.modify.confirmLabel })).toBeInTheDocument()
  })

  it('opens on the documents and the changes another page gives, in their order', async () => {
    const extract = { operation: 'extract', field: { source: 'custom_field', field_id: 1 }, source: 'content', overwrite: false,
      origin: null, pattern: { pattern: 'x', group: 1, ignore_case: true, accept_identical: false, conversion: { kind: 'text' } } } as ExtractOperation
    const targets = { source: 'dataset' as const, query: { search: { mode: 'content' as const, text: 'été' }, ordering: '-created' as const } }
    const calls = setup({ targets, operations: [extract,
      { operation: 'set', field: { source: 'core', name: 'title' }, value: 'New' }] })
    expect(await screen.findByLabelText(messages.modify.valueLabel)).toHaveValue('New')
    fireEvent.click(await screen.findByRole('button', { name: messages.modify.check }))
    await waitFor(() => expect(calls.find(call => call.path === '/previews')?.body).toMatchObject({ targets,
      operations: [{ operation: 'extract' }, { operation: 'set', value: 'New' }] }))
  })

  it('adds and removes changes, and sends an automation back where it came from', async () => {
    setup({ operations: [{ operation: 'set', field: { source: 'core', name: 'title' }, value: 'New' }], ruleId: 7 })
    expect(await screen.findByRole('link', { name: m.keepInRule })).toHaveAttribute('href', '/rules?rule=7')
    fireEvent.click(screen.getByRole('button', { name: m.add }))
    expect(screen.queryByRole('link', { name: m.keepInRule })).not.toBeInTheDocument()
    const second = screen.getByRole('combobox', { name: `${m.operation} 2` }).closest('li') as HTMLElement
    fireEvent.click(within(second).getByRole('button', { name: m.remove }))
    expect(screen.getByRole('link', { name: m.keepInRule })).toBeInTheDocument()
  })

  it('explains why the server refuses, before reading any document', async () => {
    const calls = setup({ operations: [{ operation: 'set', field: { source: 'custom_field', field_id: 1 }, value: 'x' }] },
      { 'POST /transformations/validate': { valid: false, issues: [{ code: 'UNKNOWN_FIELD', message: 'gone', field_key: 'custom_field:1' }] } })
    expect(await screen.findByText('This field is no longer available.')).toBeInTheDocument()
    expect(calls.some(call => call.path.includes('/evaluate'))).toBe(false)
  })
})
