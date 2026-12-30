/** "Which documents?", the same control on every screen that needs an answer. */

import { useQuery } from '@tanstack/react-query'
import { ChevronDown, Search, X } from 'lucide-react'
import * as React from 'react'

import { collectionsApi } from '@/api/client'
import { useDocuments, useFilterCapabilities, useFilterValidation } from '@/api/queries'
import type { DatasetQuery, FieldCapability, FilterSet, SearchMode } from '@/api/types'
import { useFieldOptions, type FieldOptions } from '@/components/scans/fields'
import { inputClass } from '@/components/scans/styles'
import { useScopeReady } from '@/components/scans/use-scope-ready'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { localizeFilterCapabilities } from '@/i18n/filter-capabilities'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { cn } from '@/lib/utils'
import { FilterBuilder } from '@/pages/explorer/filter-builder'
import { emptyFilterSet, isEmpty } from '@/pages/explorer/filter-builder/model'

import {
  canBeUnfilled, choiceOf, describeChoice, describeQuery, isEverything, needsAdvanced, panelFor,
  suggestionsFor, usedFields, withChoice, type Suggestion,
} from './model'
import { FieldPanel } from './panels'

const QUICK = ['core:document_type', 'core:correspondent', 'core:tags', 'core:created']

function PanelFrame({ title, onClose, children }: {
  title: string; onClose: () => void; children: React.ReactNode
}) {
  const heading = React.useId()
  return <section aria-labelledby={heading} className="space-y-3 rounded-lg border border-input bg-muted/40 p-4"
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }}>
    <div className="flex items-center justify-between gap-3">
      <h3 id={heading} className="font-semibold">{title}</h3>
      <Button type="button" variant="ghost" className="text-primary" onClick={onClose}>
        {messages.picker.done}</Button>
    </div>
    {children}
  </section>
}

function SearchBox({ query, options, allowSearch, onPick }: {
  query: DatasetQuery; options: FieldOptions; allowSearch: boolean; onPick: (query: DatasetQuery) => void
}) {
  const m = messages.picker
  const [text, setText] = React.useState('')
  const [active, setActive] = React.useState(0)
  const id = React.useId()
  const found = suggestionsFor(text, query, options, allowSearch)
  const current = Math.min(active, found.length - 1)

  function pick(item: Suggestion) {
    onPick(item.query)
    setText('')
    setActive(0)
  }

  return <div className="space-y-1">
    <label htmlFor={`${id}-input`} className="text-sm text-muted-foreground">{m.searchLabel}</label>
    <div className="relative">
      <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-muted-foreground" />
      <input id={`${id}-input`} type="search" autoComplete="off" role="combobox" aria-autocomplete="list"
        aria-expanded={found.length > 0} aria-controls={`${id}-list`}
        aria-activedescendant={found.length > 0 ? `${id}-${current}` : undefined}
        className="h-11 w-full rounded-lg border border-input bg-background pl-9 pr-3 focus-ring"
        placeholder={m.placeholder} value={text}
        onChange={event => { setText(event.target.value); setActive(0) }}
        onKeyDown={event => {
          if (found.length === 0) return
          if (event.key === 'ArrowDown') { event.preventDefault(); setActive((current + 1) % found.length) }
          if (event.key === 'ArrowUp') { event.preventDefault(); setActive((current + found.length - 1) % found.length) }
          if (event.key === 'Escape') { event.preventDefault(); setText('') }
          const item = found[current]
          if (event.key === 'Enter' && item) { event.preventDefault(); pick(item) }
        }} />
    </div>
    <ul id={`${id}-list`} role="listbox" aria-label={m.suggestions}
      className={cn('overflow-hidden rounded-lg border border-input', found.length === 0 && 'hidden')}>
      {found.map((item, index) => <li key={item.id} id={`${id}-${index}`} role="option" aria-selected={index === current}
        className={cn('flex min-h-11 cursor-pointer items-center justify-between gap-3 border-b px-4 text-sm last:border-0',
          index === current ? 'bg-primary/10' : 'bg-background')}
        onMouseEnter={() => setActive(index)} onMouseDown={event => event.preventDefault()}
        onClick={() => pick(item)}>
        <span className="min-w-0 break-words">{item.label}</span>
        {item.count != null && <span className="shrink-0 text-muted-foreground">
          {m.count(item.count, formatNumber(item.count))}</span>}
      </li>)}
    </ul>
  </div>
}

function Chip({ label, open, chosen, onToggle, onRemove, removeLabel }: {
  label: string; open: boolean; chosen: boolean; onToggle?: () => void
  onRemove?: () => void; removeLabel?: string
}) {
  return <span className={cn('inline-flex max-w-full items-center rounded-lg border',
    chosen ? 'border-primary bg-primary/10' : open ? 'border-primary' : 'border-input')}>
    {onToggle ? <button type="button" aria-expanded={open} onClick={onToggle}
      className={cn('inline-flex min-h-10 min-w-0 items-center gap-1.5 rounded-lg px-3 text-left text-sm focus-ring', chosen && 'font-semibold')}>
      <span className="min-w-0 break-words">{label}</span>
      <ChevronDown aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
    </button> : <span className="px-3 py-2 text-sm font-semibold">{label}</span>}
    {onRemove && <button type="button" aria-label={removeLabel} title={removeLabel} onClick={onRemove}
      className="flex min-h-10 min-w-9 items-center justify-center rounded-lg focus-ring">
      <X aria-hidden="true" className="h-4 w-4" /></button>}
  </span>
}

