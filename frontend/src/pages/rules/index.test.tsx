import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { RuleSchedule, SavedRule, TransformationOperation } from '@/api/types'
import {
  capabilities, CUSTOM_FIELDS, job, mockApi, PICKER_FIELDS, preview, renderPage, retitled, rowsPage,
} from '@/components/scans/test-utils'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { RulesPage } from './index'

const m = messages.automate
const operation: TransformationOperation = { operation: 'set', field: { source: 'core', name: 'correspondent' }, value: 5 }
const query = { filters: { root: { kind: 'group' as const, operator: 'and' as const, children: [{ kind: 'condition' as const,
  field: { source: 'core' as const, name: 'title' }, operator: 'contains' as const, value: 'bank' }] } } }
const rule: SavedRule = { id: 7, name: 'Bank papers', description: null, revision: 3, created_at: '', updated_at: '',
  definition: { target: { kind: 'filter', query }, operations: [operation] } }
const schedule: RuleSchedule = { id: 4, rule_id: 7, rule_revision: 3, approved_at: '', autonomous: true, enabled: true,
  next_run_at: '2026-12-31T06:00:00Z', trigger_created_at: null, status: 'enabled', notification: null,
  recurrence: { timezone: 'Europe/Paris', frequency: 'daily', hour: 7, minute: 0, weekday: 0, monthday: 1 } }
const transformation = { targets: { source: 'dataset' as const, query }, operations: [operation] }
const base = {
  'GET /filters/capabilities': capabilities(PICKER_FIELDS), 'GET /metadata/custom-fields': CUSTOM_FIELDS,
  'GET /rules': [], 'GET /schedules': [], 'GET /schedules/options': { autonomous_available: true, triggers_available: true },
  'POST /rules/7/preview': { ...preview(), transformation },
  'GET /previews/p1/documents': rowsPage([retitled(1, 'Scan', 'Bank')]), 'DELETE /previews/p1': undefined,
}
const sent = (calls: ReturnType<typeof mockApi>, method: string, path: string) =>
  calls.find(call => call.method === method && call.path === path)?.body

beforeEach(() => vi.stubGlobal('confirm', () => true))
afterEach(() => vi.unstubAllGlobals())

