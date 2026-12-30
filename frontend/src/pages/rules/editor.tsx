/** Three questions, then a trial on real documents before anything runs on its own. */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'
import { Link } from 'react-router'

import { ApiError, collectionsApi, previewsApi, rulesApi, schedulesApi } from '@/api/client'
import { useCustomFields, useDocuments } from '@/api/queries'
import type {
  DatasetQuery, ExtractOperation, RuleCreatedPreview, RuleSchedule, SavedRule, SavedRuleDefinition, TransformationOperation,
} from '@/api/types'
import { ChangeList } from '@/components/change/rows'
import { DocumentPicker } from '@/components/document-picker'
import { describeQuery, isEverything } from '@/components/document-picker/model'
import { useFieldOptions } from '@/components/scans/fields'
import { inputClass } from '@/components/scans/styles'
import { useScopeReady } from '@/components/scans/use-scope-ready'
import { Button, buttonVariants } from '@/components/ui/button'
import { Choice, Step } from '@/components/ui/choice'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber, labelled } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { emptyFilterSet, isEmpty } from '@/pages/explorer/filter-builder/model'
import { ActionChoice, ActionForm, questionFor } from '@/pages/modify/form'
import {
  ACTIONS, describeOperations, draftFrom, emptyDraft, onlyComplete, operationsFor, type ActionDraft,
} from '@/pages/modify/model'
import { defaultRecurrence, recurrenceText } from '@/pages/schedules/recurrence'

import { WhenChoice } from './when'

/** What another page already knows of the automation to create. */
export interface Preset { operations: TransformationOperation[]; query?: DatasetQuery }

const REPEATABLE = ACTIONS.filter(action => action !== 'sheet')
const NAME_LENGTH = 200

function Trial({ rule, preview, busy, autonomousAvailable, wasAutonomous, onActivate, onCancel }: {
  rule: SavedRule; preview: RuleCreatedPreview; busy: boolean; autonomousAvailable: boolean; wasAutonomous: boolean
  onActivate: (autonomous: boolean) => void; onCancel: () => void
}) {
  const m = messages.automate
  const options = useFieldOptions()
  const fields = useCustomFields().data ?? []
  const [autonomous, setAutonomous] = React.useState(wasAutonomous)
  const blocked = preview.errors > 0
  const rows = useQuery({ queryKey: ['preview', preview.id, 1, blocked ? 'error' : 'change'],
    queryFn: () => previewsApi.page(preview.id, 1, blocked ? 'error' : 'change'),
    enabled: blocked || preview.changed > 0, retry: false, gcTime: 0 })
  const total = rows.data?.total ?? 0
  const shown = rows.data?.items.slice(0, 6) ?? []
  return <div role="group" aria-label={m.trialTitle} className="space-y-3 rounded-lg border border-primary bg-background p-4">
    <p className="font-semibold">{blocked ? m.blocked(preview.errors, formatNumber(preview.errors))
      : preview.changed > 0 ? m.trial(preview.changed, formatNumber(preview.changed)) : m.trialNone}</p>
    {shown.length > 0 && <ChangeList rows={shown} options={options} fields={fields} />}
    {total > shown.length && <p className="text-sm text-muted-foreground">
      {messages.picker.more(total - shown.length, formatNumber(total - shown.length))}</p>}
    {rows.isError && <p role="alert">{errorMessage(rows.error)}</p>}
    {!blocked && <>
      <p className="text-sm">{m.consent}</p>
      {autonomousAvailable ? <label className="flex items-center gap-3 text-sm">
        <input type="checkbox" className="h-5 w-5" checked={autonomous}
          onChange={event => setAutonomous(event.target.checked)} />{m.autonomous}</label>
        : <p className="text-sm">{m.session}</p>}
    </>}
    <div className="flex flex-wrap gap-2">
      {!blocked && <Button disabled={busy} aria-label={labelled(m.activate, rule.name)}
        onClick={() => onActivate(autonomousAvailable && autonomous)}>{m.activate}</Button>}
      <Button variant="ghost" disabled={busy} onClick={onCancel}>{messages.change.no}</Button>
    </div>
  </div>
}