function CollectionChoice({ onPick }: { onPick: (filters: FilterSet) => void }) {
  const m = messages.picker
  const collections = useQuery({ queryKey: ['collections'], queryFn: collectionsApi.list })
  const usable = collections.data?.filter(item => item.kind === 'dynamic' && item.filters) ?? []
  if (collections.isError) return <p role="alert">{errorMessage(collections.error)}</p>
  if (collections.isPending) return <p role="status">{m.counting}</p>
  if (usable.length === 0) return <p className="text-sm">{m.noCollection}</p>
  return <div className="flex flex-wrap gap-2">{usable.map(item =>
    <Button key={item.id} type="button" variant="outline" className="h-auto min-h-10 whitespace-normal"
      onClick={() => { if (item.filters) onPick(item.filters) }}>{item.name}</Button>)}</div>
}

function Advanced({ query, onChange, options, allowSearch, forced }: {
  query: DatasetQuery; onChange: (query: DatasetQuery) => void; options: FieldOptions
  allowSearch: boolean; forced: boolean
}) {
  const m = messages.picker
  const [open, setOpen] = React.useState(false)
  const capabilities = localizeFilterCapabilities(useFilterCapabilities().data)
  const filters = query.filters ?? emptyFilterSet()
  const validation = useFilterValidation(filters, !isEmpty(filters))
  const mode = query.search?.mode ?? 'title'
  return <details className="rounded-lg border" open={open || forced}
    onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer px-4 py-2.5 text-sm text-muted-foreground focus-ring">{m.advanced}</summary>
    {(open || forced) && <div className="space-y-4 border-t p-4">
      {allowSearch && <div className="flex flex-wrap items-end gap-3 text-sm">
        <label className="space-y-1"><span className="block">{m.advancedSearch}</span>
          <select className={inputClass} value={mode} onChange={event => onChange({ ...query,
            search: { mode: event.target.value as SearchMode, text: query.search?.text ?? '' } })}>
            {capabilities?.search_modes.map(item =>
              <option key={item.mode} value={item.mode}>{item.label}</option>)}
          </select></label>
        <label className="min-w-0 flex-1 space-y-1"><span className="block">{m.advancedSearchText}</span>
          <input className={`${inputClass} w-full`} value={query.search?.text ?? ''}
            onChange={event => onChange({ ...query,
              search: event.target.value ? { mode, text: event.target.value } : null })} /></label>
      </div>}
      <FilterBuilder filters={filters} onChange={next => onChange({ ...query, filters: next })}
        fields={options.fields} grouping={options.grouping} issues={validation.data?.issues ?? []}
        referenceOptions={options.references} />
      {validation.data?.compiled && <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground focus-ring">{m.sentQuery}</summary>
        <pre className="mt-2 overflow-x-auto rounded bg-muted p-3 text-xs">{Object.entries(validation.data.compiled.params)
          .map(([name, value]) => `${name}=${value}`).join('\n')}</pre></details>}
    </div>}
  </details>
}

/** The answer in one line, and the first documents it covers. */
export function MatchingDocuments({ query, options, rows = 5, onReset, onCount }: {
  query: DatasetQuery; options: FieldOptions; rows?: number
  onReset?: () => void; onCount?: (count: number | undefined) => void
}) {
  const m = messages.picker
  const ready = useScopeReady(query)
  const filters = query.filters ?? emptyFilterSet()
  const validation = useFilterValidation(filters, !isEmpty(filters))
  const documents = useDocuments({ page: 1, page_size: 25,
    ...(query.search?.text.trim() ? { search: query.search } : {}),
    ...(isEmpty(filters) ? {} : { filters }) }, ready)
  const data = ready && !documents.isPlaceholderData ? documents.data : undefined
  const total = data?.total
  const report = React.useRef(onCount)
  React.useEffect(() => { report.current = onCount })
  React.useEffect(() => { report.current?.(total) }, [total])

  if (validation.data?.compilable === false) {
    return <p role="alert" className="text-sm text-destructive">{m.cannotRun}</p>
  }
  if (documents.isError) return <p role="alert" className="text-sm text-destructive">{errorMessage(documents.error)}</p>
  return <div className="space-y-2">
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <p role="status"><strong className="text-lg">{total === undefined ? m.counting
        : m.count(total, formatNumber(total))}</strong>{' '}
        <span className="text-sm text-muted-foreground">{describeQuery(query, options)}</span></p>
      {onReset && !isEverything(query) && <Button type="button" variant="ghost" size="sm"
        className="text-primary" onClick={onReset}>{m.reset}</Button>}
    </div>
    {total === 0 && <p className="text-sm">{m.empty}</p>}
    {rows > 0 && data && data.items.length > 0 && <ul className="space-y-1 text-sm text-muted-foreground">
      {data.items.slice(0, rows).map(item => <li key={item.id} className="break-words">{item.title}</li>)}
      {data.total > rows && <li>{m.more(data.total - rows, formatNumber(data.total - rows))}</li>}
    </ul>}
  </div>
}

