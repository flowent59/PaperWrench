import { useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation } from 'react-router'

import { ApiError, filtersApi, NetworkError, transformationsApi } from '@/api/client'
import {
  useCorrespondents, useCustomFields, useDocumentTypes, useFilterCapabilities,
  useFilterValidation, useStoragePaths, useTags,
} from '@/api/queries'
import type { CustomFieldDefinition, TemplateDateFormat, EvaluationResult, FilterSet, SavedRule, SearchSpec, Normalization, TransformationOperation, TransformationTarget } from '@/api/types'
import { Button } from '@/components/ui/button'
import { messages } from '@/i18n/messages'
import { errorMessage, issueMessage } from '@/i18n/errors'
import { localizeFilterCapabilities } from '@/i18n/filter-capabilities'
import { FilterBuilder } from '@/pages/explorer/filter-builder'
import { emptyFilterSet, isEmpty } from '@/pages/explorer/filter-builder/model'

import {
  copyType, DATE_FORMATS, dateExample, draftOf, emptyOperation, fillStates, isDateSource, placeholders, serializeTransformation,
  type OperationDraft, type OperationKind,
} from './model'
import { DryRun } from './dry-run'
import { SaveRule } from './save-rule'
import { valueText } from './value'

const INPUT = 'h-9 rounded-md border border-input bg-background px-2 text-sm'
const TARGET_CORE = [
  ['core:title', 'Title'], ['core:correspondent', 'Correspondent ID'],
  ['core:document_type', 'Document type ID'], ['core:storage_path', 'Storage path ID'],
  ['core:tags', 'Tag IDs'], ['core:created', 'Created date'],
  ['core:archive_serial_number', 'Archive serial number'],
] as const
const SOURCE_CORE = [
  ['core:title', 'Title'], ['core:created', 'Created date'],
  ['core:added', 'Added date'], ['core:modified', 'Modified date'],
  ['core:archive_serial_number', 'Archive serial number'],
  ['core:correspondent', 'Correspondent'], ['core:document_type', 'Document type'],
  ['core:storage_path', 'Storage path'],
] as const
const EDITABLE = new Set(['string', 'longtext', 'monetary', 'select', 'date', 'boolean', 'integer'])
const STEPS = ['selection', 'changes', 'review', 'preview'] as const

