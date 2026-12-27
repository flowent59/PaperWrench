/** Exact, whole-scope results of one schema, and corrections its rules imply. */

import { useQuery } from '@tanstack/react-query'
import * as React from 'react'
import { Link } from 'react-router'

import { qualityApi } from '@/api/client'
import type { Scan, ScanFinding, TransformationOperation } from '@/api/types'
import {
  fieldLabel, useFieldOptions, valueLabel, type FieldOptions,
} from '@/components/scans/fields'
import { Pager } from '@/components/scans/pager'
import { ScanPanel } from '@/components/scans/scan-panel'
import { useScan } from '@/components/scans/use-scan'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { errorMessage, issueMessage } from '@/i18n/errors'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { describeRule } from '@/pages/schemas/model'

import { expected, observed } from './format'
import { exactIdsHref } from './navigation'

const m = messages.quality

function describeFix(operation: TransformationOperation, options: FieldOptions): string {
  const field = fieldLabel(operation.field, options.fields)
  switch (operation.operation) {
    case 'set': return fillIn(m.fixSet, { field, value: valueLabel(operation.field, operation.value, options) })
    case 'copy': return fillIn(m.fixCopy, { field, source: fieldLabel(operation.source_field, options.fields) })
    case 'normalize': return fillIn(m.fixNormalize, { field, mode: messages.transformations.normalizationModes[operation.mode] })
    default: return field
  }
}

function Related({ item }: { item: ScanFinding }) {
  if (item.related_count === 0) return null
  return <div className="text-xs">{m.sameValues(item.related_count)}{' '}
    <Link className="underline" to={exactIdsHref([item.document_id, ...item.related_document_ids])}>
      {m.openRelated}</Link>
  </div>
}

function Corrections({ scanId, ruleIndex, options }: {
  scanId: string; ruleIndex: number; options: FieldOptions
}) {
  const plan = useQuery({
    queryKey: ['quality-corrections', scanId, ruleIndex],
    queryFn: () => qualityApi.corrections(scanId, ruleIndex),
  })
  if (plan.isError) return <p role="alert">{errorMessage(plan.error)}</p>
  if (!plan.data || plan.data.violations === 0) return null
  const { proposals, violations } = plan.data
  const rest = violations - proposals.reduce((sum, proposal) => sum + proposal.total, 0)
  return <section className="space-y-2 text-sm">
    <h4 className="font-semibold">{m.corrections}</h4>
    {proposals.length === 0 ? <p>{m.noCorrection}</p> : <>
      <p className="text-muted-foreground">{m.correctionHelp}</p>
      <ul className="space-y-2">{proposals.map((proposal, index) => <li key={index}
        className="flex flex-wrap items-center gap-3 rounded-md border p-3">
        <span className="font-medium">{describeFix(proposal.operation, options)}</span>
        <span>{m.correctionCount(proposal.total)}</span>
        <Link className={buttonVariants({ variant: 'outline' })} to="/transformations" state={{
          targets: { source: 'ids', document_ids: proposal.document_ids },
          operations: [proposal.operation],
        }}>{m.prepare}</Link>
        {proposal.document_ids.length < proposal.total && <p className="w-full text-xs text-muted-foreground">
          {fillIn(m.correctionLimited, {
            shown: formatNumber(proposal.document_ids.length), count: formatNumber(proposal.total),
          })}</p>}
      </li>)}</ul>
      {rest > 0 && <p>{m.uncorrected(rest)}</p>}
    </>}
  </section>
}

function Results({ scan, options }: { scan: Scan; options: FieldOptions }) {
  const violations = scan.summary.violations ?? []
  const [ruleIndex, setRuleIndex] = React.useState(
    () => Math.max(0, violations.findIndex(count => count > 0)))
  const [page, setPage] = React.useState(1)
  const findings = useQuery({
    queryKey: ['quality-findings', scan.id, ruleIndex, page],
    queryFn: () => qualityApi.findings(scan.id, ruleIndex, page),
    placeholderData: previous => previous,
  })
  const data = findings.data
  if (findings.isError) return <p role="alert">{errorMessage(findings.error)}</p>
  if (!data) return <p>{messages.scans.loading}</p>
  const rule = data.rules[ruleIndex]
  const visibleIds = data.items.filter(item => item.available).map(item => item.document_id)

  return <div className="space-y-4">
    {data.outdated && <p role="status" className="text-sm text-warning">{messages.scans.outdated}</p>}
    <p className="font-medium">{scan.summary.documents
      ? m.withViolations(scan.summary.documents) : m.conforming}</p>
    <h3 className="font-semibold">{m.rulesFull}</h3>
    <ul className="space-y-1">{data.rules.map((item, index) => <li key={index}
      className="flex flex-wrap items-center gap-2 text-sm">
      <span>{fillIn(m.ruleTotal, {
        rule: describeRule(item, options), count: formatNumber(violations[index] ?? 0),
      })}</span>
      {(violations[index] ?? 0) > 0 && <Button size="sm" variant="outline"
        aria-pressed={index === ruleIndex} aria-label={`${m.showRule} ${describeRule(item, options)}`}
        onClick={() => { setRuleIndex(index); setPage(1) }}>{m.showRule}</Button>}
    </li>)}</ul>
    {rule && data.total > 0 && <>
      <h3 className="font-semibold">{fillIn(m.violationsOf, { rule: describeRule(rule, options) })}</h3>
      <Corrections scanId={scan.id} ruleIndex={ruleIndex} options={options} />
      <div className="overflow-x-auto focus-ring" tabIndex={0} role="region"
        aria-label={fillIn(m.violationsOf, { rule: describeRule(rule, options) })}>
        <table className="w-full text-sm">
          <thead><tr className="border-b text-left">
            <th className="p-2">{m.document}</th><th className="p-2">{m.observed}</th>
            <th className="p-2">{m.expected}</th><th className="p-2">{m.reasonColumn}</th>
          </tr></thead>
          <tbody>{data.items.map(item => <tr key={item.document_id} className="border-b last:border-0">
            <td className="p-2">{item.available
              ? <Link className="underline" to={`/documents/${item.document_id}`}>
                {item.title} (#{item.document_id})</Link>
              : <>{messages.scans.unavailable} (#{item.document_id})</>}</td>
            <td className="p-2 font-mono">{item.available && observed(item.rule)}</td>
            <td className="p-2 font-mono">{item.available && expected(item.rule)}</td>
            <td className="p-2">{item.rule.code && issueMessage(item.rule.code)}<Related item={item} /></td>
          </tr>)}</tbody>
        </table>
      </div>
      {visibleIds.length > 0 && <Link className="text-sm underline" to={exactIdsHref(visibleIds)}>
        {m.openIds}</Link>}
      <Pager page={page} pages={data.page_count} onChange={setPage} />
    </>}
  </div>
}

export function FullCheck({ schemaId }: { schemaId: number }) {
  const options = useFieldOptions()
  const control = useScan('schema', schemaId)
  const { scan } = control
  return <Card><CardContent className="space-y-4 pt-6">
    <h2 className="text-lg font-semibold">{m.fullCheck}</h2>
    <p className="text-sm text-muted-foreground">{m.fullCheckHelp}</p>
    <ScanPanel control={control} create={() => qualityApi.startScan(schemaId)} />
    {scan?.status === 'complete' && <Results key={scan.id} scan={scan} options={options} />}
  </CardContent></Card>
}
