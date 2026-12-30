/** What to watch: which documents, and what each of them must have. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'
import { useNavigate, useSearchParams } from 'react-router'

import { schemasApi } from '@/api/client'
import { useDocuments } from '@/api/queries'
import type { DatasetQuery, DocumentListItem, FieldCapability, SchemaDefinition, SchemaRule } from '@/api/types'
import { DocumentPicker } from '@/components/document-picker'
import { canBeUnfilled, describeQuery, isEverything } from '@/components/document-picker/model'
import { fieldLabel, refKey, useFieldOptions, valueLabel, type FieldOptions } from '@/components/scans/fields'
import { inputClass } from '@/components/scans/styles'
import { useScopeReady } from '@/components/scans/use-scope-ready'
import { Button } from '@/components/ui/button'
import { Choice, Step } from '@/components/ui/choice'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { emptyFilterSet, isEmpty } from '@/pages/explorer/filter-builder/model'

import {
  checkOf, describeExample, exampleOf, isFilled, isPlain, patternLike, problemsIn, valueIn, withCheck,
  type Detail, type FieldCheck,
} from './checks'
import { isRuleReady, kindsFor, newRule } from './model'
import { RuleEditor } from './rules'


const SAMPLE = 100
const SHOWN = 6
const FIRST_FIELDS = 8
/** Always filled in by Paperless itself, or not something a person fills in. */
const NEVER_EMPTY = ['core:title', 'core:created', 'core:added', 'core:modified', 'core:content']

function FieldRow({ field, check, documents, fields, onChange }: {
  field: FieldCapability; check: FieldCheck | null; documents: DocumentListItem[]
  fields: FieldCapability[]; onChange: (check: FieldCheck | null) => void
}) {
  const [open, setOpen] = React.useState(check !== null && check.detail !== 'any')
  const [example, setExample] = React.useState(() => check?.pattern ? exampleOf(check.pattern) ?? '' : '')
  const kinds = kindsFor(field, fields)
  const details = (['any', 'like', 'unique'] as const).filter(item => item === 'any'
    || (item === 'like' ? kinds.includes('pattern') : ['text', 'url', 'integer'].includes(field.field_type))
    || check?.detail === item)
  const known = documents.length > 0 && valueIn(documents[0] as DocumentListItem, field.key) !== undefined
  const filled = documents.filter(document => isFilled(valueIn(document, field.key))).length
  const pick = (detail: Detail) => { if (check) onChange({ ...check, detail, pattern: patternLike(example) }) }
  const plain = messages.schemas

  return <li className="space-y-3 py-3">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <label className="flex min-w-0 cursor-pointer items-start gap-3">
        <input type="checkbox" className="mt-0.5 h-5 w-5" checked={check !== null} onChange={event =>
          onChange(event.target.checked ? { required: true, detail: 'any', pattern: '' } : null)} />
        <span className="min-w-0"><strong className="break-words">{field.label}</strong>
          {known && <span className="block text-sm text-muted-foreground">{fillIn(plain.filledIn, {
            filled: formatNumber(filled), total: formatNumber(documents.length) })}</span>}</span>
      </label>
      {check && details.length > 1 && <Button type="button" variant="ghost" size="sm" className="text-primary"
        aria-expanded={open} onClick={() => setOpen(!open)}>{plain.precise}</Button>}
    </div>
    {check && open && <div className="space-y-3 rounded-lg bg-muted/40 p-4">
      <div className="flex flex-wrap gap-2">{details.map(item => <Choice key={item} active={check.detail === item}
        onClick={() => pick(item)}>{plain.details[item]}</Choice>)}</div>
      {check.detail === 'like' && <label className="block space-y-1 text-sm">{plain.exampleLabel}
        <input className={`${inputClass} block w-full`} value={example} maxLength={60} placeholder={plain.examplePlaceholder}
          onChange={event => {
            setExample(event.target.value)
            onChange({ ...check, pattern: patternLike(event.target.value) })
          }} />
        <span className="block text-muted-foreground">{example.trim()
          ? fillIn(plain.understood, { text: describeExample(example) }) : plain.needsExample}</span></label>}
    </div>}
  </li>
}

