/** The same server-side selection as the Explorer, embedded in a form. */

import { useFilterValidation } from '@/api/queries'
import type { DatasetQuery } from '@/api/types'
import { messages } from '@/i18n/messages'
import { FilterBuilder } from '@/pages/explorer/filter-builder'
import { emptyFilterSet, isEmpty } from '@/pages/explorer/filter-builder/model'

import type { FieldOptions } from './fields'
import { inputClass } from './styles'

export function ScopeEditor({ query, onChange, options }: {
  query: DatasetQuery
  onChange: (query: DatasetQuery) => void
  options: FieldOptions
}) {
  const m = messages.scans
  const filters = query.filters ?? emptyFilterSet()
  const validation = useFilterValidation(filters, !isEmpty(filters))
  return <fieldset className="min-w-0 space-y-3">
    <legend className="font-semibold">{m.scopeTitle}</legend>
    <p className="text-sm text-muted-foreground">{m.allDocuments}</p>
    <label className="block space-y-1 text-sm">{m.titleSearch}
      <input className={`${inputClass} block w-full`} value={query.search?.text ?? ''}
        onChange={event => onChange({
          ...query,
          search: event.target.value ? { mode: 'title', text: event.target.value } : null,
        })} />
    </label>
    {options.fields.length > 0 && <FilterBuilder filters={filters}
      onChange={next => onChange({ ...query, filters: next })}
      fields={options.fields} grouping={options.grouping}
      issues={validation.data?.issues ?? []} referenceOptions={options.references} />}
    {!isEmpty(filters) && validation.data && !validation.data.compilable &&
      <p role="alert" className="text-sm text-destructive">{m.invalidScope}</p>}
  </fieldset>
}
