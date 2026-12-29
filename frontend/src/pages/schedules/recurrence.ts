import type { ScheduleRecurrence } from '@/api/types'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

/** When a rule runs, in words. */
export function recurrenceText(value: ScheduleRecurrence): string {
  const m = messages.schedules
  const minute = String(value.minute).padStart(2, '0')
  const time = `${String(value.hour).padStart(2, '0')}:${minute}`
  if (value.frequency === 'trigger') return m.onCall
  const text = value.frequency === 'hourly' ? fillIn(m.everyHour, { minute })
    : value.frequency === 'weekly'
      ? fillIn(m.everyWeek, { day: Object.values(m.days)[value.weekday] ?? '', time })
      : value.frequency === 'monthly' ? fillIn(m.everyMonth, { day: String(value.monthday), time })
        : fillIn(m.everyDay, { time })
  return `${text} (${value.timezone})`
}
