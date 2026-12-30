/** Change documents: what to do, on which ones, and what it gives, on one page. */

import { useQueries, useQuery } from '@tanstack/react-query'
import * as React from 'react'
import { Link, useLocation } from 'react-router'

import { documentsApi, transformationsApi } from '@/api/client'
import { useCustomFields, useDocuments } from '@/api/queries'
import type {
  DatasetQuery, DocumentListItem, ExtractOperation, Transformation, TransformationOperation, TransformationTarget,
} from '@/api/types'
import { ChangeList } from '@/components/change/rows'
import { DocumentPicker } from '@/components/document-picker'
import { useFieldOptions } from '@/components/scans/fields'
import { useScopeReady } from '@/components/scans/use-scope-ready'
import { Button, buttonVariants } from '@/components/ui/button'
import { Step } from '@/components/ui/choice'
import { errorMessage, issueMessage } from '@/i18n/errors'
import { messages } from '@/i18n/messages'
import { formatNumber } from '@/i18n/format'
import { ExportCard } from '@/pages/corrections/export'
import { ImportCard } from '@/pages/corrections/import'
import { emptyFilterSet, isEmpty } from '@/pages/explorer/filter-builder/model'

import { ApplyChanges } from './apply'
import { ActionChoice, ActionForm, questionFor } from './form'
import { draftFrom, emptyDraft, operationsFor, type Action, type ActionDraft } from './model'

const SAMPLE = 6
/** Used once per opening of the page. */
export interface ModifyState {
  targets?: TransformationTarget
  operations?: TransformationOperation[]
  action?: Action
  fieldKey?: string
}

/** The documents the page shows as examples, and how many there are in all. */
function useTargets(targets: TransformationTarget) {
  const query = targets.source === 'dataset' ? targets.query : {}
  const ready = useScopeReady(query)
  const filters = query.filters ?? emptyFilterSet()
  const listed = useDocuments({ page: 1, page_size: 25,
    ...(query.search?.text.trim() ? { search: query.search } : {}),
    ...(isEmpty(filters) ? {} : { filters }) }, targets.source === 'dataset' && ready)
  const ids = targets.source === 'ids' ? targets.document_ids.slice(0, 25) : []
  const chosen = useQuery({ queryKey: ['documents', 'exact-ids', ids],
    queryFn: () => documentsApi.byIds(ids), enabled: ids.length > 0 })
  if (targets.source === 'ids') {
    return { documents: chosen.data?.items ?? [], total: targets.document_ids.length, ready: ids.length > 0 }
  }
  const current = ready && !listed.isPlaceholderData ? listed.data : undefined
  return { documents: current?.items ?? [], total: current?.total, ready: ready && current !== undefined }
}

function useSettled<T>(value: T, key: string): T | undefined {
  const [settled, setSettled] = React.useState({ key, value })
  const latest = React.useRef(value)
  React.useEffect(() => { latest.current = value })
  React.useEffect(() => {
    const timer = window.setTimeout(() => setSettled({ key, value: latest.current }), 300)
    return () => window.clearTimeout(timer)
  }, [key])
  return settled.key === key ? settled.value : undefined
}

/** The first documents, worked out for real while the answers change. */
function Sample({ transformation, documents, total }: {
  transformation: Transformation; documents: DocumentListItem[]; total: number
}) {
  const m = messages.modify
  const options = useFieldOptions()
  const fields = useCustomFields().data ?? []
  const key = JSON.stringify(transformation)
  const settled = useSettled(transformation, key)
  const shown = documents.slice(0, SAMPLE)
  const verdict = useQuery({ queryKey: ['modify-validate', key],
    queryFn: () => transformationsApi.validate(settled as Transformation), enabled: settled !== undefined, retry: false })
  const results = useQueries({ queries: shown.map(item => ({
    queryKey: ['modify-sample', item.id, item.modified, key],
    queryFn: () => transformationsApi.evaluate(item.id, settled as Transformation),
    enabled: settled !== undefined && verdict.data?.valid === true, retry: false,
  })) })
  if (verdict.isError) return <p role="alert" className="text-sm">{errorMessage(verdict.error)}</p>
  if (verdict.data?.valid === false) return <p role="alert" className="text-sm">
    {[...new Set(verdict.data.issues.map(issue => issueMessage(issue)))].join(' ')}</p>
  const failure = results.find(result => result.isError)
  if (failure) return <p role="alert" className="text-sm">{errorMessage(failure.error)}</p>
  const rows = results.flatMap((result, index) => {
    const item = shown[index]
    return result.data && item ? [{ document_id: item.id, title: item.title, changes: result.data.changes }] : []
  }).sort((a, b) => Number(b.changes.some(change => change.status === 'change'))
    - Number(a.changes.some(change => change.status === 'change')))
  if (rows.length < shown.length) return <p role="status" className="text-sm">{messages.picker.counting}</p>
  return <div className="space-y-2">
    <ChangeList rows={rows} options={options} fields={fields} />
    {total > shown.length && <p className="text-sm text-muted-foreground">{m.others(total - shown.length, formatNumber(total - shown.length))}</p>}
  </div>
}