export function AutomationEditor({ rule, schedule, preset, tryNow = false, onDone }: {
  rule: SavedRule | null; schedule?: RuleSchedule | undefined; preset?: Preset | undefined
  /** Straight to the trial: only the go-ahead is missing. */
  tryNow?: boolean
  onDone: () => void
}) {
  const m = messages.automate
  const cache = useQueryClient()
  const options = useFieldOptions()
  const fieldsQuery = useCustomFields()
  const fields = fieldsQuery.data ?? []
  const permissions = useQuery({ queryKey: ['schedule-options'], queryFn: schedulesApi.options })
  const collections = useQuery({ queryKey: ['collections'], queryFn: collectionsApi.list })
  const target = rule?.definition.target
  const [current, setCurrent] = React.useState(rule)
  const [recurrence, setRecurrence] = React.useState(() => schedule?.recurrence ?? defaultRecurrence())
  const [query, setQuery] = React.useState<DatasetQuery>(preset?.query ?? (target?.kind === 'filter' ? target.query : {}))
  const [collectionId, setCollectionId] = React.useState(target?.kind === 'collection' ? target.collection_id : null)
  const [following, setFollowing] = React.useState(target?.kind === 'collection')
  const given = preset?.operations ?? rule?.definition.operations
  const [edited, setDraft] = React.useState<ActionDraft | null>(null)
  const [extract, setExtract] = React.useState<ExtractOperation | null>(null)
  const [ownName, setOwnName] = React.useState(rule?.name ?? '')
  const [preview, setPreview] = React.useState<RuleCreatedPreview | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')

  const reopened = given && fieldsQuery.data ? draftFrom(given, fieldsQuery.data) : null
  const kept = edited === null && given && reopened === null ? given : null
  const draft = edited ?? reopened ?? emptyDraft()
  const operations = kept ?? (draft.action === 'fill' && draft.way === 'read' ? extract && [extract] : operationsFor(draft, fields))
  const complete = operations ? onlyComplete(query, operations, options.fields) : query
  const narrowed = JSON.stringify(complete.filters ?? null) !== JSON.stringify(query.filters ?? emptyFilterSet())
    && operations !== null && !following
  const ready = useScopeReady(query)
  const filters = query.filters ?? emptyFilterSet()
  const examples = useDocuments({ page: 1, page_size: 25,
    ...(query.search?.text.trim() ? { search: query.search } : {}),
    ...(isEmpty(filters) ? {} : { filters }) }, ready && !following)
  const collection = collections.data?.find(item => item.id === collectionId)

  const precise = { targets: { source: 'dataset', query }, ...(operations ? { operations } : {}),
    ...(rule ? { ruleId: rule.id } : {}) }

  const what = operations ? describeOperations(operations, options, fields) : ''
  const documents = following ? collection ? fillIn(m.collectionNamed, { name: collection.name }) : ''
    : isEverything(complete) ? '' : fillIn(m.documentsNamed, { documents: describeQuery(query, options) })
  const targeted = following ? collectionId !== null : !isEverything(complete) && ready
  const sentence = operations && documents ? fillIn(m.sentence, { when: recurrenceText(recurrence), documents, what }) : ''
  const autoName = operations && documents ? `${what.charAt(0).toLocaleUpperCase()}${what.slice(1)}, ${documents}`.slice(0, NAME_LENGTH) : ''
  const name = ownName.trim() || autoName

  // Any other answer makes the trial obsolete.
  const key = JSON.stringify([recurrence, query, following, collectionId, operations])
  const [triedKey, setTriedKey] = React.useState('')
  const trial = preview !== null && triedKey === key ? preview : null
  const retained = React.useRef<string | null>(null)
  const release = () => {
    if (retained.current) void previewsApi.discard(retained.current).catch(() => {})
    retained.current = null
  }
  React.useEffect(() => release, [])

  async function tryIt() {
    if (!operations || !targeted) return
    setBusy(true); setError('')
    try {
      const definition: SavedRuleDefinition = { operations, target: following
        ? { kind: 'collection', collection_id: collectionId as number } : { kind: 'filter', query: complete } }
      let saved = current
      if (!saved) saved = await rulesApi.create({ name, definition })
      else if (saved.name !== name || JSON.stringify(saved.definition) !== JSON.stringify(definition)) {
        saved = await rulesApi.update(saved.id, { name, description: saved.description, definition,
          expected_revision: saved.revision })
      }
      setCurrent(saved)
      await cache.invalidateQueries({ queryKey: ['saved-rules'] })
      release()
      const result = await rulesApi.preview(saved.id)
      retained.current = result.id
      setTriedKey(key); setPreview(result)
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }

  async function activate(autonomous: boolean) {
    if (!trial || !current) return
    setBusy(true); setError('')
    try {
      await schedulesApi.approve(current.id, recurrence, trial, trial.transformation, true, autonomous)
      retained.current = null
      await cache.invalidateQueries({ queryKey: ['schedules'] })
      onDone()
    } catch (cause) {
      setError(errorMessage(cause))
      if (cause instanceof ApiError && cause.code === 'PREVIEW_STALE') setPreview(null)
    } finally { setBusy(false) }
  }

  const loaded = options.fields.length > 0 && fieldsQuery.isSuccess && (following ? collections.isSuccess : ready)
  const automatic = React.useRef(false)
  React.useEffect(() => {
    if (!tryNow || !loaded || automatic.current) return
    automatic.current = true
    void tryIt()
  })

  return <section aria-label={rule ? m.editTitle : m.createTitle} className="space-y-4">
    <h2 className="text-xl font-semibold">{rule ? m.editTitle : m.createTitle}</h2>
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-5">
        <Step number={1} title={m.when}>
          <WhenChoice value={recurrence} onChange={setRecurrence} triggers={permissions.data?.triggers_available === true} />
        </Step>
        <Step number={2} title={m.which}>
          {(collections.data?.length ?? 0) > 0 && <div className="flex flex-wrap gap-2">
            <Choice active={!following} onClick={() => setFollowing(false)}>{m.searchChoice}</Choice>
            <Choice active={following} onClick={() => setFollowing(true)}>{m.collectionChoice}</Choice></div>}
          {following ? <label className="block space-y-1 text-sm"><span className="block">{m.collection}</span>
            <select className={`${inputClass} w-full max-w-md`} value={collectionId ?? ''}
              onChange={event => setCollectionId(Number(event.target.value) || null)}>
              <option value="">{m.chooseCollection}</option>
              {collections.data?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
            : <DocumentPicker title={null} query={query} onChange={setQuery} />}
          {!following && operations && isEverything(complete) && <p role="status" className="text-sm">{m.needsCriterion}</p>}
        </Step>
        <Step number={3} title={m.what}>
          {kept ? <div className="space-y-2 text-sm">
            <p className="font-medium">{what.charAt(0).toLocaleUpperCase()}{what.slice(1)}</p><p>{m.preset}</p>
            <div className="flex flex-wrap gap-2"><Link className={buttonVariants({ variant: 'outline', size: 'sm' })}
              to="/transformations" state={precise}>{m.changeDetails}</Link>
            <Button variant="ghost" size="sm" onClick={() => setDraft(emptyDraft())}>{m.chooseOther}</Button></div></div>
            : <>
              <ActionChoice value={draft.action} actions={REPEATABLE}
                onChange={next => { setExtract(null); setDraft(next) }} />
              {draft.action && <h3 className="font-semibold">{questionFor(draft)}</h3>}
              <ActionForm draft={draft} onChange={setDraft} fields={fields} options={options}
                documents={examples.data?.items ?? []} extract={extract} onExtract={setExtract} />
              <p className="text-sm text-muted-foreground"><Link className="underline" to="/transformations"
                state={precise}>{m.advancedNote}</Link></p>
            </>}
        </Step>
      </div>
      <section aria-label={m.result} className="space-y-4 rounded-lg bg-muted/60 p-4 sm:p-5 lg:sticky lg:top-0">
        <h3 className="text-lg font-semibold">{m.result}</h3>
        <p className={sentence ? 'break-words' : 'text-sm text-muted-foreground'}>{sentence || m.waiting}</p>
        {narrowed && <p className="text-sm text-muted-foreground">{m.onlyComplete}</p>}
        {(sentence || ownName) && <label className="block space-y-1 text-sm">{m.name}
          <input className={`${inputClass} block w-full`} value={ownName} placeholder={autoName} maxLength={255}
            onChange={event => setOwnName(event.target.value)} /></label>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {trial && current ? <Trial key={trial.id} rule={current} preview={trial} busy={busy}
          autonomousAvailable={permissions.data?.autonomous_available === true} wasAutonomous={schedule?.autonomous ?? true}
          onActivate={autonomous => void activate(autonomous)} onCancel={() => { release(); setPreview(null) }} />
          : <Button size="lg" className="h-auto min-h-11 w-full whitespace-normal" disabled={busy || !sentence || !targeted}
            onClick={() => void tryIt()}>{busy ? m.trying : m.try}</Button>}
        <Button variant="ghost" className="w-full" disabled={busy} onClick={onDone}>{messages.system.cancelEdit}</Button>
      </section>
    </div>
  </section>
}
