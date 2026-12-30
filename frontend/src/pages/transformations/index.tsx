/** Several precise changes at once, for what the "Modify" page does not cover. */

import { useState } from 'react'
import { Link, useLocation } from 'react-router'

import { useCustomFields } from '@/api/queries'
import type {
  CustomFieldDefinition, DatasetQuery, ExtractOperation, Normalization, TemplateDateFormat, TransformationOperation,
  TransformationTarget,
} from '@/api/types'
import { useFieldOptions, type FieldOptions } from '@/components/scans/fields'
import { inputClass } from '@/components/scans/styles'
import { EDITABLE_CORE_KEYS, keyLabel } from '@/components/scans/values'
import { Button } from '@/components/ui/button'
import { Step } from '@/components/ui/choice'
import { errorMessage } from '@/i18n/errors'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { References, ValueField } from '@/pages/modify/form'
import { describeOperations } from '@/pages/modify/model'
import { Outcome, TargetChoice, useTargets } from '@/pages/modify/outcome'

import {
  copyType, DATE_FORMATS, dateExample, draftOf, emptyOperation, fillStates, isDateSource, placeholders,
  serializeOperation, type OperationDraft, type OperationKind,
} from './model'

const KINDS = ['set', 'fill', 'clear', 'replace', 'template', 'tags_delta', 'normalize', 'copy'] as const
const NORMALIZATIONS: Normalization[] = ['trim', 'spaces', 'lower', 'upper', 'casefold']
const EDITABLE = new Set(['string', 'longtext', 'monetary', 'select', 'date', 'boolean', 'integer'])

/** A value read in the document is written on its own page, and only kept here. */
type Entry = OperationDraft | ExtractOperation
const isDraft = (entry: Entry): entry is OperationDraft => 'fieldKey' in entry

export interface PreciseState {
  targets?: TransformationTarget
  operations?: TransformationOperation[]
  /** The automation to update with these changes. */
  ruleId?: number
}

/** The field behind one `{placeholder}`, and how it is written. */
function PlaceholderSource({ name, draft, sources, fields, onChange }: {
  name: string
  draft: OperationDraft
  sources: string[]
  fields: CustomFieldDefinition[]
  onChange: (patch: Partial<OperationDraft>) => void
}) {
  const m = messages.transformations
  const source = draft.bindings[name] ?? ''
  const options = draft.options[name] ?? { dateFormat: 'YYYY-MM-DD' as const }
  const set = (patch: Partial<typeof options>) =>
    onChange({ options: { ...draft.options, [name]: { ...options, ...patch } } })
  return <fieldset className="flex flex-wrap items-center gap-3 rounded-md border p-3">
    <legend className="px-1 font-semibold">{`{${name}}`}</legend>
    <label className="flex flex-wrap items-center gap-2">{m.templateSource}
      <select className={inputClass} value={source} aria-label={`{${name}}`}
        onChange={event => onChange({ bindings: { ...draft.bindings, [name]: event.target.value } })}>
        <option value="">{m.choose}</option>
        {sources.map(key => <option key={key} value={key}>{keyLabel(key, fields)}</option>)}
      </select></label>
    {isDateSource(source, fields) && <label className="flex flex-wrap items-center gap-2">{m.dateFormat}
      <select className={inputClass} value={options.dateFormat}
        onChange={event => set({ dateFormat: event.target.value as TemplateDateFormat })}>
        {DATE_FORMATS.map(format => <option key={format} value={format}>{dateExample(format)}</option>)}
      </select></label>}
    <label className="flex items-center gap-2"><input type="checkbox" className="h-5 w-5" checked={options.fallback !== undefined}
      onChange={event => set({ fallback: event.target.checked ? '' : undefined })} />{m.useFallback}</label>
    {options.fallback !== undefined && <label className="flex flex-wrap items-center gap-2">{m.fallback}
      <input className={inputClass} maxLength={255} value={options.fallback}
        onChange={event => set({ fallback: event.target.value })} /></label>}
  </fieldset>
}

