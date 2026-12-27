import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { ApiError, extractionApi, NetworkError } from '@/api/client'
import {
  useCorrespondents, useCustomFields, useDocumentTypes, useFilterCapabilities,
  useFilterValidation, useStoragePaths, useTags,
} from '@/api/queries'
import type {
  ExtractionSample, ExtractionTemplate, FilterSet, SearchSpec, Transformation,
} from '@/api/types'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { localizeFilterCapabilities } from '@/i18n/filter-capabilities'
import { formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { FilterBuilder } from '@/pages/explorer/filter-builder'
import { emptyFilterSet, isEmpty } from '@/pages/explorer/filter-builder/model'
import { DryRun } from '@/pages/transformations/dry-run'

import {
  applyExample, buildPattern, conversionKind, emptyDraft, EXAMPLES, isAlwaysFilled, serialize,
  targetKeys, toDraft, withOrigin, type Example, type ExtractionDraft,
} from './model'
import { SampleResults } from './results'

const INPUT = 'mt-1 block w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm'
const CHECK = 'flex items-center gap-2 text-sm'
const TEMPLATES_KEY = ['extraction-templates']

/** Form errors are already translated; API errors still need it. */
function explain(cause: unknown): string {
  return cause instanceof Error && !(cause instanceof ApiError) && !(cause instanceof NetworkError)
    ? cause.message : errorMessage(cause)
}

export function ExtractionPage() {
  const m = messages.extraction
  const t = messages.transformations
  const cache = useQueryClient()
  const templates = useQuery({ queryKey: TEMPLATES_KEY, queryFn: extractionApi.list })
  const fieldsQuery = useCustomFields()
  const fields = fieldsQuery.data ?? []
  const capabilities = localizeFilterCapabilities(useFilterCapabilities().data)
  const tags = useTags()
  const correspondents = useCorrespondents()
  const documentTypes = useDocumentTypes()
  const storagePaths = useStoragePaths()

  const [draft, setDraft] = useState<ExtractionDraft>(emptyDraft)
  const [template, setTemplate] = useState<ExtractionTemplate | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [formError, setFormError] = useState('')
  const [notice, setNotice] = useState('')
  const [scope, setScope] = useState<'ids' | 'dataset'>('ids')
  const [ids, setIds] = useState('')
  const [search, setSearch] = useState('')
  const [searchMode, setSearchMode] = useState<SearchSpec['mode']>('title')
  const [filters, setFilters] = useState<FilterSet>(emptyFilterSet)
  const validation = useFilterValidation(filters, scope === 'dataset' && !isEmpty(filters))
  const [sample, setSample] = useState<{ key: string; result: ExtractionSample } | null>(null)
  const [testError, setTestError] = useState('')
  const [busy, setBusy] = useState(false)

  const kind = draft.fieldKey ? conversionKind(draft.fieldKey, fields) : null
  const specKey = JSON.stringify([draft, template?.id, template?.revision, scope, ids, search, searchMode, filters])

  function fieldLabel(key: string): string {
    return key.startsWith('core:') ? t.coreField(key, key)
      : fields.find((field) => `custom_field:${field.id}` === key)?.name ?? key
  }

  function update(patch: Partial<ExtractionDraft>) {
    setDraft((current) => ({ ...current, ...patch }))
    setFormError('')
    setNotice('')
  }

  function open(entry: ExtractionTemplate | null, copy = false) {
    setTemplate(copy ? null : entry)
    setDraft(entry ? toDraft(entry.operation) : emptyDraft())
    setName(entry && !copy ? entry.name : '')
    setDescription(entry?.description ?? '')
    setFormError('')
    setNotice('')
  }

  function startFrom(example: Example) {
    const next = applyExample(example, m.exampleLabels[example], draft, fields)
    setDraft(next)
    setNotice('')
    setFormError(next.fieldKey ? '' : m.noFieldForExample)
  }

  function writePattern() {
    try {
      update({ pattern: buildPattern(draft, fields) })
    } catch (cause) { setFormError(explain(cause)) }
  }

  function targets(): Transformation['targets'] {
    if (scope === 'ids') {
      const parts = ids.split(',').map((part) => part.trim()).filter(Boolean)
      if (!parts.length) throw new Error(m.enterIds)
      const numbers = parts.map(Number)
      if (parts.some((part) => !/^\d+$/u.test(part)) || numbers.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
        throw new Error(t.enterDocumentIds)
      }
      return { source: 'ids', document_ids: [...new Set(numbers)] }
    }
    if (!search.trim() && isEmpty(filters)) throw new Error(m.enterCriteria)
    if (!isEmpty(filters) && validation.data?.compilable !== true) throw new Error(t.invalidFilters)
    return { source: 'dataset', query: {
      search: search.trim() ? { mode: searchMode, text: search } : null, filters,
    } }
  }

  function build(): Transformation {
    return { targets: targets(), operations: [withOrigin(draft, fields, template)] }
  }

  async function save() {
    setFormError('')
    setNotice('')
    setBusy(true)
    try {
      if (!name.trim()) throw new Error(m.enterName)
      const data = { name: name.trim(), description, operation: serialize(draft, fields) }
      const saved = template ? await extractionApi.update(template.id, template.revision, data)
        : await extractionApi.create(data)
      setTemplate(saved)
      setNotice(m.saved)
      await cache.invalidateQueries({ queryKey: TEMPLATES_KEY })
    } catch (cause) { setFormError(explain(cause)) } finally { setBusy(false) }
  }

  async function remove(entry: ExtractionTemplate) {
    if (!window.confirm(m.confirmRemove)) return
    setFormError('')
    setBusy(true)
    try {
      await extractionApi.remove(entry.id)
      if (template?.id === entry.id) setTemplate(null)
      await cache.invalidateQueries({ queryKey: TEMPLATES_KEY })
    } catch (cause) { setFormError(explain(cause)) } finally { setBusy(false) }
  }

  async function test() {
    setTestError('')
    setBusy(true)
    try {
      const spec = build()
      setSample({ key: specKey, result: await extractionApi.test(spec.targets, serialize(draft, fields)) })
    } catch (cause) {
      setSample(null)
      setTestError(explain(cause))
    } finally { setBusy(false) }
  }

  // The first thing still missing before a preview can be built.
  const problem = (() => {
    try { build(); return '' } catch (cause) { return explain(cause) }
  })()
  const differs = template !== null && (() => {
    try { return !withOrigin(draft, fields, template).origin } catch { return true }
  })()
  const separators = <T extends keyof typeof m.separators>(options: readonly T[]) => options.map((key) =>
    <option key={key} value={key}>{m.separators[key]}</option>)

  return <div className="mx-auto max-w-5xl space-y-6 p-4 sm:p-6">
    <header>
      <h1 className="text-2xl font-semibold">{m.title}</h1>
      <p className="text-sm text-muted-foreground">{m.subtitle}</p>
    </header>

    <section className="space-y-3 rounded-lg border p-4" aria-label={m.templates}>
      <h2 className="font-semibold">{m.templates}</h2>
      {templates.isPending ? <p role="status">{m.loading}</p>
        : templates.isError ? <p role="alert">{errorMessage(templates.error)}</p>
          : templates.data.length === 0 ? <p className="text-sm text-muted-foreground">{m.templatesEmpty}</p>
            : <ul className="space-y-2">{templates.data.map((entry) => <li key={entry.id}
              className={`flex flex-wrap items-center justify-between gap-2 rounded border p-3 ${template?.id === entry.id ? 'border-primary bg-primary/10' : ''}`}>
              <div className="min-w-0">
                <p className="break-words font-medium">{entry.name}
                  <span className="ml-2 text-xs font-normal text-muted-foreground">{m.version.replace('{revision}', String(entry.revision))}</span></p>
                {entry.description && <p className="break-words text-sm">{entry.description}</p>}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={busy} aria-label={`${m.open} ${entry.name}`} onClick={() => open(entry)}>{m.open}</Button>
                <Button size="sm" variant="outline" disabled={busy} aria-label={`${m.duplicate} ${entry.name}`} onClick={() => open(entry, true)}>{m.duplicate}</Button>
                <Button size="sm" variant="outline" disabled={busy} aria-label={`${m.remove} ${entry.name}`} onClick={() => void remove(entry)}>{m.remove}</Button>
              </div>
            </li>)}</ul>}
    </section>

    <section className="space-y-4 rounded-lg border p-4" aria-label={m.whatToRead}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{template ? m.editing.replace('{name}', template.name) : m.newTemplate}</h2>
        {template && <Button size="sm" variant="ghost" onClick={() => open(null)}>{m.startNew}</Button>}
      </div>
      {fieldsQuery.isError && <p role="alert">{errorMessage(fieldsQuery.error)}</p>}
      {!template && <div role="group" aria-label={m.examples} className="flex flex-wrap items-center gap-2 text-sm">
        <span>{m.examples}</span>
        {EXAMPLES.map((example) => <Button key={example} size="sm" variant="outline"
          disabled={!fieldsQuery.isSuccess} onClick={() => startFrom(example)}>{m.exampleNames[example]}</Button>)}
      </div>}
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm">{m.source}
          <select className={INPUT} value={draft.source}
            onChange={(event) => update({ source: event.target.value as ExtractionDraft['source'] })}>
            {(['content', 'title'] as const).map((key) => <option key={key} value={key}>{m.sources[key]}</option>)}
          </select></label>
        <label className="text-sm">{m.field}
          <select className={INPUT} value={draft.fieldKey} onChange={(event) => update({ fieldKey: event.target.value })}>
            <option value="">{t.choose}</option>
            {targetKeys(fields).map((key) => <option key={key} value={key}>{fieldLabel(key)}</option>)}
          </select></label>
      </div>
      {isAlwaysFilled(draft.fieldKey) && !draft.overwrite && <p role="status" className="text-sm">{m.alwaysFilled}</p>}
      {kind !== null && kind !== 'text' && <fieldset className="grid gap-4 rounded border p-3 sm:grid-cols-3">
        <legend className="px-1 text-sm font-medium">{m.format}</legend>
        {kind === 'monetary' && <>
          <label className="text-sm">{m.currency}
            <input className={INPUT} value={draft.currency} maxLength={3}
              onChange={(event) => update({ currency: event.target.value })} /></label>
          <label className="text-sm">{m.decimal}
            <select className={INPUT} value={draft.decimal}
              onChange={(event) => update({ decimal: event.target.value as ExtractionDraft['decimal'] })}>
              {separators(['comma', 'dot'])}</select></label>
        </>}
        {kind !== 'date' && <label className="text-sm">{m.thousands}
          <select className={INPUT} value={draft.thousands}
            onChange={(event) => update({ thousands: event.target.value as ExtractionDraft['thousands'] })}>
            {separators(['none', 'space', 'dot', 'comma', 'apostrophe'])}</select></label>}
        {kind === 'date' && <>
          <label className="text-sm">{m.order}
            <select className={INPUT} value={draft.order}
              onChange={(event) => update({ order: event.target.value as ExtractionDraft['order'] })}>
              {(['dmy', 'mdy', 'ymd', 'my', 'ym'] as const).map((key) =>
                <option key={key} value={key}>{m.orders[key]}</option>)}</select></label>
          <label className="text-sm">{m.monthNames}
            <select className={INPUT} value={draft.monthNames}
              onChange={(event) => update({ monthNames: event.target.value as ExtractionDraft['monthNames'] })}>
              {(['none', 'fr', 'en'] as const).map((key) =>
                <option key={key} value={key === 'none' ? '' : key}>{m.monthLanguages[key]}</option>)}</select></label>
        </>}
      </fieldset>}
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1 text-sm">{m.label}
          <input className={INPUT} value={draft.label} aria-describedby="extraction-label-help"
            onChange={(event) => update({ label: event.target.value })} /></label>
        <Button variant="outline" onClick={writePattern}>{m.build}</Button>
      </div>
      <p id="extraction-label-help" className="text-xs text-muted-foreground">{m.labelHelp}</p>
      <label className="block text-sm">{m.pattern}
        <input className={`${INPUT} font-mono`} value={draft.pattern} maxLength={500} spellCheck={false}
          autoComplete="off" aria-describedby="extraction-pattern-help"
          onChange={(event) => update({ pattern: event.target.value })} /></label>
      <p id="extraction-pattern-help" className="text-xs text-muted-foreground">{m.patternHelp}</p>
      <label className={CHECK}><input type="checkbox" checked={draft.overwrite}
        onChange={(event) => update({ overwrite: event.target.checked })} />{m.overwrite}</label>
      <details>
        <summary className="cursor-pointer text-sm font-medium">{m.advanced}</summary>
        <div className="mt-2 space-y-2">
          <label className={CHECK}><input type="checkbox" checked={draft.ignoreCase}
            onChange={(event) => update({ ignoreCase: event.target.checked })} />{m.ignoreCase}</label>
          <label className={CHECK}><input type="checkbox" checked={draft.acceptIdentical}
            onChange={(event) => update({ acceptIdentical: event.target.checked })} />{m.acceptIdentical}</label>
          <label className={CHECK}>{m.group}<input type="number" min={1} max={20} value={draft.group}
            className="w-20 rounded-md border border-input bg-background px-2 py-1"
            onChange={(event) => update({ group: Math.min(20, Math.max(1, Math.trunc(Number(event.target.value)) || 1)) })} /></label>
        </div>
      </details>
      <div className="grid gap-4 border-t pt-4 sm:grid-cols-2">
        <label className="text-sm">{m.name}
          <input className={INPUT} value={name} maxLength={255} onChange={(event) => setName(event.target.value)} /></label>
        <label className="text-sm">{m.description}
          <input className={INPUT} value={description} maxLength={1000}
            onChange={(event) => setDescription(event.target.value)} /></label>
      </div>
      {differs && <p role="status" className="text-sm">{m.unsaved}</p>}
      {formError && <p role="alert" className="text-sm text-destructive">{formError}</p>}
      {notice && <p role="status" className="text-sm">{notice}</p>}
      <Button variant="outline" disabled={busy} onClick={() => void save()}>
        {template ? m.saveChanges.replace('{revision}', String(template.revision + 1)) : m.save}</Button>
    </section>

    <section className="space-y-3 rounded-lg border p-4" aria-label={m.documents}>
      <h2 className="font-semibold">{m.documents}</h2>
      <div className="flex flex-wrap gap-4">
        {(['ids', 'dataset'] as const).map((key) => <label key={key} className={CHECK}>
          <input type="radio" name="extraction-scope" checked={scope === key} onChange={() => setScope(key)} />
          {key === 'ids' ? m.ids : m.search}</label>)}
      </div>
      {scope === 'ids' ? <label className="block text-sm">{t.ids}
        <input className={INPUT} value={ids} onChange={(event) => setIds(event.target.value)} /></label>
        : <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <label className="text-sm">{t.search}
              <select className={INPUT} value={searchMode}
                onChange={(event) => setSearchMode(event.target.value as SearchSpec['mode'])}>
                {(['title', 'content', 'advanced'] as const).map((mode) =>
                  <option key={mode} value={mode}>{t.searchModes[mode]}</option>)}</select></label>
            <label className="min-w-0 flex-1 text-sm">{t.searchText}
              <input className={INPUT} value={search} onChange={(event) => setSearch(event.target.value)} /></label>
          </div>
          <FilterBuilder filters={filters} onChange={setFilters}
            fields={capabilities?.fields ?? []} grouping={capabilities?.grouping}
            issues={validation.data?.issues ?? []}
            referenceOptions={{ tag: tags.data ?? [], correspondent: correspondents.data ?? [],
              document_type: documentTypes.data ?? [], storage_path: storagePaths.data ?? [] }} />
        </div>}
      <Button disabled={busy} onClick={() => void test()}>{busy ? m.testing : m.test}</Button>
      <p className="text-sm text-muted-foreground">{m.testHelp}</p>
      {testError && <p role="alert" className="text-sm text-destructive">{testError}</p>}
      {sample && <section aria-label={m.results} className="space-y-3">
        <p role="status" className="text-sm">{sample.key !== specKey ? m.testOutdated
          : sample.result.items.length === 0 ? m.noDocuments
            : m.tested.replace('{count}', formatNumber(sample.result.items.length))
              .replace('{total}', formatNumber(sample.result.total))}</p>
        {sample.key === specKey && <SampleResults items={sample.result.items} />}
      </section>}
    </section>

    <section aria-label={m.apply} className="space-y-3">
      <h2 className="font-semibold">{m.apply}</h2>
      {problem ? <p role="status" className="rounded-lg border p-4 text-sm text-muted-foreground">{problem}</p>
        : <DryRun key={specKey} build={build} />}
    </section>
  </div>
}

