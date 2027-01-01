/** Which information gives the period, answered with what the latest documents hold. */

import { keepPreviousData, useQuery } from '@tanstack/react-query'

import { expectationsApi } from '@/api/client'
import type { ExpectationInput, FieldRef, PeriodField, PeriodReading } from '@/api/types'
import { fieldFor, fieldLabel, refKey, type FieldOptions } from '@/components/scans/fields'
import { Choice, Step } from '@/components/ui/choice'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatDateValue, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { CREATED, periodLabel } from './model'

const MAX_CHOICES = 6

export function PeriodChoice({ number, definition, options, ready, onChange, aside = false }: {
  number?: number
  definition: Pick<ExpectationInput['definition'], 'applies_when' | 'frequency' | 'day_first' | 'period_field'>
  options: FieldOptions
  ready: boolean
  onChange: (field: FieldRef) => void
  /** A document without a period is left out, instead of being one to check. */
  aside?: boolean
}) {
  const m = messages.expectations
  const { applies_when, frequency, day_first, period_field } = definition
  const found = useQuery({
    queryKey: ['period-fields', applies_when, frequency, day_first],
    queryFn: () => expectationsApi.periodFields({ applies_when, frequency, day_first }),
    enabled: ready, placeholderData: keepPreviousData, retry: false,
  })
  const sampled = found.data?.sampled ?? 0
  const chosen = refKey(period_field)
  const fields = found.data?.fields ?? []
  // The document date keeps its place: it is what most documents need.
  const ordered = [...fields.filter(item => refKey(item.field) === refKey(CREATED)),
    ...fields.filter(item => refKey(item.field) !== refKey(CREATED))]
  const shown = ordered.filter((item, index) => index < MAX_CHOICES || refKey(item.field) === chosen)
  const current = fields.find(item => refKey(item.field) === chosen)
  const silent = current ? sampled - current.read - current.unread : 0
  const unread = current?.examples.filter(item => item.period === null) ?? []

  if (found.isError) return <Step {...(number === undefined ? {} : { number })} title={m.periodField}>
    <p role="alert" className="text-sm">{errorMessage(found.error)}</p></Step>
  // Nothing to choose: the date of the document is the only information there is.
  if (!found.data || (chosen === refKey(CREATED) && shown.length < 2)) return null

  const written = (item: PeriodField, example: PeriodReading) =>
    ['date', 'datetime'].includes(fieldFor(item.field, options.fields)?.field_type ?? '')
      ? formatDateValue(example.value) : fillIn(m.quoted, { value: example.value })

  return <Step {...(number === undefined ? {} : { number })} title={m.periodField}>
    <div className="grid gap-2 sm:grid-cols-2">{shown.map(item => {
      const example = item.examples.find(entry => entry.period !== null)
      return <Choice key={refKey(item.field)} active={refKey(item.field) === chosen}
        onClick={() => onChange(item.field)}>
        <span className="block break-words font-semibold">{fieldLabel(item.field, options.fields)}</span>
        {example?.period && <span className="block break-words font-normal">
          {fillIn(m.understood, { value: written(item, example), period: periodLabel(example.period) })}</span>}
        <span className="block text-xs font-normal text-muted-foreground">
          {fillIn(m.readFor, { read: item.read, total: sampled })}</span>
      </Choice>
    })}</div>
    {!current && sampled > 0 && <p role="status" className="text-sm text-warning">
      {fillIn(m.neverRead, { field: fieldLabel(period_field, options.fields) })}</p>}
    {unread.length > 0 && <p role="status" className="text-sm">
      {fillIn(aside ? messages.analytics.notUnderstood : m.notUnderstood, { values: unread.map(item => fillIn(m.quoted, { value: item.value })).join(', ') })}</p>}
    {silent > 0 && <p role="status" className="text-sm">{(aside ? messages.analytics : m).nothingWritten(silent, formatNumber(silent))}</p>}
  </Step>
}