export function ModifyRoute() {
  const location = useLocation()
  return <ModifyPage key={location.key} state={location.state as ModifyState | null} />
}

function ModifyPage({ state }: { state: ModifyState | null }) {
  const m = messages.modify
  const options = useFieldOptions()
  const fieldsQuery = useCustomFields()
  const fields = fieldsQuery.data ?? []
  const [edited, setDraft] = React.useState<ActionDraft | null>(() => state?.action
    ? { ...emptyDraft(state.action), fieldKey: state.fieldKey ?? '' } : null)
  const reopened = React.useMemo(() => state?.operations && fieldsQuery.data
    ? draftFrom(state.operations, fieldsQuery.data) : null, [state, fieldsQuery.data])
  // Operations too precise for this page are still applied as they are.
  const ready = edited === null && state?.operations && fieldsQuery.data && reopened === null ? state.operations : null
  const draft = edited ?? reopened ?? emptyDraft()
  const [extract, setExtract] = React.useState<ExtractOperation | null>(null)
  const [targets, setTargets] = React.useState<TransformationTarget>(state?.targets ?? { source: 'dataset', query: {} })
  const [applied, setApplied] = React.useState(false)
  const { documents, total, ready: found } = useTargets(targets)
  const reading = draft.action === 'fill' && draft.way === 'read'
  const operations = ready ?? (reading ? extract && [extract] : operationsFor(draft, fields))
  const transformation: Transformation | null = operations ? { targets, operations } : null
  const query: DatasetQuery = targets.source === 'dataset' ? targets.query : {}
  const sheet = draft.action === 'sheet'

  return <div className="mx-auto max-w-7xl space-y-5">
    <h1 className="text-2xl font-semibold">{m.title}</h1>
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <fieldset disabled={applied} className="min-w-0 space-y-5">
        <legend className="sr-only">{m.title}</legend>
        <Step number={1} title={m.chooseAction}>
          {ready ? <div className="space-y-2 text-sm"><p>{m.advancedOperations}</p>
            <Button variant="outline" size="sm" onClick={() => setDraft(emptyDraft())}>{m.startOver}</Button></div>
            : <ActionChoice value={draft.action} onChange={next => { setExtract(null); setDraft(next) }} />}
        </Step>
        <Step number={2} title={m.chooseDocuments}>
          {targets.source === 'ids' ? <div className="flex flex-wrap items-center gap-3">
            <p>{m.tickedDocuments(targets.document_ids.length, formatNumber(targets.document_ids.length))}</p>
            <Button variant="outline" size="sm" onClick={() => setTargets({ source: 'dataset', query: {} })}>{m.chooseOthers}</Button>
          </div> : <DocumentPicker title={null} query={query} disabled={applied}
            onChange={next => setTargets({ source: 'dataset', query: next })} />}
        </Step>
        {!ready && draft.action && !sheet && <Step number={3} title={questionFor(draft)}>
          <ActionForm draft={draft} onChange={next => setDraft(next)} fields={fields} options={options}
            documents={documents} extract={extract} onExtract={setExtract}
            aiState={{ query, fieldId: Number(draft.fieldKey.replace('custom_field:', '')) || null }} />
        </Step>}
        {sheet && <Step number={3} title={questionFor(draft)}>
          <p className="text-sm">{m.sheetHelp}</p>
          <ExportCard targets={targets} /><ImportCard />
        </Step>}
        {fieldsQuery.isError && <p role="alert">{errorMessage(fieldsQuery.error)}</p>}
        <p className="text-sm text-muted-foreground">{m.advancedHelp}{' '}
          <Link className="text-primary underline" to="/transformations"
            state={{ targets, ...(operations ? { operations } : {}) }}>{m.advanced}</Link>{' · '}
          <Link className="text-primary underline" to="/extraction">{m.templates}</Link></p>
      </fieldset>
      {!sheet && <section aria-label={m.result} className="space-y-3 rounded-lg bg-muted/60 p-4 sm:p-5 lg:sticky lg:top-0">
        <h2 className="text-lg font-semibold">{m.result}</h2>
        {!transformation ? <p className="text-sm text-muted-foreground">{draft.action ? m.waiting : m.start}</p>
          : total === 0 ? <p className="text-sm">{messages.picker.empty}</p>
          : !found ? <p role="status" className="text-sm">{messages.picker.counting}</p>
          : <ApplyChanges key={JSON.stringify(transformation)} transformation={transformation} options={options} fields={fields}
            onApplied={() => setApplied(true)}
            sample={<Sample transformation={transformation} documents={documents} total={total ?? 0} />}
            again={<>
              {targets.source === 'dataset' && <Link className={buttonVariants({ variant: 'outline' })} to="/rules"
                state={{ operations: transformation.operations, query }}>{m.automate}</Link>}
              <Link className={buttonVariants({ variant: 'ghost' })} to="/modify">{m.another}</Link>
            </>} />}
      </section>}
    </div>
  </div>
}
