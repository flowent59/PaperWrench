import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { ApiError, extractionApi, NetworkError } from '@/api/client'
import { useCustomFields } from '@/api/queries'
import type { ExtractionSample, ExtractionTemplate, TransformationTarget } from '@/api/types'
import { keyLabel } from '@/components/scans/values'
import { Button } from '@/components/ui/button'
import { Step } from '@/components/ui/choice'
import { errorMessage } from '@/i18n/errors'
import { formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { Outcome, TargetChoice, useTargets } from '@/pages/modify/outcome'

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
  const [draft, setDraft] = useState<ExtractionDraft>(emptyDraft)
  const [template, setTemplate] = useState<ExtractionTemplate | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [formError, setFormError] = useState('')
  const [notice, setNotice] = useState('')
  const [targets, setTargets] = useState<TransformationTarget>({ source: 'dataset', query: {} })
  const found = useTargets(targets)
  const [sample, setSample] = useState<{ key: string; result: ExtractionSample } | null>(null)
  const [testError, setTestError] = useState('')
  const [busy, setBusy] = useState(false)

  const kind = draft.fieldKey ? conversionKind(draft.fieldKey, fields) : null
  const specKey = JSON.stringify([draft, template?.id, template?.revision, targets])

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
      setSample({ key: specKey, result: await extractionApi.test(targets, serialize(draft, fields)) })
    } catch (cause) {
      setSample(null)
      setTestError(explain(cause))
    } finally { setBusy(false) }
  }

  // The first thing still missing before anything can be filled.
  const { operation, problem } = (() => {
    try { return { operation: withOrigin(draft, fields, template), problem: '' } }
    catch (cause) { return { operation: null, problem: explain(cause) } }
  })()
  const differs = template !== null && !operation?.origin
  const separators = <T extends keyof typeof m.separators>(options: readonly T[]) => options.map((key) =>
    <option key={key} value={key}>{m.separators[key]}</option>)

  return <div className="mx-auto max-w-7xl space-y-6">
    <header>
      <h1 className="text-2xl font-semibold">{m.title}</h1>
      <p className="text-sm text-muted-foreground">{m.subtitle}</p>
    </header>

    <section className="space-y-3 rounded-lg border bg-card p-4 shadow-sm sm:p-5" aria-label={m.templates}>
      <h2 className="text-lg font-semibold">{m.templates}</h2>
      {templates.isPending ? <p role="status">{m.loading}</p>
        : templates.isError ? <p role="alert">{errorMessage(templates.error)}</p>
          : templates.data.length === 0 ? <p className="text-sm text-muted-foreground">{m.templatesEmpty}</p>
            : <ul className="space-y-2">{templates.data.map((entry) => <li key={entry.id}
              className={`flex flex-wrap items-center justify-between gap-2 rounded border p-3 ${template?.id === entry.id ? 'border-primary bg-primary/10' : ''}`}>
              <div className="min-w-0">
                <p className="break-words font-medium">{entry.name}</p>
                {entry.description && <p className="break-words text-sm">{entry.description}</p>}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={busy} aria-label={`${m.open} ${entry.name}`} onClick={() => open(entry)}>{m.open}</Button>
                <Button size="sm" variant="outline" disabled={busy} aria-label={`${m.duplicate} ${entry.name}`} onClick={() => open(entry, true)}>{m.duplicate}</Button>
                <Button size="sm" variant="outline" disabled={busy} aria-label={`${m.remove} ${entry.name}`} onClick={() => void remove(entry)}>{m.remove}</Button>
              </div>
            </li>)}</ul>}
    </section>

    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]"><div className="min-w-0 space-y-5">
    <Step number={1} title={m.whatToRead}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{template ? m.editing.replace('{name}', template.name) : m.newTemplate}</h3>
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
            {targetKeys(fields).map((key) => <option key={key} value={key}>{keyLabel(key, fields)}</option>)}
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
      <label className={CHECK}><input type="checkbox" checked={draft.overwrite}
        onChange={(event) => update({ overwrite: event.target.checked })} />{m.overwrite}</label>
      <details>
        <summary className="cursor-pointer text-sm font-medium">{m.advanced}</summary>
        <div className="mt-2 space-y-2">
          <label className="block text-sm">{m.pattern}
            <input className={`${INPUT} font-mono`} value={draft.pattern} maxLength={500} spellCheck={false}
              autoComplete="off" aria-describedby="extraction-pattern-help"
              onChange={(event) => update({ pattern: event.target.value })} /></label>
          <p id="extraction-pattern-help" className="text-xs text-muted-foreground">{m.patternHelp}</p>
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
        {template ? m.saveChanges : m.save}</Button>
    </Step>

    <Step number={2} title={messages.modify.chooseDocuments}>
      <TargetChoice targets={targets} onChange={setTargets} />
      <Button variant="outline" disabled={busy || !operation || !found.ready} onClick={() => void test()}>{busy ? m.testing : m.test}</Button>
      <p className="text-sm text-muted-foreground">{m.testHelp}</p>
      {testError && <p role="alert" className="text-sm text-destructive">{testError}</p>}
      {sample && <section aria-label={m.results} className="space-y-3">
        <p role="status" className="text-sm">{sample.key !== specKey ? m.testOutdated
          : sample.result.items.length === 0 ? m.noDocuments
            : m.tested.replace('{count}', formatNumber(sample.result.items.length))
              .replace('{total}', formatNumber(sample.result.total))}</p>
        {sample.key === specKey && <SampleResults items={sample.result.items} />}
      </section>}
    </Step>
    </div>
    <Outcome targets={targets} operations={operation && [operation]} found={found} waiting={problem} />
    </div>
  </div>
}
