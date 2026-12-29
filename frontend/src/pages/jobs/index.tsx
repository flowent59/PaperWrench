import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useParams } from 'react-router'

import { jobsApi } from '@/api/client'
import type { HistoryPage, JobScope, JobState, OperationView, TargetStatus } from '@/api/types'
import { Button } from '@/components/ui/button'
import { messages } from '@/i18n/messages'
import { formatDateTime, formatNumber } from '@/i18n/format'
import { errorMessage, issueMessage } from '@/i18n/errors'
import { valueText } from '@/pages/transformations/value'

import { JobControls } from './controls'
import { RetryReview } from './retry'
import { RollbackReview } from './rollback'
import { isFinished, isMoving, jobTitle } from './status'

const m = messages.jobs
const SCOPES: readonly JobScope[] = ['bulk', 'edits', 'all']
const STATES: readonly JobState[] = ['all', 'active', 'finished']

function Pagination({ data, page, setPage, busy, labelPrefix }: {
  data: Pick<HistoryPage<unknown>, 'page_count'> | undefined; page: number; setPage: (page: number) => void;
  busy: boolean; labelPrefix?: string
}) {
  return <div className="flex items-center gap-3">
    <Button variant="outline" aria-label={labelPrefix ? `${labelPrefix}: ${m.previous}` : undefined}
      disabled={busy || page <= 1} onClick={() => setPage(page - 1)}>{m.previous}</Button>
    <span>{m.page} {page} / {Math.max(data?.page_count ?? 1, 1)}</span>
    <Button variant="outline" aria-label={labelPrefix ? `${labelPrefix}: ${m.next}` : undefined}
      disabled={busy || page >= (data?.page_count ?? 1)}
      onClick={() => setPage(page + 1)}>{m.next}</Button>
  </div>
}

export function JobsPage() {
  const [page, setPage] = useState(1)
  const [scope, setScope] = useState<JobScope>('bulk')
  const [state, setState] = useState<JobState>('all')
  const query = useQuery({ queryKey: ['jobs', scope, state, page], queryFn: () => jobsApi.list(page, scope, state),
    refetchInterval: 3000 })
  return <section className="space-y-5">
    <h1 className="text-2xl font-semibold">{m.title}</h1>
    <div className="flex flex-wrap gap-4">
    <label className="block text-sm">{m.status}<select className="ml-3 rounded border p-2" value={state}
      onChange={(event) => { setState(event.target.value as JobState); setPage(1) }}>
      {STATES.map((item) => <option key={item} value={item}>{m.stateFilter[item]}</option>)}
    </select></label>
    <label className="block text-sm">{m.scope}<select className="ml-3 rounded border p-2" value={scope}
      onChange={(event) => { setScope(event.target.value as JobScope); setPage(1) }}>
      {SCOPES.map((item) => <option key={item} value={item}>{m.scopes[item]}</option>)}
    </select></label>
    </div>
    {query.isLoading && <p role="status">{m.loading}</p>}
    {query.error && <p role="alert">{errorMessage(query.error)}</p>}
    {query.data?.items.length === 0 && <p>{m.empty}</p>}
    <div className="overflow-x-auto"><table className="w-full text-left text-sm">
      <thead><tr>{[m.detail, m.status, m.progress, m.created].map((label) =>
        <th className="p-3" key={label}>{label}</th>)}</tr></thead>
      <tbody>{query.data?.items.map((job) => <tr key={job.id} className="border-t">
        <td className="p-3"><Link className="text-primary underline" to={`/jobs/${job.id}`}>{jobTitle(job)} #{job.id}</Link></td>
        <td className="p-3">{m.statuses[job.status]}</td>
        <td className="p-3">{formatNumber(job.processed)} / {formatNumber(job.total)}</td>
        <td className="p-3">{formatDateTime(job.created_at)}</td>
      </tr>)}</tbody>
    </table></div>
    <Pagination data={query.data} page={page} setPage={setPage} busy={query.isFetching} />
  </section>
}