function Result({ documents, total, rules, options }: {
  documents: DocumentListItem[]; total: number; rules: SchemaRule[]; options: FieldOptions
}) {
  const plain = messages.schemas
  if (rules.length === 0) return <p className="text-sm text-muted-foreground">{plain.start}</p>
  const problems = problemsIn(documents, rules)
  const good = documents.length - problems.length
  return <div className="space-y-3">
    <p role="status" className="text-lg font-semibold">{problems.length > 0
      ? plain.verdict(problems.length, formatNumber(problems.length)) : plain.allGood}</p>
    <p className="text-sm text-muted-foreground">{plain.complete(good, formatNumber(good), formatNumber(documents.length))}</p>
    {problems.length > 0 && <ul className="divide-y rounded-lg border bg-background text-sm">
      {problems.slice(0, SHOWN).map(({ document, reasons }) => <li key={document.id} className="px-4 py-3">
        <p className="break-words font-medium">{document.title}</p>
        <p className="break-words text-muted-foreground">{reasons.map(({ key, reason, value }) => {
          const field = options.fields.find(item => item.key === key)
          const ref = rules.find(rule => refKey(rule.field) === key)?.field
          return fillIn(plain.reasons[reason], { field: field?.label ?? key,
            value: ref ? valueLabel(ref, value, options) : String(value) })
        }).join(', ')}</p>
      </li>)}
    </ul>}
    {problems.length > SHOWN && <p className="text-sm text-muted-foreground">
      {messages.picker.more(problems.length - SHOWN, formatNumber(problems.length - SHOWN))}</p>}
    {total > documents.length && <p className="text-sm">{fillIn(plain.firstOnly, { shown: formatNumber(documents.length) })}</p>}
    {!rules.every(isPlain) && <p className="text-sm">{plain.advancedLater}</p>}
  </div>
}