/** The field behind one `{placeholder}`, and how it is written. */
function PlaceholderSource({ name, draft, sources, fields, onChange }: {
  name: string
  draft: OperationDraft
  sources: (readonly [string, string])[]
  fields: CustomFieldDefinition[]
  onChange: (patch: Partial<OperationDraft>) => void
}) {
  const m = messages.transformations
  const source = draft.bindings[name] ?? ''
  const options = draft.options[name] ?? { dateFormat: 'YYYY-MM-DD' as const }
  const set = (patch: Partial<typeof options>) =>
    onChange({ options: { ...draft.options, [name]: { ...options, ...patch } } })
  return <fieldset className="flex flex-wrap items-center gap-3 rounded-md border p-2">
    <legend className="px-1 font-mono">{`{${name}}`}</legend>
    <label>{m.templateSource}<select className={`${INPUT} ml-2`} value={source} aria-label={`{${name}}`}
      onChange={(event) => onChange({ bindings: { ...draft.bindings, [name]: event.target.value } })}>
      <option value="">{m.choose}</option>
      {sources.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>
    {isDateSource(source, fields) && <label>{m.dateFormat}<select className={`${INPUT} ml-2`}
      value={options.dateFormat}
      onChange={(event) => set({ dateFormat: event.target.value as TemplateDateFormat })}>
      {DATE_FORMATS.map((format) => <option key={format} value={format}>{dateExample(format)}</option>)}
    </select></label>}
    <label className="flex items-center gap-2"><input type="checkbox" checked={options.fallback !== undefined}
      onChange={(event) => set({ fallback: event.target.checked ? '' : undefined })} />{m.useFallback}</label>
    {options.fallback !== undefined && <label>{m.fallback}<input className={`${INPUT} ml-2`} maxLength={255}
      value={options.fallback} onChange={(event) => set({ fallback: event.target.value })} /></label>}
  </fieldset>
}

export function TransformationsRoute() {
  const location = useLocation()
  const state = location.state as
    { targets?: TransformationTarget; operations?: TransformationOperation[]; rule?: SavedRule } | null
  return <TransformationsPage key={location.key} initialTargets={state?.targets}
    initialOperations={state?.operations} rule={state?.rule} />
}

export function TransformationsPage({ initialTargets, initialOperations, rule }: {
  initialTargets?: TransformationTarget | undefined
  initialOperations?: TransformationOperation[] | undefined
  /** The saved rule this setup comes from. */
  rule?: SavedRule | undefined
}) {
  const m = messages.transformations
  const fieldsQuery = useCustomFields()
  const fields = fieldsQuery.data ?? []
  const capabilities = useFilterCapabilities()
  const localizedCapabilities = localizeFilterCapabilities(capabilities.data)
  const tags = useTags()
  const correspondents = useCorrespondents()
  const documentTypes = useDocumentTypes()
  const storagePaths = useStoragePaths()
  const initialQuery = initialTargets?.source === 'dataset' ? initialTargets.query : null
  const [source, setSource] = useState<'ids' | 'dataset'>(initialTargets?.source ?? 'ids')
  const [ids, setIds] = useState(initialTargets?.source === 'ids' ? initialTargets.document_ids.join(', ') : '')
  const [documentId, setDocumentId] = useState('')
  const [search, setSearch] = useState(initialQuery?.search?.text ?? '')
  const [searchMode, setSearchMode] = useState<'title' | 'content' | 'advanced'>(initialQuery?.search?.mode ?? 'title')
  const [filters, setFilters] = useState<FilterSet>(initialQuery?.filters ?? emptyFilterSet)
  const [ordering, setOrdering] = useState(initialQuery?.ordering ?? '')
  const validation = useFilterValidation(filters, source === 'dataset' && !isEmpty(filters))
  const [drafts, setDrafts] = useState<OperationDraft[]>(
    () => initialOperations?.map(draftOf) ?? [emptyOperation()])
  const [result, setResult] = useState<EvaluationResult | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [step, setStep] = useState(0)
  const [visitedPreview, setVisitedPreview] = useState(false)
  const [lastPreviewSpec, setLastPreviewSpec] = useState('')
  const [previewInvalidated, setPreviewInvalidated] = useState(false)
  const [stepError, setStepError] = useState('')
  const stepHeading = useRef<HTMLParagraphElement>(null)
  const searchSpec: SearchSpec | null = search.trim() ? { mode: searchMode, text: search } : null
  const countQuery = useQuery({
    queryKey: ['transformation-selection-count', filters, searchSpec],
    queryFn: () => filtersApi.count(filters, searchSpec),
    enabled: source === 'dataset' && (isEmpty(filters) || validation.data?.compilable === true),
    staleTime: 30_000,
    retry: false,
  })
  const selectedIds = ids.split(',').map((part) => part.trim()).filter(Boolean)
  const explicitValid = selectedIds.length > 0 && selectedIds.every((id) => /^\d+$/u.test(id) && Number(id) > 0)
  const specKey = JSON.stringify([source, ids, search, searchMode, filters, ordering, drafts, fields])

  function goTo(next: number) {
    setStepError('')
    setStep(next)
    window.requestAnimationFrame(() => stepHeading.current?.focus())
    if (next === 3) {
      setPreviewInvalidated(visitedPreview && lastPreviewSpec !== specKey)
      setLastPreviewSpec(specKey)
      setVisitedPreview(true)
    }
  }

  async function continueFlow() {
    setStepError('')
    if (step === 0) {
      if (source === 'ids' && !explicitValid) { setStepError(m.validSelection); return }
      if (source === 'dataset' && !isEmpty(filters) && validation.data?.compilable !== true) {
        setStepError(m.invalidFilters); return
      }
    }
    if (step === 1) {
      try {
        const transformation = buildTransformation()
        setBusy(true)
        const verdict = await transformationsApi.validate(transformation)
        if (!verdict.valid) { setStepError(verdict.issues.map(issueMessage).join('; ')); return }
      } catch (cause) {
        setStepError(cause instanceof Error ? cause.message : m.unknownError)
        return
      } finally { setBusy(false) }
    }
    goTo(step + 1)
  }

  const customOptions = fields.filter((field) => EDITABLE.has(field.data_type))
    .map((field) => [`custom_field:${field.id}`, field.name] as const)
  const targets = [...TARGET_CORE.map(([key, label]) =>
    [key, m.coreField(key, label)] as const), ...customOptions]
  const sources = [...SOURCE_CORE.map(([key, label]) =>
    [key, m.coreField(key, label)] as const), ...customOptions]
  const fieldNames = [...new Set(drafts.map((draft) =>
    targets.find(([key]) => key === draft.fieldKey)?.[1] ?? draft.fieldKey))]

  function update(index: number, patch: Partial<OperationDraft>) {
    setDrafts((current) => current.map((draft, position) =>
      position === index ? { ...draft, ...patch } : draft))
    setResult(null)
  }

  function buildTransformation() {
    if (source === 'dataset' && !isEmpty(filters) && validation.data?.compilable !== true) {
      throw new Error(m.invalidFilters)
    }
    return serializeTransformation(source, ids, searchSpec, filters, drafts, fields, ordering)
  }

  async function evaluate() {
    setError('')
    setResult(null)
    try {
      const transformation = buildTransformation()
      setBusy(true)
      const validationResult = await transformationsApi.validate(transformation)
      if (!validationResult.valid) {
        throw new Error(validationResult.issues.map((issue) => issueMessage(issue)).join('; '))
      }
      const id = Number(documentId || (source === 'ids' ? ids.split(',')[0] : ''))
      if (!Number.isSafeInteger(id) || id <= 0) throw new Error(m.documentIdRequired)
      setResult(await transformationsApi.evaluate(id, transformation))
    } catch (cause) {
      setError(cause instanceof Error && !(cause instanceof ApiError) && !(cause instanceof NetworkError)
        ? cause.message
        : errorMessage(cause, m.unknownError))
    } finally {
      setBusy(false)
    }
  }

  return <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
    <header>
      <h1 className="text-2xl font-semibold">{m.title}</h1>
      <p className="text-sm text-muted-foreground">{m.subtitle}</p>
    </header>
    <nav aria-label={m.steps} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {STEPS.map((name, index) => <button type="button" key={name}
        aria-current={step === index ? 'step' : undefined}
        disabled={index > step}
        onClick={() => goTo(index)}
        className={`rounded-lg border p-3 text-left text-sm focus-visible:outline-2 focus-visible:outline-primary ${step === index ? 'border-primary bg-primary/10 font-semibold' : ''}`}>
        <span className="block text-xs text-muted-foreground">{m.step} {index + 1}</span>{m.stepNames[name]}
      </button>)}
    </nav>
    <p ref={stepHeading} tabIndex={-1} className="sr-only">
      {m.step} {step + 1}: {m.stepNames[STEPS[step]!]}
    </p>
    <p role="status" className="text-sm text-muted-foreground">{m.stepHelp[STEPS[step]!]}</p>
    <section hidden={step !== 0} className="space-y-3 rounded-lg border p-4" aria-label={m.targets}>
      <h2 className="font-semibold">{m.targets}</h2>
      <label className="flex items-center gap-2"><input type="radio" name="target-source"
        checked={source === 'ids'} onChange={() => setSource('ids')} />{m.explicitIds}</label>
      <label className="flex items-center gap-2"><input type="radio" name="target-source"
        checked={source === 'dataset'} onChange={() => setSource('dataset')} />{m.dataset}</label>
      {source === 'ids' ? <label className="block text-sm">{m.ids}
        <input className={`${INPUT} mt-1 block w-full max-w-md`} value={ids} onChange={(event) => setIds(event.target.value)} />
      </label> : <div className="space-y-3">
        <label className="block text-sm">{m.search}
          <select className={`${INPUT} ml-2`} value={searchMode}
            onChange={(event) => setSearchMode(event.target.value as typeof searchMode)}>
            {(['title', 'content', 'advanced'] as const).map((mode) =>
              <option key={mode} value={mode}>{m.searchModes[mode]}</option>)}
          </select>
          <input aria-label={m.searchText} className={`${INPUT} ml-2`} value={search}
            onChange={(event) => setSearch(event.target.value)} />
        </label>
        <label className="block text-sm">{messages.preview.ordering}
          <select className={`${INPUT} ml-2`} value={ordering}
            onChange={(event) => setOrdering(event.target.value)}>
            <option value="">{messages.preview.defaultOrdering}</option>
            {['title', 'created', 'modified', 'added', 'archive_serial_number', 'correspondent', 'document_type',
              ...fields.filter((field) => ['string', 'longtext', 'monetary', 'date'].includes(field.data_type))
                .map((field) => `custom_field_${field.id}`)].flatMap((key) => [key, `-${key}`]).map((key) =>
              <option key={key} value={key}>{key}</option>)}
          </select>
        </label>
        <details open={!isEmpty(filters)}>
          <summary className="cursor-pointer text-sm font-medium">{messages.filters.title}</summary>
          <FilterBuilder filters={filters} onChange={setFilters}
            fields={localizedCapabilities?.fields ?? []} grouping={localizedCapabilities?.grouping}
            issues={validation.data?.issues ?? []}
            referenceOptions={{ tag: tags.data ?? [], correspondent: correspondents.data ?? [],
              document_type: documentTypes.data ?? [], storage_path: storagePaths.data ?? [] }} />
        </details>
      </div>}
      <p role="status" className="rounded-md bg-muted p-3 text-sm">
        {source === 'ids' ? `${m.selectedIds}: ${explicitValid ? selectedIds.length : '—'}`
          : countQuery.isPending ? m.counting
            : countQuery.isError ? `${m.countUnavailable} ${errorMessage(countQuery.error)}`
              : `${m.matchingDocuments}: ${countQuery.data?.count ?? 0}`}
      </p>
    </section>
    <section hidden={step !== 1} className="space-y-3" aria-label={m.operations}>
      <h2 className="font-semibold">{m.operations}</h2>
      {drafts.map((draft, index) => {
        const definition = draft.fieldKey.startsWith('custom_field:')
          ? fields.find((field) => `custom_field:${field.id}` === draft.fieldKey) : undefined
        const canReplace = draft.fieldKey === 'core:title' ||
          definition?.data_type === 'string' || definition?.data_type === 'longtext'
        const canTemplate = canReplace
        const states = fillStates(draft.fieldKey, fields)
        const copySources = targets.filter(([key]) => key !== draft.fieldKey
          && copyType(key, fields) === copyType(draft.fieldKey, fields))
        const referenceOptions = draft.fieldKey === 'core:correspondent' ? correspondents.data
          : draft.fieldKey === 'core:document_type' ? documentTypes.data
            : draft.fieldKey === 'core:storage_path' ? storagePaths.data : undefined
        return <div key={index} className="space-y-3 rounded-lg border p-4">
          <div className="flex flex-wrap gap-2">
            <select aria-label={`${m.operation} ${index + 1}`} className={INPUT} value={draft.operation}
              onChange={(event) => {
                const operation = event.target.value as OperationKind
                update(index, {
                  operation,
                  ...(operation === 'tags_delta' ? { fieldKey: 'core:tags' } : {}),
                  ...(operation === 'fill' ? { when: states } : {}),
                })
              }}>
              {(['set', 'clear', 'replace', 'template', 'tags_delta', 'normalize', 'copy', 'fill'] as const).map((kind) =>
                <option key={kind} value={kind}>{m.actionNames[kind]}</option>)}
            </select>
            <select aria-label={`${m.field} ${index + 1}`} className={INPUT} value={draft.fieldKey}
              disabled={draft.operation === 'tags_delta'}
              onChange={(event) => update(index, {
                fieldKey: event.target.value, copySource: '',
                when: fillStates(event.target.value, fields),
              })}>
              {targets.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
            <Button type="button" variant="outline" disabled={drafts.length === 1}
              onClick={() => setDrafts((current) => current.filter((_, position) => position !== index))}>
              {m.remove}
            </Button>
          </div>
          {(draft.operation === 'set' || draft.operation === 'fill') && <label className="block text-sm">{m.value}
            {referenceOptions?.length ? <select className={`${INPUT} ml-2`} value={draft.value}
              onChange={(event) => update(index, { value: event.target.value })}>
              <option value="">{m.choose}</option>
              {referenceOptions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select> : definition?.data_type === 'boolean' ? <select className={`${INPUT} ml-2`}
              value={draft.value} onChange={(event) => update(index, { value: event.target.value })}>
              <option value="">{m.choose}</option><option value="true">{m.yes}</option>
              <option value="false">{m.no}</option></select>
              : definition?.data_type === 'select' ? <select className={`${INPUT} ml-2`}
                value={draft.value} onChange={(event) => update(index, { value: event.target.value })}>
                <option value="">{m.choose}</option>
                {(Array.isArray(definition.extra_data.select_options)
                  ? definition.extra_data.select_options : []).map((option) => {
                  const item = option as { id: string; label: string }
                  return <option key={item.id} value={item.id}>{item.label}</option>
                })}</select>
                : <input className={`${INPUT} ml-2`} value={draft.value}
                  type={definition?.data_type === 'date' || draft.fieldKey === 'core:created' ? 'date' : 'text'}
                  onChange={(event) => update(index, { value: event.target.value })} />}
          </label>}
          {draft.operation === 'fill' && <fieldset className="space-y-1 text-sm">
            <legend>{m.fillWhen}</legend>
            {states.length === 0 && <p role="alert">{m.noMissingStates}</p>}
            {states.map((state) => <label key={state} className="flex items-center gap-2">
              <input type="checkbox" checked={draft.when.includes(state)} onChange={(event) =>
                update(index, { when: event.target.checked
                  ? [...draft.when, state] : draft.when.filter((value) => value !== state) })} />
              {m.missingStates[state]}
            </label>)}
          </fieldset>}
          {draft.operation === 'tags_delta' && <div className="grid gap-2 sm:grid-cols-2">
            {(['addTags', 'removeTags'] as const).map((key) => <label key={key} className="block text-sm">
              {m[key]}
              <select multiple className="block w-full rounded border bg-background p-2" value={draft[key].map(String)}
                onChange={(event) => update(index, { [key]: Array.from(event.target.selectedOptions,
                  (option) => Number(option.value)) })}>
                {tags.data?.map((tag) => <option key={tag.id} value={tag.id}>{tag.name}</option>)}
              </select>
            </label>)}
          </div>}
          {draft.operation === 'normalize' && <label className="block text-sm">
            {m.normalization}<select className={`${INPUT} ml-2`} value={draft.normalize}
              onChange={(event) => update(index, { normalize: event.target.value as Normalization })}>
              {(['trim', 'spaces', 'lower', 'upper', 'casefold'] as const).map((mode) =>
                <option key={mode} value={mode}>{m.normalizationModes[mode]}</option>)}
            </select>
            {!canReplace && <span role="alert" className="block">{m.textOnly}</span>}
          </label>}
          {draft.operation === 'copy' && <label className="block text-sm">
            {m.chooseSource}<select className={`${INPUT} ml-2`} value={draft.copySource}
              onChange={(event) => update(index, { copySource: event.target.value })}>
              <option value="">{m.choose}</option>
              {copySources.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>}
          {draft.operation === 'clear' && draft.fieldKey.startsWith('custom_field:') &&
            <label className="block text-sm">{m.clearState}<select className={`${INPUT} ml-2`}
              value={draft.clearState}
              onChange={(event) => update(index, { clearState: event.target.value as 'absent' | 'null' })}>
              <option value="absent">{m.clearAbsent}</option><option value="null">{m.clearNull}</option>
            </select></label>}
          {draft.operation === 'replace' && <div className="flex flex-wrap gap-3 text-sm">
            {!canReplace && <p role="alert">{m.textOnly}</p>}
            <label>{m.find}<input className={`${INPUT} ml-2`} value={draft.find}
              onChange={(event) => update(index, { find: event.target.value })} /></label>
            <label>{m.replacement}<input className={`${INPUT} ml-2`} value={draft.replacement}
              onChange={(event) => update(index, { replacement: event.target.value })} /></label>
          </div>}
          {draft.operation === 'template' && <div className="space-y-2 text-sm">
            {!canTemplate && <p role="alert">{m.textOnly}</p>}
            <label className="block">{m.template}<input className={`${INPUT} ml-2 w-full max-w-xl`}
              placeholder={m.templateExample}
              value={draft.template} onChange={(event) => update(index, { template: event.target.value })} /></label>
            <p className="text-muted-foreground">{m.templateHelp}</p>
            {placeholders(draft.template).map((name) => <PlaceholderSource key={name} name={name} draft={draft}
              sources={sources} fields={fields} onChange={(patch) => update(index, patch)} />)}
          </div>}
        </div>
      })}
      <Button type="button" variant="outline" onClick={() => setDrafts((current) =>
        [...current, emptyOperation()])}>{m.add}</Button>
    </section>
    <section hidden={step !== 2} className="space-y-4 rounded-lg border p-4" aria-label={m.review}>
      <h2 className="font-semibold">{m.review}</h2>
      <dl className="grid gap-3 sm:grid-cols-2">
        <div><dt className="text-sm text-muted-foreground">{m.targets}</dt><dd>{source === 'ids'
          ? `${selectedIds.length} ${m.selectedIds}` : `${countQuery.data?.count ?? '—'} ${m.matchingDocuments}`}</dd></div>
        <div><dt className="text-sm text-muted-foreground">{m.fieldsToChange}</dt><dd>{fieldNames.join(', ')}</dd></div>
      </dl>
      <p className="text-sm text-muted-foreground">{m.reviewHelp}</p>
    </section>
    <section hidden={step !== 2} className="space-y-3 rounded-lg border p-4">
      <h2 className="font-semibold">{m.evaluate}</h2>
      <p className="text-sm text-muted-foreground">{m.oneDocument}</p>
      <label className="text-sm">{m.documentId}<input className={`${INPUT} ml-2`} value={documentId}
        onChange={(event) => setDocumentId(event.target.value)} /></label>
      <Button type="button" disabled={busy} onClick={evaluate}>{busy ? m.evaluating : m.evaluate}</Button>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {result && <div className="space-y-2" aria-label={m.results}>
        {result.changes.map((change, index) => <div key={index} className="rounded border p-3 text-sm">
          <strong>{change.field.source === 'core' ? change.field.name : change.field.display_name}</strong>
          <span className="ml-2">{messages.preview.statuses[change.status]}</span>
          {change.issue ? <p role="alert">{issueMessage(change.issue)}</p>
            : <p>{m.before}: {valueText(change.before)} → {m.intended}: {valueText(change.intended)}</p>}
        </div>)}
      </div>}
    </section>
    <div hidden={step !== 2}>
      <SaveRule rule={rule} build={(forCollection) => forCollection
        ? serializeTransformation('ids', '1', null, emptyFilterSet(), drafts, fields, '')
        : buildTransformation()} />
    </div>
    {visitedPreview && <div hidden={step !== 3}>
      {previewInvalidated && <p role="status" className="mb-3 rounded-md border border-primary p-3 text-sm">
        {m.previewInvalidated}</p>}
      <DryRun key={specKey}
        build={buildTransformation} onPreviewCreated={() => setPreviewInvalidated(false)} />
    </div>}
    {stepError && <p role="alert" className="text-sm text-destructive">{stepError}</p>}
    <div className="flex flex-wrap justify-between gap-3">
      {step > 0 ? <Button variant="outline" onClick={() => goTo(step - 1)}>{m.back}</Button> : <span />}
      {step < 3 && <Button disabled={busy} onClick={() => void continueFlow()}>{m.continue}</Button>}
    </div>
  </div>
}
