import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { schedulesApi } from '@/api/client'
import type { RuleSchedule, ScheduleRecurrence } from '@/api/types'
import { messages } from '@/i18n/messages'

import { ScheduleApproval } from './approval'
import { recurrenceText } from './recurrence'
import { TriggerAddress } from './trigger'

const m = messages.schedules
const RECURRENCE: ScheduleRecurrence = {
  timezone: 'Europe/Paris', frequency: 'trigger', hour: 9, minute: 5, weekday: 2, monthday: 31,
}
const SCHEDULE: RuleSchedule = {
  id: 4, rule_id: 7, rule_revision: 1, approved_at: '2026-12-29T08:00:00Z', autonomous: false, enabled: true,
  next_run_at: null, trigger_created_at: null, status: 'enabled', notification: null, recurrence: RECURRENCE,
}

function show(node: React.ReactNode) {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {node}</QueryClientProvider>)
}

afterEach(() => vi.restoreAllMocks())

it('shows a new address once, with what to do in Paperless', async () => {
  const create = vi.spyOn(schedulesApi, 'createTrigger').mockResolvedValue({ path: '/api/v1/hooks/secret' })
  show(<TriggerAddress schedule={SCHEDULE} />)
  const user = userEvent.setup()
  await user.click(screen.getByText(m.trigger.title))
  await user.click(screen.getByRole('button', { name: m.trigger.create }))
  expect(create).toHaveBeenCalledWith(4)
  expect(await screen.findByLabelText(m.trigger.address))
    .toHaveValue(`${window.location.origin}/api/v1/hooks/secret`)
  expect(screen.getByText(/\{\{ doc_id \}\}/u)).toBeInTheDocument()
  expect(screen.getByText(m.trigger.session)).toBeInTheDocument()
})

it('asks before breaking an address in use', async () => {
  const revoke = vi.spyOn(schedulesApi, 'revokeTrigger').mockResolvedValue({})
  show(<TriggerAddress schedule={{ ...SCHEDULE, trigger_created_at: '2026-12-29T08:00:00Z' }} />)
  const user = userEvent.setup()
  await user.click(screen.getByText(m.trigger.title))
  await user.click(screen.getByRole('button', { name: m.trigger.revoke }))
  expect(revoke).not.toHaveBeenCalled()
  expect(screen.getByText(m.trigger.confirmRevoke)).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: m.trigger.revoke }))
  expect(revoke).toHaveBeenCalledWith(4)
})

it.each([
  ['hourly', m.minute, '15', { minute: 15 }],
  ['monthly', m.monthday, '31', { monthday: 31 }],
  ['trigger', null, '', {}],
] as const)('approves a %s rule', async (frequency, label, value, expected) => {
  vi.spyOn(schedulesApi, 'options').mockResolvedValue({ autonomous_available: false, triggers_available: true })
  const approve = vi.fn().mockResolvedValue(undefined)
  show(<ScheduleApproval disabled={false} approve={approve} />)
  const user = userEvent.setup()
  await screen.findByRole('option', { name: m.onCall })
  await user.selectOptions(screen.getByLabelText(m.frequency), frequency)
  if (label) await user.selectOptions(screen.getByLabelText(label), value)
  expect(screen.queryByLabelText(m.time) !== null).toBe(frequency === 'monthly')
  await user.click(screen.getByLabelText(m.consent))
  await user.click(screen.getByRole('button', { name: m.enable }))
  expect(approve).toHaveBeenCalledWith(expect.objectContaining({ frequency, ...expected }), false)
})

it('says when a rule runs', () => {
  const text = (frequency: ScheduleRecurrence['frequency']) => recurrenceText({ ...RECURRENCE, frequency })
  expect(text('hourly')).toContain('05')
  expect(text('weekly')).toContain(m.days[2])
  expect(text('monthly')).toContain('31')
  expect(text('daily')).toContain('09:05')
  expect(text('trigger')).toBe(m.onCall)
})