function Change({ draft, number, fields, options, onChange, onRemove }: {
  draft: OperationDraft; number: number; fields: CustomFieldDefinition[]; options: FieldOptions
  onChange: (patch: Partial<OperationDraft>) => void
  onRemove: (() => void) | undefined
}) {
  const m = messages.transformations
  const custom = fields.filter(field => EDITABLE.has(field.data_type)).map(field => `custom_field:${field.id}`)
  const targets = [...EDITABLE_CORE_KEYS, ...custom]
  const sources = ['core:title', 'core:created', 'core:added', 'core:modified', 'core:archive_serial_number',
    'core:correspondent', 'core:document_type', 'core:storage_path', ...custom]
  const kind = draft.operation
  const textual = ['replace', 'template', 'normalize'].includes(kind)
  const offered = textual ? targets.filter(key => copyType(key, fields) === 'text') : targets
  const states = fillStates(draft.fieldKey, fields)
  const tags = options.references.tag ?? []

  function choose(operation: OperationKind) {
    const fieldKey = operation === 'tags_delta' ? 'core:tags'
      : ['replace', 'template', 'normalize'].includes(operation) && copyType(draft.fieldKey, fields) !== 'text'
        ? 'core:title' : draft.fieldKey
    onChange({ operation, fieldKey, when: operation === 'fill' ? fillStates(fieldKey, fields) : [] })
  }

  return <li className="space-y-4 rounded-lg border p-4 text-sm">
    <div className="flex flex-wrap items-end gap-3">
      <label className="space-y-1"><span className="block">{m.operation}</span>
        <select aria-label={`${m.operation} ${number}`} className={inputClass} value={kind}
          onChange={event => choose(event.target.value as OperationKind)}>
          {KINDS.map(item => <option key={item} value={item}>{m.actionNames[item]}</option>)}
        </select></label>
      {kind !== 'tags_delta' && <label className="space-y-1"><span className="block">{m.field}</span>
        <select aria-label={`${m.field} ${number}`} className={inputClass} value={draft.fieldKey}
          onChange={event => onChange({ fieldKey: event.target.value, value: '', copySource: '',
            when: kind === 'fill' ? fillStates(event.target.value, fields) : [] })}>
          {offered.map(key => <option key={key} value={key}>{keyLabel(key, fields)}</option>)}
        </select></label>}
      {onRemove && <Button type="button" variant="ghost" onClick={onRemove}>{m.remove}</Button>}
    </div>
    {(kind === 'set' || kind === 'fill') && (draft.fieldKey === 'core:tags'
      ? <References items={tags} selected={draft.value.split(',').filter(Boolean).map(Number)} onPick={id => {
        const chosen = draft.value.split(',').filter(Boolean).map(Number)
        onChange({ value: (chosen.includes(id) ? chosen.filter(item => item !== id) : [...chosen, id]).join(',') })
      }} />
      : <ValueField fieldKey={draft.fieldKey} value={draft.value} fields={fields} options={options}
        onChange={value => onChange({ value })} />)}
    {kind === 'copy' && <label className="flex flex-wrap items-center gap-2">{m.chooseSource}
      <select className={inputClass} value={draft.copySource} onChange={event => onChange({ copySource: event.target.value })}>
        <option value="">{m.choose}</option>
        {targets.filter(key => key !== draft.fieldKey && copyType(key, fields) === copyType(draft.fieldKey, fields))
          .map(key => <option key={key} value={key}>{keyLabel(key, fields)}</option>)}
      </select></label>}
    {(kind === 'fill' || kind === 'copy') && states.length > 0 && <fieldset className="space-y-2">
      <legend className="mb-1">{kind === 'fill' ? m.fillWhen : m.copyWhen}</legend>
      {states.map(state => <label key={state} className="flex items-center gap-2">
        <input type="checkbox" className="h-5 w-5" checked={draft.when.includes(state)} onChange={event =>
          onChange({ when: event.target.checked ? [...draft.when, state] : draft.when.filter(value => value !== state) })} />
        {m.missingStates[state]}</label>)}
    </fieldset>}
    {kind === 'fill' && states.length === 0 && <p role="alert">{m.noMissingStates}</p>}
    {kind === 'tags_delta' && (['addTags', 'removeTags'] as const).map(key => <div key={key} role="group"
      aria-label={m[key]} className="space-y-2"><p className="font-medium">{m[key]}</p>
      <References items={tags} selected={draft[key]} onPick={id => onChange({
        [key]: draft[key].includes(id) ? draft[key].filter(item => item !== id) : [...draft[key], id] })} /></div>)}
    {kind === 'normalize' && <label className="flex flex-wrap items-center gap-2">{m.normalization}
      <select className={inputClass} value={draft.normalize}
        onChange={event => onChange({ normalize: event.target.value as Normalization })}>
        {NORMALIZATIONS.map(mode => <option key={mode} value={mode}>{m.normalizationModes[mode]}</option>)}
      </select></label>}
    {kind === 'clear' && draft.fieldKey.startsWith('custom_field:') && <label className="flex flex-wrap items-center gap-2">
      {m.clearState}<select className={inputClass} value={draft.clearState}
        onChange={event => onChange({ clearState: event.target.value as 'absent' | 'null' })}>
        <option value="absent">{m.clearAbsent}</option><option value="null">{m.clearNull}</option>
      </select></label>}
    {kind === 'replace' && <div className="flex flex-wrap gap-4">
      <label className="flex flex-wrap items-center gap-2">{m.find}<input className={inputClass} value={draft.find}
        onChange={event => onChange({ find: event.target.value })} /></label>
      <label className="flex flex-wrap items-center gap-2">{m.replacement}<input className={inputClass} value={draft.replacement}
        onChange={event => onChange({ replacement: event.target.value })} /></label>
    </div>}
    {kind === 'template' && <div className="space-y-3">
      <label className="block space-y-1"><span className="block">{m.template}</span>
        <input className={`${inputClass} w-full`} placeholder={m.templateExample}
          value={draft.template} onChange={event => onChange({ template: event.target.value })} /></label>
      <p className="text-muted-foreground">{m.templateHelp}</p>
      {placeholders(draft.template).map(name => <PlaceholderSource key={name} name={name} draft={draft}
        sources={sources} fields={fields} onChange={onChange} />)}
    </div>}
  </li>
}