function OperationDetails({ jobId, documentId, polling, revision }: { jobId: number; documentId: number; polling: boolean; revision: string }) {
  const [page, setPage] = useState(1)
  const query = useQuery({ queryKey: ['job-operations', jobId, documentId, page, revision],
    queryFn: () => jobsApi.operations(jobId, documentId, page), refetchInterval: polling ? 2000 : false })
  return <section className="space-y-3 rounded border p-4" aria-label={m.operations}>
    <h2 className="font-semibold">{m.operations} · #{documentId}</h2>
    {query.error && <p role="alert">{errorMessage(query.error)}</p>}
    {query.isLoading && <p role="status">{m.loading}</p>}
    {query.data?.items.map((operation: OperationView) => <article className="space-y-2 border-t pt-3" key={operation.id}>
      <h3 className="font-medium">{operation.field_key} · {m.operationStatuses[
        operation.status as keyof typeof m.operationStatuses
      ] ?? operation.status}</h3>
      {operation.rollback_of_operation_id != null && <p>{messages.rollback.operation} #{operation.rollback_of_operation_id}</p>}
      <dl className="grid gap-3 sm:grid-cols-3">{(['before', 'intended', 'written'] as const).map((key) =>
        <div key={key}><dt className="text-muted-foreground">{m[key]}</dt>
          <dd className="whitespace-pre-wrap break-words">{valueText(operation[key])}</dd></div>)}</dl>
      <p className="text-sm text-muted-foreground">{operation.rollback_candidate ? m.provenance : m.noProvenance}</p>
      {operation.error && <p role="alert">{issueMessage(operation.error, operation.http_status)}</p>}
    </article>)}
    <Pagination data={query.data} page={page} setPage={setPage} busy={query.isFetching} />
  </section>
}

export function JobPage() {
  const { jobId: rawId } = useParams()
  const jobId = Number(rawId)
  const [page, setPage] = useState(1)
  const [status, setStatus] = useState('')
  const [rollbackPage, setRollbackPage] = useState(1)
  const [documentId, setDocumentId] = useState<number | null>(null)
  const query = useQuery({ queryKey: ['job', jobId], queryFn: () => jobsApi.detail(jobId),
    refetchInterval: (query) => isMoving(query.state.data?.status) ? 2000 : false })
  const job = query.data
  const targets = useQuery({ queryKey: ['job-targets', jobId, page, status, job?.status, job?.processed],
    queryFn: () => jobsApi.targets(jobId, page, status), enabled: !!job,
    refetchInterval: isMoving(job?.status) ? 2000 : false })
  const rollbacks = useQuery({ queryKey: ['job-rollbacks', jobId, rollbackPage],
    queryFn: () => jobsApi.rollbacks(jobId, rollbackPage),
    enabled: job !== undefined && job.type !== 'rollback', refetchInterval: 3000 })

  async function refresh() {
    await query.refetch()
    await targets.refetch()
  }

  return <section className="space-y-5">
    <Link className="text-primary underline" to="/jobs">{m.title}</Link>
    <h1 className="text-2xl font-semibold">{m.detail} #{jobId}</h1>
    {query.isLoading && <p role="status">{m.loading}</p>}
    {query.error && <p role="alert">{errorMessage(query.error)}</p>}
    {job && <>
      <p>{jobTitle(job)}</p>
      <p className="font-medium">{m.statuses[job.status]} · {formatNumber(job.processed)} / {formatNumber(job.total)}</p>
      <progress className="h-3 w-full" aria-label={m.progress} value={job.processed} max={Math.max(1, job.total)} />
      <dl className="flex flex-wrap gap-5">{Object.entries(job.counts).map(([status, count]) =>
        <div key={status}><dt className="text-sm text-muted-foreground">{m.outcomes[status as TargetStatus]}</dt>
          <dd className="text-xl">{formatNumber(count)}</dd></div>)}</dl>
      <dl className="flex flex-wrap gap-5 text-sm">{(['created', 'started', 'finished'] as const).map((key) =>
        <div key={key}><dt>{m[key]}</dt><dd>{job[`${key}_at`] ? formatDateTime(job[`${key}_at`]!) : '—'}</dd></div>)}</dl>
      <JobControls job={job} refresh={refresh} />
      {job.schedule_id !== null && <Link className="block text-primary underline" to="/schedules">{m.openSchedules}</Link>}
      {job.counts.ambiguous > 0 && <p role="alert" className="rounded border border-amber-500 p-3">{m.ambiguous}</p>}
      {job.retry_of_job_id != null && <Link className="block text-primary underline" to={`/jobs/${job.retry_of_job_id}`}>{messages.retry.original} #{job.retry_of_job_id}</Link>}
      {job.retry_job_id != null && <Link className="block text-primary underline" to={`/jobs/${job.retry_job_id}`}>{messages.retry.linked} #{job.retry_job_id}</Link>}
      {!!job.retryable && <RetryReview key={`retry-${job.id}`} job={job} refresh={refresh}
        showUncertain={() => { setStatus('ambiguous'); setPage(1); setDocumentId(null) }} />}
      {job.rollback_of_job_id != null && <Link className="text-primary underline" to={`/jobs/${job.rollback_of_job_id}`}>{messages.rollback.original} #{job.rollback_of_job_id}</Link>}
      {job.rollback_job_id != null && <Link className="text-primary underline" to={`/jobs/${job.rollback_job_id}`}>{messages.rollback.linked} #{job.rollback_job_id}</Link>}
      {job.rollback_counts && <dl className="flex flex-wrap gap-5">{Object.entries(job.rollback_counts).map(([key, count]) =>
        <div key={key}><dt>{messages.rollback.counts[key as keyof typeof messages.rollback.counts]}</dt>
          <dd>{formatNumber(count)}</dd></div>)}</dl>}
      {job.type !== 'rollback' && <section className="space-y-2" aria-label={messages.rollback.history}>
        <h2 className="font-semibold">{messages.rollback.history}</h2>
        {rollbacks.error && <p role="alert">{errorMessage(rollbacks.error)}</p>}
        <ol className="space-y-2">{rollbacks.data?.items.map(item => <li key={item.id}>
          <Link className="text-primary underline" to={`/jobs/${item.id}`}>
            {messages.rollback.linked} #{item.id}</Link> · {m.statuses[item.status]}
          {item.rollback_counts && <span> · {messages.rollback.counts.selected}: {formatNumber(item.rollback_counts.selected)}
            {' · '}{messages.rollback.counts.restored}: {formatNumber(item.rollback_counts.restored)}
            {' · '}{messages.rollback.counts.skipped}: {formatNumber(item.rollback_counts.skipped)}
            {' · '}{messages.rollback.counts.conflicted}: {formatNumber(item.rollback_counts.conflicted)}</span>}
        </li>)}</ol>
        <Pagination data={rollbacks.data} page={rollbackPage} setPage={setRollbackPage}
          busy={rollbacks.isFetching} labelPrefix={messages.rollback.history} />
      </section>}
      {job.type !== 'rollback' && isFinished(job.status) &&
        <RollbackReview key={job.id} jobId={job.id} blocked={rollbacks.data?.items.some(item =>
          !isFinished(item.status)) ?? false} />}
      {job.type === 'edit' && <p>{m.editSource}</p>}
      {job.source_kind === 'csv' && <p>{m.csvSource}</p>}
      {job.source_kind === 'ai' && <p>{m.aiSource}</p>}
      {job.type !== 'edit' && job.source_kind !== 'csv' && job.source_kind !== 'ai' && <>
      <details><summary>{m.transformation}</summary>
        <pre className="overflow-x-auto rounded bg-muted p-3 text-xs">{JSON.stringify(job.operations, null, 2)}</pre></details>
      <details><summary>{m.source}</summary>{job.source_kind === 'ids' ? <p>{m.explicit}</p>
        : <pre className="overflow-x-auto rounded bg-muted p-3 text-xs">{JSON.stringify(job.dataset_query, null, 2)}</pre>}</details>
      </>}
      <h2 className="font-semibold">{m.targets}</h2>
      <label>{m.show}<select className="ml-3 rounded border p-2" value={status}
        onChange={(event) => { setStatus(event.target.value); setPage(1); setDocumentId(null) }}>
        <option value="">{m.all}</option>
        {Object.entries(m.outcomes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      {targets.error && <p role="alert">{errorMessage(targets.error)}</p>}
      <div className="overflow-x-auto"><table className="w-full text-left text-sm"><tbody>
        {targets.data?.items.map((target) => <tr className="border-t" key={target.document_id}>
          <td className="p-3">{target.title} (#{target.document_id})</td>
          <td className="p-3">{m.outcomes[target.status]}{target.error && <p>{issueMessage(target.error, target.http_status)}</p>}
            {Object.entries(target.excluded_operations ?? {}).map(([field, reason]) => <p key={field}>{field}: {issueMessage(reason)}</p>)}
          </td>
          <td className="p-3"><Button variant="outline" onClick={() => setDocumentId(target.document_id)}>{m.inspect}</Button></td>
        </tr>)}
      </tbody></table></div>
      <Pagination data={targets.data} page={page} setPage={setPage} busy={targets.isFetching} />
      {documentId !== null && <OperationDetails key={documentId} jobId={jobId} documentId={documentId}
        polling={isMoving(job.status)} revision={`${job.status}:${job.processed}`} />}
      <p className="text-sm text-muted-foreground">{m.noRollback}</p>
    </>}
  </section>
}