describe('automations', () => {
  it('answers three questions, sees a trial on real documents, then turns it on', async () => {
    const calls = mockApi({ ...base, 'POST /rules': rule, 'POST /schedules': schedule })
    renderPage(<RulesPage />, '/rules')
    expect(await screen.findByText(m.empty)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: m.new }))
    const tryIt = screen.getByRole('button', { name: m.try })
    expect(tryIt).toBeDisabled()

    fireEvent.click(await screen.findByRole('button', { name: messages.modify.actions.correspondent }))
    fireEvent.click(await screen.findByRole('button', { name: /^Bank/ }))
    // Without a criterion it would cover every document, now and later.
    expect(await screen.findByText(m.needsCriterion)).toBeInTheDocument()
    expect(tryIt).toBeDisabled()
    const search = screen.getByRole('combobox', { name: messages.picker.searchLabel })
    fireEvent.change(search, { target: { value: 'invoice' } })
    fireEvent.click(await screen.findByRole('option', { name: 'Title containing “invoice”' }))
    expect(await screen.findByText(/^Every day at .*, for “Title containing “invoice””: set Correspondent to “Bank”\.$/)).toBeInTheDocument()
    await waitFor(() => expect(tryIt).toBeEnabled())
    fireEvent.click(tryIt)

    const trial = await screen.findByRole('group', { name: m.trialTitle })
    expect(trial).toHaveTextContent(m.trial(1, '1'))
    expect(trial).toHaveTextContent(m.consent)
    expect(within(trial).getByRole('checkbox', { name: m.autonomous })).toBeChecked()
    expect(sent(calls, 'POST', '/rules')).toMatchObject({ name: expect.stringContaining('Set Correspondent to “Bank”'),
      definition: { operations: [operation], target: { kind: 'filter' } } })
    expect(calls.some(call => call.path === '/schedules' && call.method === 'POST')).toBe(false)
    fireEvent.click(within(trial).getByRole('button', { name: new RegExp(`^${m.activate}`) }))
    await waitFor(() => expect(sent(calls, 'POST', '/schedules')).toMatchObject({ rule_id: 7, preview: { preview_id: 'p1' },
      recurrence: { frequency: 'daily' }, autonomous: true }))
    expect(await screen.findByRole('region', { name: m.list })).toBeInTheDocument()
  })

  it('cannot be turned on while a document would be left in error', async () => {
    mockApi({ ...base, 'GET /rules': [rule], 'PUT /rules/7': rule,
      'POST /rules/7/preview': { ...preview({ errors: 2 }), transformation } })
    renderPage(<RulesPage />, '/rules')
    fireEvent.click(await screen.findByRole('switch', { name: fillIn(m.toggle, { name: rule.name }) }))
    const trial = await screen.findByRole('group', { name: m.trialTitle })
    expect(trial).toHaveTextContent(m.blocked(2, '2'))
    expect(within(trial).queryByRole('button', { name: new RegExp(`^${m.activate}`) })).not.toBeInTheDocument()
  })

  it('says so when it stops with the session', async () => {
    mockApi({ ...base, 'GET /rules': [rule], 'PUT /rules/7': rule,
      'GET /schedules/options': { autonomous_available: false, triggers_available: false } })
    renderPage(<RulesPage />, '/rules')
    fireEvent.click(await screen.findByRole('switch', { name: fillIn(m.toggle, { name: rule.name }) }))
    const trial = await screen.findByRole('group', { name: m.trialTitle })
    expect(within(trial).getByText(m.session)).toBeInTheDocument()
    expect(within(trial).queryByRole('checkbox')).not.toBeInTheDocument()
  })

  it('keeps an automation too precise for the simple form, at the revision it was read', async () => {
    const precise: TransformationOperation = { operation: 'normalize', field: { source: 'core', name: 'title' }, mode: 'trim' }
    const calls = mockApi({ ...base, 'GET /rules': [{ ...rule, definition: { ...rule.definition, operations: [precise] } }],
      'PUT /rules/7': { ...rule, revision: 4 } })
    renderPage(<RulesPage />, '/rules')
    fireEvent.click(await screen.findByRole('button', { name: `${m.change} : ${rule.name}` }))
    expect(await screen.findByText(m.preset)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: m.changeDetails })).toHaveAttribute('href', '/transformations')
    fireEvent.change(screen.getByLabelText(m.name), { target: { value: 'Tidy titles' } })
    const tryIt = screen.getByRole('button', { name: m.try })
    await waitFor(() => expect(tryIt).toBeEnabled())
    fireEvent.click(tryIt)
    await waitFor(() => expect(sent(calls, 'PUT', '/rules/7')).toMatchObject({ name: 'Tidy titles', expected_revision: 3,
      definition: { operations: [precise] } }))
  })

  it('stops at once with the switch, runs on demand and acknowledges a problem', async () => {
    const calls = mockApi({ ...base, 'GET /rules': [rule], 'GET /schedules': [{ ...schedule, notification: 'AUTH_REQUIRED' }],
      'POST /schedules/4/disable': schedule, 'POST /schedules/4/acknowledge': schedule,
      'POST /rules/7/apply': job(), 'GET /jobs/31': job() })
    renderPage(<RulesPage />, '/rules')
    expect(await screen.findByText(new RegExp(m.reasons.AUTH_REQUIRED))).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: m.seen }))
    await waitFor(() => expect(calls.some(call => call.path === '/schedules/4/acknowledge')).toBe(true))
    const toggle = screen.getByRole('switch', { name: fillIn(m.toggle, { name: rule.name }) })
    expect(toggle).toBeChecked()
    await waitFor(() => expect(toggle).toBeEnabled())
    fireEvent.click(toggle)
    await waitFor(() => expect(calls.some(call => call.path === '/schedules/4/disable')).toBe(true))

    fireEvent.click(screen.getByRole('button', { name: `${m.runNow} : ${rule.name}` }))
    fireEvent.click(screen.getByRole('button', { name: messages.modify.check }))
    const yes = await screen.findByRole('button', { name: messages.modify.yes })
    expect(calls.some(call => call.path === '/rules/7/apply')).toBe(false)
    await waitFor(() => expect(yes).toBeEnabled())
    fireEvent.click(yes)
    expect(await screen.findByText(messages.change.done(1, '1'))).toBeInTheDocument()
  })

  it('opens ready to repeat a change made on another page', async () => {
    mockApi(base)
    renderPage(<RulesPage />, { pathname: '/rules', state: { operations: [operation], query } })
    expect(await screen.findByText(/for “Title containing “bank””: set Correspondent to “Bank”/)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: m.try })).toBeEnabled())
  })
})