export function TransformationsRoute() {
  const location = useLocation()
  return <TransformationsPage key={location.key} state={location.state as PreciseState | null} />
}

export function TransformationsPage({ state = null }: { state?: PreciseState | null }) {
  const m = messages.transformations
  const fieldsQuery = useCustomFields()
  const fields = fieldsQuery.data ?? []
  const options = useFieldOptions()
  const [targets, setTargets] = useState<TransformationTarget>(state?.targets ?? { source: 'dataset', query: {} })
  const [entries, setEntries] = useState<Entry[]>(() => state?.operations?.length
    ? state.operations.map(item => item.operation === 'extract' ? item : draftOf(item)) : [emptyOperation()])
  const [applied, setApplied] = useState(false)
  const found = useTargets(targets)

  let operations: TransformationOperation[] | null = null
  let problem: string = m.waiting
  if (entries.some(entry => isDraft(entry) && isUntouched(entry))) problem = m.waiting
  else if (fieldsQuery.data) {
    try { operations = entries.map(entry => isDraft(entry) ? serializeOperation(entry, fields) : entry) }
    catch (cause) { problem = cause instanceof Error ? cause.message : m.waiting }
  }
  const query: DatasetQuery = targets.source === 'dataset' ? targets.query : {}

  return <div className="mx-auto max-w-7xl space-y-5">
    <header className="space-y-1">
      <h1 className="text-2xl font-semibold">{m.title}</h1>
      <p className="text-sm text-muted-foreground">{m.subtitle}</p>
    </header>
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <fieldset disabled={applied} className="min-w-0 space-y-5">
        <legend className="sr-only">{m.title}</legend>
        <Step number={1} title={messages.modify.chooseDocuments}>
          <TargetChoice targets={targets} onChange={setTargets} disabled={applied} />
        </Step>
        <Step number={2} title={m.operations}>
          {fieldsQuery.isError && <p role="alert">{errorMessage(fieldsQuery.error)}</p>}
          <ol className="space-y-4">{entries.map((entry, index) => {
            const remove = entries.length === 1 ? undefined
              : () => setEntries(entries.filter((_, position) => position !== index))
            return isDraft(entry) ? <Change key={index} draft={entry} number={index + 1} fields={fields} options={options}
              onRemove={remove} onChange={patch => setEntries(entries.map((item, position) =>
                position === index && isDraft(item) ? { ...item, ...patch } : item))} />
              : <li key={index} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4 text-sm">
                <p>{fillIn(m.kept, { change: describeOperations([entry], options, fields) })}</p>
                {remove && <Button variant="ghost" onClick={remove}>{m.remove}</Button>}</li>
          })}</ol>
          <Button type="button" variant="outline" onClick={() => setEntries([...entries, emptyOperation()])}>{m.add}</Button>
        </Step>
        {operations && targets.source === 'dataset' && <p className="text-sm"><Link className="text-primary underline"
          to={state?.ruleId === undefined ? '/rules' : `/rules?rule=${state.ruleId}`} state={{ operations, query }}>
          {state?.ruleId === undefined ? messages.modify.automate : m.keepInRule}</Link></p>}
      </fieldset>
      <Outcome targets={targets} operations={operations} found={found} waiting={problem} ruleId={state?.ruleId}
        onApplied={() => setApplied(true)} />
    </div>
  </div>
}

/** Nothing said yet: not a mistake to point out. */
function isUntouched(draft: OperationDraft): boolean {
  switch (draft.operation) {
    case 'set': case 'fill': return draft.value === ''
    case 'replace': return draft.find === ''
    case 'template': return draft.template === ''
    case 'copy': return draft.copySource === ''
    case 'tags_delta': return draft.addTags.length + draft.removeTags.length === 0
    default: return false
  }
}
