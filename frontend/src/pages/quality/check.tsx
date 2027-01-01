/** One check: when it last ran, what it found, and how to put it right. */

import { useQuery } from '@tanstack/react-query'
import * as React from 'react'
import { Link } from 'react-router'

import { qualityApi } from '@/api/client'
import type { DocumentSchema, Scan, ScanFinding, SchemaRule, TransformationOperation } from '@/api/types'
import { canBeUnfilled, withChoice } from '@/components/document-picker/model'
import { PaperlessLink } from '@/components/documents/paperless-link'
import { fieldFor, fieldLabel, refKey, valueLabel, type FieldOptions } from '@/components/scans/fields'
import { Pager } from '@/components/scans/pager'
import { ScanPanel } from '@/components/scans/scan-panel'
import { useScan } from '@/components/scans/use-scan'
import { Button, buttonVariants } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber, labelled } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { emptyFilterSet } from '@/pages/explorer/filter-builder/model'
import { describeRule } from '@/pages/schemas/model'

import { exactIdsHref } from './navigation'

const m = messages.quality
const SHOWN = 5

function describeFix(operation: TransformationOperation, options: FieldOptions): string {
  const field = fieldLabel(operation.field, options.fields)
  switch (operation.operation) {
    case 'set': return fillIn(m.fixSet, { field, value: valueLabel(operation.field, operation.value, options) })
    case 'copy': return fillIn(m.fixCopy, { field, source: fieldLabel(operation.source_field, options.fields) })
    case 'normalize': return fillIn(m.fixNormalize, { field, mode: messages.transformations.normalizationModes[operation.mode] })
    default: return field
  }
}

function currentValue({ rule }: ScanFinding, options: FieldOptions): string {
  const { actual } = rule
  if (rule.value_kind !== 'present' || actual === '' || actual === null || actual === undefined) return messages.change.empty
  return (Array.isArray(actual) ? actual : [actual]).map(value => valueLabel(rule.field, value, options)).join(', ')
}

/** Corrections the check itself implies: the expected value is known. */
function Corrections({ scanId, ruleIndex, options }: { scanId: string; ruleIndex: number; options: FieldOptions }) {
  const plan = useQuery({
    queryKey: ['quality-corrections', scanId, ruleIndex],
    queryFn: () => qualityApi.corrections(scanId, ruleIndex),
  })
  if (plan.isError) return <p role="alert">{errorMessage(plan.error)}</p>
  if (!plan.data || plan.data.proposals.length === 0) return null
  return <ul className="space-y-2">{plan.data.proposals.map((proposal, index) => <li key={index}
    className="flex flex-wrap items-center gap-3 rounded-md bg-muted/60 p-3">
    <span className="font-medium">{describeFix(proposal.operation, options)}</span>
    <span>{m.correctionCount(proposal.total)}</span>
    <Link className={buttonVariants({ variant: 'outline', size: 'sm' })} to="/modify" state={{
      targets: { source: 'ids', document_ids: proposal.document_ids }, operations: [proposal.operation],
    }}>{m.prepare}</Link>
    {proposal.document_ids.length < proposal.total && <p className="w-full text-xs text-muted-foreground">
      {fillIn(m.correctionLimited, {
        shown: formatNumber(proposal.document_ids.length), count: formatNumber(proposal.total),
      })}</p>}
  </li>)}</ul>
}

/** The same documents, ready to be filled in together. */
function CompleteAll({ schema, rule, options }: { schema: DocumentSchema; rule: SchemaRule; options: FieldOptions }) {
  const field = fieldFor(rule.field, options.fields)
  if (rule.kind !== 'required' || !field || !canBeUnfilled(field)) return null
  const action = field.key === 'core:document_type' ? 'type' : field.key === 'core:correspondent' ? 'correspondent'
    : field.key === 'core:tags' ? 'add_tag' : 'fill'
  return <Link className={buttonVariants({ variant: 'outline', size: 'sm' })} to="/modify" state={{
    action, fieldKey: field.key, targets: { source: 'dataset', query: { ...schema.applies_when,
      filters: withChoice(schema.applies_when.filters ?? emptyFilterSet(), field, { kind: 'unfilled' }) } },
  }}>{m.completeAll}</Link>
}

