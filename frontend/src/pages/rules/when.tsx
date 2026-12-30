import type { ScheduleRecurrence } from '@/api/types'
import { inputClass } from '@/components/scans/styles'
import { Choice } from '@/components/ui/choice'
import { messages } from '@/i18n/messages'

const FREQUENCIES = ['trigger', 'hourly', 'daily', 'weekly', 'monthly'] as const

export function WhenChoice({ value, onChange, triggers }: {
  value: ScheduleRecurrence; onChange: (value: ScheduleRecurrence) => void
  /** Paperless may call this server when a document arrives. */
  triggers: boolean
}) {
  const m = messages.automate
  const { frequency } = value
  const set = (patch: Partial<ScheduleRecurrence>) => onChange({ ...value, ...patch })
  const time = `${String(value.hour).padStart(2, '0')}:${String(value.minute).padStart(2, '0')}`
  return <div className="space-y-4">
    <div className="flex flex-wrap gap-2">{FREQUENCIES
      .filter(item => item !== 'trigger' || triggers || frequency === 'trigger')
      .map(item => <Choice key={item} active={frequency === item} onClick={() => set({ frequency: item })}>
        {m.frequencies[item]}</Choice>)}</div>
    {frequency === 'trigger' && <p className="text-sm">{m.triggerHelp}</p>}
    <div className="flex flex-wrap gap-4 text-sm">
      {frequency === 'weekly' && <label className="space-y-1"><span className="block">{m.day}</span>
        <select className={inputClass} value={value.weekday} onChange={event => set({ weekday: Number(event.target.value) })}>
          {Object.values(messages.schedules.days).map((day, index) => <option key={day} value={index}>{day}</option>)}
        </select></label>}
      {frequency === 'monthly' && <label className="space-y-1"><span className="block">{m.day}</span>
        <select className={inputClass} value={value.monthday} onChange={event => set({ monthday: Number(event.target.value) })}>
          {Array.from({ length: 31 }, (_, day) => <option key={day} value={day + 1}>{day + 1}</option>)}
        </select></label>}
      {['daily', 'weekly', 'monthly'].includes(frequency) && <label className="space-y-1"><span className="block">{m.at}</span>
        <input type="time" required className={inputClass} value={time} onChange={event => {
          const [hour, minute] = event.target.value.split(':').map(Number)
          if (hour !== undefined && minute !== undefined && event.target.value) set({ hour, minute })
        }} /></label>}
    </div>
    {frequency === 'monthly' && value.monthday > 28 && <p className="text-sm text-muted-foreground">{m.shortMonth}</p>}
  </div>
}
