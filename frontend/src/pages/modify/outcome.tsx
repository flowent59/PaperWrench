/** The two parts every page that changes documents shares: which ones, and what it gives. */

import { useQueries, useQuery } from '@tanstack/react-query'
import * as React from 'react'
import { Link } from 'react-router'

import { documentsApi, transformationsApi } from '@/api/client'
import { useCustomFields, useDocuments } from '@/api/queries'
import type { DocumentListItem, Transformation, TransformationOperation, TransformationTarget } from '@/api/types'
import { ChangeList } from '@/components/change/rows'
import { DocumentPicker } from '@/components/document-picker'
import { useFieldOptions } from '@/components/scans/fields'
import { useScopeReady } from '@/components/scans/use-scope-ready'
import { Button, buttonVariants } from '@/components/ui/button'
import { errorMessage, issueMessage } from '@/i18n/errors'
import { formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { emptyFilterSet, isEmpty } from '@/pages/explorer/filter-builder/model'

import { ApplyChanges } from './apply'

const SAMPLE = 6

export interface Found { documents: DocumentListItem[]; total: number | undefined; ready: boolean }

/** The documents the page shows as examples, and how many there are in all. */
export function useTargets(targets: TransformationTarget): Found {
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

/** The ticked documents, or a search. */
export function TargetChoice({ targets, onChange, disabled = false }: {
  targets: TransformationTarget; onChange: (targets: TransformationTarget) => void; disabled?: boolean
}) {
  const m = messages.modify
  if (targets.source === 'dataset') return <DocumentPicker title={null} query={targets.query} disabled={disabled}
    onChange={query => onChange({ source: 'dataset', query })} />
  return <div className="flex flex-wrap items-center gap-3">
    <p>{m.tickedDocuments(targets.document_ids.length, formatNumber(targets.document_ids.length))}</p>
    <Button variant="outline" size="sm" disabled={disabled}
      onClick={() => onChange({ source: 'dataset', query: {} })}>{m.chooseOthers}</Button>
  </div>
}

/** What it gives on real documents, then the go-ahead. */
export function Outcome({ targets, operations, found, waiting, onApplied, ruleId }: {
  targets: TransformationTarget
  /** `null` while an answer is missing. */
  operations: TransformationOperation[] | null
  found: Found
  waiting: string
  onApplied?: () => void
  /** The automation these changes come from. */
  ruleId?: number | undefined
}) {
  const m = messages.modify
  const options = useFieldOptions()
  const fields = useCustomFields().data ?? []
  const transformation: Transformation | null = operations ? { targets, operations } : null
  return <section aria-label={m.result} className="space-y-3 rounded-lg bg-muted/60 p-4 sm:p-5 lg:sticky lg:top-0">
    <h2 className="text-lg font-semibold">{m.result}</h2>
    {!transformation ? <p className="text-sm text-muted-foreground">{waiting}</p>
      : found.total === 0 ? <p className="text-sm">{messages.picker.empty}</p>
      : !found.ready ? <p role="status" className="text-sm">{messages.picker.counting}</p>
      : <ApplyChanges key={JSON.stringify(transformation)} transformation={transformation} options={options} fields={fields}
        onApplied={() => onApplied?.()}
        sample={<Sample transformation={transformation} documents={found.documents} total={found.total ?? 0} />}
        again={<>
          {targets.source === 'dataset' && <Link className={buttonVariants({ variant: 'outline' })}
            to={ruleId === undefined ? '/rules' : `/rules?rule=${ruleId}`}
            state={{ operations: transformation.operations, query: targets.query }}>{m.automate}</Link>}
          <Link className={buttonVariants({ variant: 'ghost' })} to="/modify">{m.another}</Link>
        </>} />}
  </section>
}
