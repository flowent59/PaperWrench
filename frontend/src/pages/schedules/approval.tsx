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
  const [frequency, setFrequency] = useState<'daily' | 'weekly'>('daily')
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
        onChange={(e) => { setFrequency(e.target.value as 'daily' | 'weekly'); setConsent(false) }}>
        <option value="daily">{m.daily}</option><option value="weekly">{m.weekly}</option>
      </select></label>
      <label>{m.time}<input className="ml-2 rounded border p-1" type="time" value={time}
        onChange={(e) => { setTime(e.target.value); setConsent(false) }} /></label>
      {frequency === 'weekly' && <label>{m.weekday}<select className="ml-2 rounded border p-1"
        value={weekday} onChange={(e) => { setWeekday(Number(e.target.value)); setConsent(false) }}>
        {Object.values(m.days).map((day, index) => <option key={day} value={index}>{day}</option>)}
      </select></label>}
    </div>
    <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={consent}
      onChange={(e) => setConsent(e.target.checked)} />{m.consent}</label>
    {options.data?.autonomous_available && <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={autonomous}
      onChange={(e) => { setAutonomous(e.target.checked); setConsent(false) }} />{m.autonomous}</label>}
    <Button disabled={disabled || !consent || !timezone.trim() || !time} onClick={() => {
      const [hour = 9, minute = 0] = time.split(':').map(Number)
      void approve({ timezone, frequency, weekday, hour, minute }, autonomous && options.data?.autonomous_available === true)
    }}>{m.enable}</Button>
  </fieldset>
}
