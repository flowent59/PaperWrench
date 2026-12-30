import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { schedulesApi } from '@/api/client'
import type { RuleSchedule, ScheduleRecurrence } from '@/api/types'
import { messages } from '@/i18n/messages'
import { WhenChoice } from '@/pages/rules/when'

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

describe('when an automation runs', () => {
  const when = messages.automate
  function choose(value: ScheduleRecurrence, triggers = true) {
    const onChange = vi.fn()
    show(<WhenChoice value={value} onChange={onChange} triggers={triggers} />)
    return onChange
  }

  it('asks only what the chosen rhythm needs', () => {
    const onChange = choose({ ...RECURRENCE, frequency: 'monthly' })
    expect(screen.getByText(when.shortMonth)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(when.at), { target: { value: '07:30' } })
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ hour: 7, minute: 30, monthday: 31 }))
    fireEvent.change(screen.getByLabelText(when.day), { target: { value: '5' } })
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ monthday: 5 }))
    fireEvent.click(screen.getByRole('button', { name: when.frequencies.hourly }))
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ frequency: 'hourly' }))
  })

  it('offers the arrival of a document only where Paperless may call', () => {
    choose({ ...RECURRENCE, frequency: 'daily' }, false)
    expect(screen.queryByRole('button', { name: when.frequencies.trigger })).not.toBeInTheDocument()
  })
})

it('says when a rule runs', () => {
  const text = (frequency: ScheduleRecurrence['frequency']) => recurrenceText({ ...RECURRENCE, frequency })
  expect(text('hourly')).toContain('05')
  expect(text('weekly')).toContain(m.days[2])
  expect(text('monthly')).toContain('31')
  expect(text('daily')).toContain('09:05')
  expect(text('trigger')).toBe(m.onCall)
})