function Finding({ schema, scan, ruleIndex, options }: {
  schema: DocumentSchema; scan: Scan; ruleIndex: number; options: FieldOptions
}) {
  const [page, setPage] = React.useState(1)
  const [all, setAll] = React.useState(false)
  const findings = useQuery({
    queryKey: ['quality-findings', scan.id, ruleIndex, page],
    queryFn: () => qualityApi.findings(scan.id, ruleIndex, page),
    placeholderData: previous => previous,
  })
  const data = findings.data
  if (findings.isError) return <p role="alert">{errorMessage(findings.error)}</p>
  const rule = data?.rules[ruleIndex]
  if (!data || !rule) return <p role="status">{messages.scans.loading}</p>
  const title = rule.kind === 'required'
    ? fillIn(messages.schemas.reasons.empty, { field: fieldLabel(rule.field, options.fields) })
    : fillIn(m.expectedRule, { rule: describeRule(rule, options) })
  const items = all || page > 1 ? data.items : data.items.slice(0, SHOWN)
  const visibleIds = data.items.filter(item => item.available).map(item => item.document_id)
  return <section aria-label={title} className="space-y-3 text-sm">
    {data.outdated && <p role="status" className="text-warning">{messages.scans.outdated}</p>}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 className="text-base font-semibold">{title} <span className="font-normal text-muted-foreground">
        ({m.found(data.total, formatNumber(data.total))})</span></h3>
      <CompleteAll schema={schema} rule={rule} options={options} />
    </div>
    {rule.kind !== 'required' && <Corrections scanId={scan.id} ruleIndex={ruleIndex} options={options} />}
    <ul className="divide-y rounded-lg border">{items.map(item => <li key={item.document_id}
      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div className="min-w-0">
        <p className="break-words font-medium">{item.available ? item.title : messages.scans.unavailable}</p>
        {item.available && rule.kind !== 'required' && <p className="break-words text-muted-foreground">
          {fillIn(m.now, { value: currentValue(item, options) })}</p>}
        {item.available && <PaperlessLink documentId={item.document_id} title={item.title} />}
        {item.related_count > 0 && <p>{m.sameValues(item.related_count)}{' '}
          <Link className="underline" to={exactIdsHref([item.document_id, ...item.related_document_ids])}>
            {m.openRelated}</Link></p>}
      </div>
      {item.available && <Link className={buttonVariants({ variant: 'outline', size: 'sm' })}
        aria-label={fillIn(m.completeLabel, { title: item.title ?? '' })}
        to={`/documents/${item.document_id}`}>{m.complete}</Link>}
    </li>)}</ul>
    {items.length < data.items.length ? <Button variant="outline" size="sm" onClick={() => setAll(true)}>
      {m.showAll(data.total - items.length, formatNumber(data.total - items.length))}</Button>
      : <Pager page={page} pages={data.page_count} onChange={setPage} />}
    {all && visibleIds.length > 0 && <Link className="underline" to={exactIdsHref(visibleIds)}>{m.openIds}</Link>}
  </section>
}

export function Check({ schema, options, startNow }: {
  schema: DocumentSchema; options: FieldOptions
  /** Just created or changed: its results are what the person is waiting for. */
  startNow: boolean
}) {
  const control = useScan('schema', schema.id)
  const { scan, loaded, start } = control
  const started = React.useRef(false)
  const wanted = loaded && (scan === null || startNow)
  React.useEffect(() => {
    if (!wanted || started.current) return
    started.current = true
    void start(() => qualityApi.startScan(schema.id))
  }, [wanted, start, schema.id])
  const violations = scan?.status === 'complete' ? scan.summary.violations ?? [] : []
  const documents = scan?.summary.documents ?? 0
  return <section aria-label={schema.name} className="space-y-4 rounded-lg border bg-card p-4 shadow-sm sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <h2 className="min-w-0 break-words text-lg font-semibold">{schema.name}</h2>
      <Link className={buttonVariants({ variant: 'ghost', size: 'sm' })} to={`/schemas?id=${schema.id}`}
        aria-label={labelled(m.change, schema.name)}>{m.change}</Link>
    </div>
    {scan?.status === 'complete' && <p className="font-medium">{documents > 0
      ? m.withViolations(documents, formatNumber(documents)) : `✓ ${m.conforming}`}</p>}
    {scan?.status === 'complete' && violations.map((count, index) => count > 0
      && <Finding key={`${scan.id}-${index}-${refKey(schema.rules[index]?.field ?? { source: 'core', name: '' })}`}
        schema={schema} scan={scan} ruleIndex={index} options={options} />)}
    <ScanPanel compact control={control} create={() => qualityApi.startScan(schema.id)} />
  </section>
}