export function DocumentPicker({ query, onChange, allowSearch = true, results = true, title, disabled, onCount }: {
  query: DatasetQuery
  onChange: (query: DatasetQuery) => void
  /** Full-text search is not part of a collection: only its title words are. */
  allowSearch?: boolean
  /** Show the count and the first documents. */
  results?: boolean
  /** `null` when the page already asks the question. */
  title?: string | null
  disabled?: boolean
  onCount?: (count: number | undefined) => void
}) {
  const m = messages.picker
  const options = useFieldOptions()
  const [open, setOpen] = React.useState<string | null>(null)
  const filters = query.filters ?? emptyFilterSet()
  const forced = needsAdvanced(query, options)
  const monetary = options.fields.filter(field => field.field_type === 'monetary')
  const quick = [...options.fields.filter(field => QUICK.includes(field.key))
    .sort((a, b) => QUICK.indexOf(a.key) - QUICK.indexOf(b.key)),
  ...(monetary.length === 1 ? monetary : [])]
  const used = forced ? [] : usedFields(filters, options.fields).filter(field => !quick.includes(field))
  const others = options.fields.filter(field => !quick.includes(field) && !used.includes(field)
    && (panelFor(field) !== 'filled' || canBeUnfilled(field)))
  const openField = options.fields.find(field => field.key === open)

  const setFilters = (next: FilterSet) => onChange({ ...query, filters: next })
  const toggle = (key: string) => setOpen(current => current === key ? null : key)
  const reset = () => { setOpen(null); onChange(query.ordering ? { ordering: query.ordering } : {}) }

  function chip(field: FieldCapability) {
    const choice = choiceOf(filters, field)
    return <Chip key={field.key} open={open === field.key} chosen={choice !== null}
      label={choice ? fillIn(m.chosen, { field: field.label, value: describeChoice(field, choice, options) }) : field.label}
      onToggle={() => toggle(field.key)}
      {...(choice ? { onRemove: () => setFilters(withChoice(filters, field, null)),
        removeLabel: fillIn(m.remove, { field: field.label }) } : {})} />
  }

  return <fieldset disabled={disabled} className="min-w-0 space-y-3">
    {title !== null && <legend className="mb-2 font-semibold">{title ?? m.title}</legend>}
    {options.error != null && <p role="alert">{errorMessage(options.error)}</p>}
    {forced ? <p role="status" className="text-sm">{m.advancedOnly}</p> : <>
      <SearchBox query={query} options={options} allowSearch={allowSearch}
        onPick={next => { setOpen(null); onChange(next) }} />
      <div className="flex flex-wrap gap-2">
        {quick.map(chip)}
        {used.map(chip)}
        {query.search?.text.trim() && <Chip open={false} chosen
          label={describeQuery({ search: query.search }, options)}
          onRemove={() => onChange({ ...query, search: null })}
          removeLabel={fillIn(m.remove, { field: describeQuery({ search: query.search }, options) })} />}
        {others.length > 0 && <Chip open={open === 'others'} chosen={false} label={m.otherField}
          onToggle={() => toggle('others')} />}
        {isEverything(query) && <Chip open={open === 'collections'} chosen={false} label={m.fromCollection}
          onToggle={() => toggle('collections')} />}
      </div>
      {open === 'others' && <PanelFrame title={m.chooseField} onClose={() => setOpen(null)}>
        <div className="flex flex-wrap gap-2">{others.map(field =>
          <Button key={field.key} type="button" variant="outline" className="h-auto min-h-10 whitespace-normal"
            onClick={() => setOpen(field.key)}>{field.label}</Button>)}</div>
      </PanelFrame>}
      {open === 'collections' && <PanelFrame title={m.chooseCollection} onClose={() => setOpen(null)}>
        <CollectionChoice onPick={next => { setOpen(null); setFilters(next) }} />
      </PanelFrame>}
      {openField && <PanelFrame key={openField.key} title={openField.label} onClose={() => setOpen(null)}>
        <FieldPanel field={openField} choice={choiceOf(filters, openField)} options={options}
          onChange={choice => setFilters(withChoice(filters, openField, choice))} />
      </PanelFrame>}
    </>}
    {options.fields.length > 0 && <Advanced query={query} onChange={onChange} options={options}
      allowSearch={allowSearch} forced={forced} />}
    {results && options.fields.length > 0 && <MatchingDocuments query={query} options={options} onReset={reset}
      {...(onCount ? { onCount } : {})} />}
  </fieldset>
}
