/** "Which documents, and which value?": the same questions for a chart and a line of a statement. */

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'

import { analyticsApi } from '@/api/client'
import type { ChartDefinition, FieldRef } from '@/api/types'
import { DocumentPicker } from '@/components/document-picker'
import { FieldSelect } from '@/components/scans/field-select'
import type { FieldOptions } from '@/components/scans/fields'
import { useScopeReady } from '@/components/scans/use-scope-ready'
import { Choice, Step } from '@/components/ui/choice'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { PeriodChoice } from '@/pages/expectations/period-choice'

import type { Subject } from './model'

const PERIOD_TYPES = ['date', 'datetime', 'text', 'long_text', 'select']

export function SubjectFields({ value, onChange, options, frequency, dayFirst, max }: {
  value: Subject
  onChange: (value: Subject) => void
  options: FieldOptions
  frequency: ChartDefinition['group_by']
  dayFirst: boolean | null
  /** How many values can be read at once. None: documents are counted. */
  max: number
}) {
  const m = messages.analytics
  const ready = useScopeReady(value.applies_when)
  const found = useQuery({ queryKey: ['chart-fields', value.applies_when],
    queryFn: () => analyticsApi.fields(value.applies_when), enabled: ready && max > 0, placeholderData: keepPreviousData, retry: false })
  const chosen = value.fields.map(field => field.field_id)
  const listed = found.data?.fields ?? []
  const gone = value.fields.filter(field => !listed.some(item => item.field.field_id === field.field_id))
  const pick = (fields: Subject['fields']) => onChange({ ...value, fields,
    divided_by: fields.length === 0 ? null : value.divided_by })
  const toggle = (field: Subject['fields'][number]) => pick(chosen.includes(field.field_id)
    ? value.fields.filter(item => item.field_id !== field.field_id)
    : max === 1 ? [field] : [...value.fields, field].slice(-max))

  return <>
    <Step title={m.which}>
      <DocumentPicker title={null} query={value.applies_when} onChange={applies_when => onChange({ ...value, applies_when })} />
    </Step>
    {max > 0 && <Step title={m.whichValue}>
      {found.isError ? <p role="alert" className="text-sm text-destructive">{errorMessage(found.error)}</p>
        : !found.data ? <p role="status" className="text-sm">{m.computing}</p> : <>
          {max > 1 && listed.length > 1 && <p className="text-sm text-muted-foreground">{fillIn(m.severalValues, { max })}</p>}
          {listed.length === 0 && <p className="text-sm">{m.noNumber}{' '}
            <Link className="text-primary underline focus-ring" to="/extraction">{m.readNumbers}</Link></p>}
          <div className="grid gap-2 sm:grid-cols-2">
            {listed.map(item => <Choice key={item.field.field_id} active={chosen.includes(item.field.field_id)}
              onClick={() => toggle(item.field)}>
              <span className="block break-words font-semibold">{item.field.display_name}</span>
              <span className="block text-xs font-normal text-muted-foreground">{fillIn(m.filledFor, {
                filled: formatNumber(item.filled), total: formatNumber(found.data.documents) })}</span></Choice>)}
            {gone.map(field => <Choice key={field.field_id} active onClick={() => toggle(field)}>
              <span className="block break-words font-semibold">{field.display_name ?? messages.quality.customField(field.field_id)}</span>
              <span className="block text-xs font-normal text-muted-foreground">{m.neverFilled}</span></Choice>)}
            <Choice active={chosen.length === 0} onClick={() => pick([])}>
              <span className="block font-semibold">{m.countDocuments}</span>
              <span className="block text-xs font-normal text-muted-foreground">{m.countHelp}</span></Choice>
          </div></>}
    </Step>}
    <PeriodChoice options={options} ready={ready} aside
      definition={{ applies_when: value.applies_when, frequency, day_first: dayFirst, period_field: value.period_field }}
      onChange={period_field => onChange({ ...value, period_field })} />
    <details className="rounded-lg border bg-card">
      <summary className="cursor-pointer px-4 py-2.5 text-sm text-muted-foreground focus-ring">{m.advancedPeriod}</summary>
      <label className="flex min-w-0 flex-col gap-1 border-t p-4 text-sm">{m.otherPeriod}
        <FieldSelect value={value.period_field} fields={options.fields.filter(field => PERIOD_TYPES.includes(field.field_type))}
          onChange={(next: FieldRef | null) => { if (next) onChange({ ...value, period_field: next }) }} /></label>
    </details>
  </>
}
