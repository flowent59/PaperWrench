import type { ScheduleRecurrence } from '@/api/types'
import { fillIn } from '@/i18n/format'
import { getLocale, messages } from '@/i18n/messages'

export const localTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

export function defaultRecurrence(): ScheduleRecurrence {
  return { timezone: localTimezone(), frequency: 'daily', hour: 7, minute: 0, weekday: 0, monthday: 1 }
}

/** When an automation runs, in words. */
export function recurrenceText(value: ScheduleRecurrence): string {
  const m = messages.schedules
  const minute = String(value.minute).padStart(2, '0')
  const time = `${String(value.hour).padStart(2, '0')}:${minute}`
  if (value.frequency === 'trigger') return m.onCall
  const name = Object.values(m.days)[value.weekday] ?? ''
  // Days take a capital inside an English sentence, not a French one.
  const day = getLocale() === 'fr' ? name.toLowerCase() : name
  const text = value.frequency === 'hourly' ? fillIn(m.everyHour, { minute })
    : value.frequency === 'weekly'
      ? fillIn(m.everyWeek, { day, time })
      : value.frequency === 'monthly' ? fillIn(m.everyMonth, { day: String(value.monthday), time })
        : fillIn(m.everyDay, { time })
  return value.timezone === localTimezone() ? text : `${text} (${value.timezone})`
}
