import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'

import { schedulesApi } from '@/api/client'
import type { ScheduleRecurrence } from '@/api/types'
import { Button } from '@/components/ui/button'
import { messages } from '@/i18n/messages'

interface ApprovalAction { (recurrence: ScheduleRecurrence, autonomous: boolean): Promise<void> }

export function ScheduleApproval({ disabled, approve }: { disabled: boolean; approve: ApprovalAction }) {
  const m = messages.schedules
  const [timezone, setTimezone] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone)
  const [frequency, setFrequency] = useState<ScheduleRecurrence['frequency']>('daily')
  const [minutePast, setMinutePast] = useState(0)
  const [monthday, setMonthday] = useState(1)
  const [time, setTime] = useState('09:00')
  const [weekday, setWeekday] = useState(0)
  const options = useQuery({ queryKey: ['schedule-options'], queryFn: schedulesApi.options })
  const [autonomous, setAutonomous] = useState(false)
  const [consent, setConsent] = useState(false)
  return <fieldset className="space-y-3 rounded border p-3" disabled={disabled}>
    <legend className="font-medium">{m.approveTitle}</legend>
    <p className="text-sm">{m.policy}</p>
    <div className="flex flex-wrap gap-3">
      <label>{m.timezone}<input className="ml-2 rounded border p-1" value={timezone}
        onChange={(e) => { setTimezone(e.target.value); setConsent(false) }} /></label>
      <label>{m.frequency}<select className="ml-2 rounded border p-1" value={frequency}
        onChange={(e) => { setFrequency(e.target.value as ScheduleRecurrence['frequency']); setConsent(false) }}>
        <option value="hourly">{m.hourly}</option><option value="daily">{m.daily}</option>
        <option value="weekly">{m.weekly}</option><option value="monthly">{m.monthly}</option>
        {options.data?.triggers_available && <option value="trigger">{m.onCall}</option>}
      </select></label>
      {frequency === 'hourly' && <label>{m.minute}<select className="ml-2 rounded border p-1" value={minutePast}
        onChange={(e) => { setMinutePast(Number(e.target.value)); setConsent(false) }}>
        {Array.from({ length: 60 }, (_, value) => <option key={value} value={value}>{value}</option>)}
      </select></label>}
      {frequency === 'monthly' && <label>{m.monthday}<select className="ml-2 rounded border p-1" value={monthday}
        onChange={(e) => { setMonthday(Number(e.target.value)); setConsent(false) }}>
        {Array.from({ length: 31 }, (_, day) => <option key={day} value={day + 1}>{day + 1}</option>)}
      </select></label>}
      {frequency !== 'hourly' && frequency !== 'trigger' && <label>{m.time}<input
        className="ml-2 rounded border p-1" type="time" value={time}
        onChange={(e) => { setTime(e.target.value); setConsent(false) }} /></label>}
      {frequency === 'weekly' && <label>{m.weekday}<select className="ml-2 rounded border p-1"
        value={weekday} onChange={(e) => { setWeekday(Number(e.target.value)); setConsent(false) }}>
        {Object.values(m.days).map((day, index) => <option key={day} value={index}>{day}</option>)}
      </select></label>}
    </div>
    {frequency === 'monthly' && monthday > 28 && <p className="text-sm text-muted-foreground">{m.monthdayHelp}</p>}
    {frequency === 'trigger' && <p className="text-sm">{m.onCallHelp}</p>}
    <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={consent}
      onChange={(e) => setConsent(e.target.checked)} />{m.consent}</label>
    {options.data?.autonomous_available && <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={autonomous}
      onChange={(e) => { setAutonomous(e.target.checked); setConsent(false) }} />{m.autonomous}</label>}
    <Button disabled={disabled || !consent || !timezone.trim() || !time} onClick={() => {
      const [hour = 9, minute = 0] = time.split(':').map(Number)
      void approve({ timezone, frequency, weekday, monthday, hour,
        minute: frequency === 'hourly' ? minutePast : minute }, autonomous && options.data?.autonomous_available === true)
    }}>{m.enable}</Button>
  </fieldset>
}