function CheckEditor({ id, initial }: { id: number | null; initial: SchemaDefinition }) {
  const plain = messages.schemas
  const navigate = useNavigate()
  const cache = useQueryClient()
  const options = useFieldOptions()
  const [query, setQuery] = React.useState<DatasetQuery>(initial.applies_when)
  const [rules, setRules] = React.useState(initial.rules)
  const [ownName, setOwnName] = React.useState(initial.name)
  const [all, setAll] = React.useState(false)
  const ready = useScopeReady(query)
  const filters = query.filters ?? emptyFilterSet()
  const listed = useDocuments({ page: 1, page_size: SAMPLE,
    ...(query.search?.text.trim() ? { search: query.search } : {}),
    ...(isEmpty(filters) ? {} : { filters }) }, ready)
  const page = ready && !listed.isPlaceholderData ? listed.data : undefined
  const documents = page?.items ?? []

  const watched = options.fields.filter(field => !NEVER_EMPTY.includes(field.key)
    && (canBeUnfilled(field) || checkOf(rules, field.key)))
  const usual = watched.filter((field, index) => index < FIRST_FIELDS || checkOf(rules, field.key) !== null
    || field.source === 'custom_field' && watched.length <= FIRST_FIELDS * 2)
  const special = rules.filter(rule => !isPlain(rule)
    || !watched.some(field => field.key === refKey(rule.field)))
  const names = [...new Set(rules.map(rule => fieldLabel(rule.field, options.fields)))]
  const autoName = names.length === 0 ? '' : fillIn(plain.autoName, {
    documents: describeQuery(isEverything(query) ? {} : query, options), fields: names.join(', ') }).slice(0, 255)
  const name = ownName || autoName
  const save = useMutation({
    mutationFn: () => {
      const schema = { name: name.trim(), description: initial.description, applies_when: query, rules }
      return id === null ? schemasApi.create(schema) : schemasApi.update(id, schema)
    },
    onSuccess: async saved => {
      await cache.invalidateQueries({ queryKey: ['schemas'] })
      void navigate('/quality', { state: { check: saved.id } })
    },
  })
  const remove = useMutation({
    mutationFn: () => schemasApi.remove(id as number),
    onSuccess: async () => {
      await cache.invalidateQueries({ queryKey: ['schemas'] })
      void navigate('/quality')
    },
  })
  const error = save.error ?? remove.error
  const replace = (old: SchemaRule, next: SchemaRule | null) =>
    setRules(rules.flatMap(rule => rule === old ? next ? [next] : [] : [rule]))

  return <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
    <div className="min-w-0 space-y-5">
      <Step number={1} title={plain.chooseDocuments}>
        <DocumentPicker title={null} query={query} onChange={setQuery} />
      </Step>
      <Step number={2} title={plain.chooseFields}>
        {options.error !== null && <p role="alert">{errorMessage(options.error)}</p>}
        <ul className="divide-y">{(all ? watched : usual).map(field => <FieldRow key={field.key} field={field}
          check={checkOf(rules, field.key)} documents={documents} fields={options.fields}
          onChange={check => setRules(withCheck(rules, field, check))} />)}</ul>
        {!all && usual.length < watched.length && <Button type="button" variant="outline" size="sm"
          onClick={() => setAll(true)}>{plain.moreFields}</Button>}
        <details className="rounded-lg border" open={special.length > 0 || undefined}>
          <summary className="cursor-pointer px-4 py-2.5 text-sm text-muted-foreground focus-ring">{plain.advanced}</summary>
          <div className="space-y-3 border-t p-4">
            <p className="text-sm text-muted-foreground">{plain.advancedHelp}</p>
            {special.map(rule => <RuleEditor key={rules.indexOf(rule)} rule={rule} index={rules.indexOf(rule)}
              options={options} onChange={next => replace(rule, next)} onRemove={() => replace(rule, null)} />)}
            <Button type="button" variant="outline" size="sm" disabled={options.fields.length === 0} onClick={() => {
              const first = options.fields.find(field => kindsFor(field, options.fields).includes('equals'))
              if (first) setRules([...rules, newRule(first, 'equals', options.fields)])
            }}>{plain.addRule}</Button>
          </div>
        </details>
      </Step>
    </div>
    <section aria-label={plain.result} className="space-y-4 rounded-lg bg-muted/60 p-4 sm:p-5 lg:sticky lg:top-0">
      <h2 className="text-lg font-semibold">{plain.result}</h2>
      {listed.isError ? <p role="alert">{errorMessage(listed.error)}</p>
        : !page ? <p role="status" className="text-sm">{messages.picker.counting}</p>
          : <Result documents={documents} total={page.total} rules={rules} options={options} />}
      {rules.length > 0 && <label className="block space-y-1 text-sm">{plain.name}
        <input className={`${inputClass} block w-full`} value={ownName} placeholder={autoName} maxLength={255}
          onChange={event => setOwnName(event.target.value)} /></label>}
      {error && <p role="alert" className="text-sm text-destructive">{errorMessage(error)}</p>}
      <Button size="lg" className="w-full" onClick={() => save.mutate()}
        disabled={save.isPending || !ready || rules.length === 0 || !rules.every(isRuleReady) || !name.trim()}>
        {plain.save}</Button>
      {id !== null && <Button variant="ghost" className="w-full" disabled={remove.isPending}
        onClick={() => { if (window.confirm(plain.confirmDelete)) remove.mutate() }}>{plain.delete}</Button>}
    </section>
  </div>
}

export function SchemasPage() {
  const [params] = useSearchParams()
  const wanted = Number(params.get('id')) || null
  const listing = useQuery({ queryKey: ['schemas'], queryFn: schemasApi.list, enabled: wanted !== null })
  const found = listing.data?.find(schema => schema.id === wanted)
  return <div className="mx-auto max-w-7xl space-y-5">
    <h1 className="text-2xl font-semibold">{wanted === null ? messages.schemas.title : messages.schemas.editTitle}</h1>
    {listing.isError && <p role="alert">{errorMessage(listing.error)}</p>}
    {wanted !== null && listing.isPending ? <p role="status">{messages.scans.loading}</p>
      : <CheckEditor key={found?.id ?? 0} id={found?.id ?? null}
        initial={found ?? { name: '', description: null, applies_when: {}, rules: [] }} />}
  </div>
}
