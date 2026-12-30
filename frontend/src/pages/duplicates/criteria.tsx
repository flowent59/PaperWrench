import * as React from 'react'

import type { DuplicateCriterion, DuplicateSearch } from '@/api/types'
import { DocumentPicker } from '@/components/document-picker'
import { FieldSelect } from '@/components/scans/field-select'
import type { FieldOptions } from '@/components/scans/fields'
import { ScanPanel } from '@/components/scans/scan-panel'
import type { ScanControl } from '@/components/scans/use-scan'
import { useScopeReady } from '@/components/scans/use-scope-ready'
import { messages } from '@/i18n/messages'

import { COMBINATIONS, KEYS, selected, type StartSearch } from './model'

export function CriteriaForm({ initial, options, control, onStart }: {
  initial: DuplicateSearch
  options: FieldOptions
  control: ScanControl
  onStart: StartSearch
}) {
  const m = messages.duplicates
  const [query, setQuery] = React.useState(initial.query)
  const [chosen, setChosen] = React.useState(() => selected(initial.criteria.combinations))
  const [reference, setReference] = React.useState(initial.criteria.reference_field)
  const [amount, setAmount] = React.useState(initial.criteria.amount_field)
  const [date, setDate] = React.useState(initial.criteria.date_field)
  const scopeReady = useScopeReady(query)

  const used = new Set<DuplicateCriterion>(chosen.flatMap(key => [...COMBINATIONS[key]]))
  const missing = chosen.length === 0 ? m.chooseCombination
    : used.has('reference') && reference === null ? m.chooseReference
      : used.has('amount') && amount === null ? m.chooseAmount : null
  const custom = options.fields.filter(field => field.source === 'custom_field')

  function search(): DuplicateSearch {
    return { query, criteria: {
      combinations: chosen.map(key => [...COMBINATIONS[key]]),
      reference_field: used.has('reference') ? reference : null,
      amount_field: used.has('amount') ? amount : null,
      date_field: date,
    } }
  }

  return <section aria-label={m.title} className="space-y-4 rounded-lg border bg-card p-4 shadow-sm sm:p-5">
    {control.scan === null && <p>{m.intro}</p>}
    <ScanPanel compact={control.scan?.status === 'complete'} control={control}
      disabled={missing !== null || !scopeReady} create={() => onStart(search())} />
    {missing && <p role="alert" className="text-sm">{missing}</p>}
    <details className="rounded-lg border" open={missing !== null || undefined}>
      <summary className="cursor-pointer px-4 py-2.5 text-sm text-muted-foreground focus-ring">{m.criteria}</summary>
      <div className="space-y-5 border-t p-4">
        <fieldset className="space-y-1 text-sm">
          <legend className="font-medium">{m.combinationsLegend}</legend>
          {KEYS.map(key => <label key={key} className="flex min-h-9 items-center gap-3">
            <input type="checkbox" className="h-4 w-4" checked={chosen.includes(key)}
              onChange={event => setChosen(current => event.target.checked
                ? KEYS.filter(item => item === key || current.includes(item))
                : current.filter(item => item !== key))} />
            {m.combinations[key]}
          </label>)}
          <p className="text-muted-foreground">{m.combinationsHelp} {m.normalization}</p>
        </fieldset>
        <div className="flex flex-wrap gap-4 text-sm">
          {used.has('reference') && <label className="flex min-w-0 flex-col gap-1">{m.referenceField}
            <FieldSelect value={reference} empty={m.choose}
              fields={custom.filter(field => field.field_type === 'text')} onChange={setReference} />
          </label>}
          {used.has('amount') && <label className="flex min-w-0 flex-col gap-1">{m.amountField}
            <FieldSelect value={amount} empty={m.choose}
              fields={custom.filter(field => field.field_type === 'monetary')} onChange={setAmount} />
          </label>}
          {used.has('date') && <label className="flex min-w-0 flex-col gap-1">{m.dateField}
            <FieldSelect value={date}
              fields={options.fields.filter(field => ['date', 'datetime'].includes(field.field_type))}
              onChange={next => { if (next) setDate(next) }} />
          </label>}
        </div>
        <DocumentPicker title={m.where} query={query} onChange={setQuery} />
      </div>
    </details>
  </section>
}
