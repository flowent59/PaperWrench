/** What was changed, in sentences, each with its way back. */

import { useQuery } from '@tanstack/react-query'
import * as React from 'react'
import { Link, useParams } from 'react-router'

import { jobsApi } from '@/api/client'
import { useCustomFields } from '@/api/queries'
import type { CustomFieldDefinition, JobScope, JobState, JobView } from '@/api/types'
import { JobOutcome, JobProgress, RetryJob, UndoJob } from '@/components/change/follow'
import { PutBack } from '@/components/change/put-back'
import { plainValue } from '@/components/change/rows'
import { PaperlessLink } from '@/components/documents/paperless-link'
import { useFieldOptions, type FieldOptions } from '@/components/scans/fields'
import { Pager } from '@/components/scans/pager'
import { inputClass } from '@/components/scans/styles'
import { keyLabel } from '@/components/scans/values'
import { Button, buttonVariants } from '@/components/ui/button'
import { Choice } from '@/components/ui/choice'
import { errorMessage, issueMessage } from '@/i18n/errors'
import { fillIn, formatDateTime, labelled } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { describeOperations } from '@/pages/modify/model'

import { JobControls } from './controls'
import { UndoSome } from './rollback'
import { changesFields, hasPaperlessPage, isFinished, isMoving, jobTitle } from './status'

const VIEWS: Record<keyof typeof messages.jobs.views, [JobScope, JobState]> = {
  all: ['all', 'all'], active: ['all', 'active'], bulk: ['bulk', 'all'], edits: ['edits', 'all'],
}
const LINK = 'text-primary underline focus-ring'

/** What the change did, said as it was asked. */
export function jobSentence(job: JobView, options: FieldOptions, fields: CustomFieldDefinition[]): string {
  const named = job.rule_name ?? (job.rule_id == null ? null : job.title)
  if (named) return named
  if (job.type !== 'transform' || !['ids', 'dataset'].includes(job.source_kind ?? '') || job.operations.length === 0) {
    return jobTitle(job)
  }
  const text = describeOperations(job.operations, options, fields)
  return text.charAt(0).toLocaleUpperCase() + text.slice(1)
}

export const canUndo = (job: JobView) =>
  changesFields(job) && job.rollback_job_id === null && isFinished(job.status) && (job.counts.succeeded ?? 0) > 0

export function JobEntry({ job, options, fields }: {
  job: JobView; options: FieldOptions; fields: CustomFieldDefinition[]
}) {
  const m = messages.jobs
  const title = jobSentence(job, options, fields)
  return <li className="space-y-3 px-4 py-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1 basis-72 space-y-1">
        <p className="break-words font-semibold">{title}</p>
        <p className="text-sm text-muted-foreground">{formatDateTime(job.created_at)}
          {job.schedule_id !== null && `, ${m.automatic.toLocaleLowerCase()}`}</p>
        {isFinished(job.status) ? <JobOutcome job={job} /> : <JobProgress job={job} />}
        {job.rollback_job_id !== null && <p className="text-sm">{m.undone}</p>}
      </div>
      <Link className={buttonVariants({ variant: 'ghost', size: 'sm' })} to={`/jobs/${job.id}`}
        aria-label={fillIn(m.detailLabel, { title })}>{m.seeDetail}</Link>
    </div>
    {canUndo(job) && <UndoJob jobId={job.id} />}
    {!!job.restorable && isFinished(job.status) && <PutBack jobId={job.id} />}
  </li>
}

export function JobsPage() {
  const m = messages.jobs
  const [page, setPage] = React.useState(1)
  const [view, setView] = React.useState<keyof typeof VIEWS>('all')
  const [scope, state] = VIEWS[view]
  const options = useFieldOptions()
  const fields = useCustomFields().data ?? []
  const query = useQuery({ queryKey: ['jobs', scope, state, page], queryFn: () => jobsApi.list(page, scope, state),
    refetchInterval: 3000, placeholderData: previous => previous })
  return <div className="mx-auto max-w-6xl space-y-6">
    <div className="space-y-1">
      <h1 className="text-2xl font-semibold">{m.title}</h1>
      <p className="text-sm text-muted-foreground">{m.subtitle}</p>
    </div>
    <div className="flex flex-wrap gap-2" role="group" aria-label={m.show}>
      {(Object.keys(VIEWS) as (keyof typeof VIEWS)[]).map(item => <Choice key={item} active={item === view}
        onClick={() => { setView(item); setPage(1) }}>{m.views[item]}</Choice>)}</div>
    {query.isPending && <p role="status">{messages.scans.loading}</p>}
    {query.error && <p role="alert">{errorMessage(query.error)}</p>}
    {query.data?.items.length === 0 && <p>{m.empty}</p>}
    {(query.data?.items.length ?? 0) > 0 && <ul className="divide-y rounded-lg border bg-card shadow-sm">
      {query.data?.items.map(job => <JobEntry key={job.id} job={job} options={options} fields={fields} />)}</ul>}
    <Pager page={page} pages={query.data?.page_count ?? 1} onChange={setPage} />
  </div>
}

function DocumentChanges({ job, documentId, options, fields }: {
  job: JobView; documentId: number; options: FieldOptions; fields: CustomFieldDefinition[]
}) {
  const [page, setPage] = React.useState(1)
  const query = useQuery({ queryKey: ['job-operations', job.id, documentId, page, job.status, job.processed],
    queryFn: () => jobsApi.operations(job.id, documentId, page), refetchInterval: isMoving(job.status) ? 2000 : false })
  if (query.error) return <p role="alert">{errorMessage(query.error)}</p>
  return <div className="space-y-2 rounded-md bg-muted/60 p-3">
    {query.data?.items.map(operation => <div key={operation.id}>
      <p className="break-words"><span className="text-muted-foreground">{labelled(keyLabel(operation.field_key, fields))}</span>
        {/* Left aside before anything was worked out: there is no new value to show. */}
        {(operation.written ?? operation.intended) === null ? messages.jobs.operationStatuses[operation.status as keyof typeof messages.jobs.operationStatuses] : <>
          <del className="text-muted-foreground">{plainValue(operation.field_key, operation.before, options)}</del>{' '}
          <span aria-hidden="true">→ </span><ins className="font-semibold no-underline">
            {plainValue(operation.field_key, operation.written ?? operation.intended, options)}</ins></>}</p>
      {operation.error && <p role="alert">{issueMessage(operation.error, operation.http_status)}</p>}
    </div>)}
    {job.type !== 'trash' && <p><Link className={LINK} to={`/documents/${documentId}`}>{messages.jobs.openDocument}</Link></p>}
    <Pager page={page} pages={query.data?.page_count ?? 1} onChange={setPage} />
  </div>
}

function Documents({ job, options, fields }: { job: JobView; options: FieldOptions; fields: CustomFieldDefinition[] }) {
  const m = messages.jobs
  const [page, setPage] = React.useState(1)
  const [status, setStatus] = React.useState('')
  const [open, setOpen] = React.useState<number | null>(null)
  const targets = useQuery({ queryKey: ['job-targets', job.id, page, status, job.status, job.processed],
    queryFn: () => jobsApi.targets(job.id, page, status), placeholderData: previous => previous,
    refetchInterval: isMoving(job.status) ? 2000 : false })
  return <section aria-label={m.documents} className="space-y-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-semibold">{m.documents}</h2>
      <select aria-label={m.show} className={inputClass} value={status}
        onChange={event => { setStatus(event.target.value); setPage(1); setOpen(null) }}>
        <option value="">{m.allOutcomes}</option>
        {Object.entries(m.outcomes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </div>
    {targets.error && <p role="alert">{errorMessage(targets.error)}</p>}
    <ul className="divide-y rounded-lg border bg-card">{targets.data?.items.map(target => <li key={target.document_id} className="space-y-3 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <p className="break-words font-medium">{target.title ?? messages.scans.unavailable}</p>
          <p className="text-muted-foreground">{target.status === 'succeeded' && (job.type === 'trash' || job.type === 'restore')
            ? m.outcomesOf[job.type] : m.outcomes[target.status]}</p>
          {target.title !== null && hasPaperlessPage(job.type, target.status)
            && <PaperlessLink documentId={target.document_id} title={target.title} />}
          {target.error && <p>{issueMessage(target.error, target.http_status)}</p>}
          {Object.entries(target.excluded_operations ?? {}).map(([field, reason]) =>
            <p key={field}>{labelled(keyLabel(field, fields), issueMessage(reason))}</p>)}
        </div>
        <Button size="sm" variant="outline" aria-expanded={open === target.document_id}
          aria-label={fillIn(m.seeChangeLabel, { title: target.title ?? '' })}
          onClick={() => setOpen(open === target.document_id ? null : target.document_id)}>{m.seeChange}</Button>
      </div>
      {open === target.document_id && <DocumentChanges job={job} documentId={target.document_id} options={options} fields={fields} />}
    </li>)}</ul>
    <Pager page={page} pages={targets.data?.page_count ?? 1} onChange={next => { setPage(next); setOpen(null) }} />
  </section>
}

export function JobPage() {
  const { jobId: rawId } = useParams()
  const jobId = Number(rawId)
  const m = messages.jobs
  const options = useFieldOptions()
  const fields = useCustomFields().data ?? []
  const [choosing, setChoosing] = React.useState(false)
  const query = useQuery({ queryKey: ['job', jobId], queryFn: () => jobsApi.detail(jobId),
    refetchInterval: current => isMoving(current.state.data?.status) ? 2000 : false })
  const job = query.data
  const rollbacks = useQuery({ queryKey: ['job-rollbacks', jobId, 1], queryFn: () => jobsApi.rollbacks(jobId, 1),
    enabled: job !== undefined && job.type !== 'rollback' })
  const refresh = async () => { await Promise.all([query.refetch(), rollbacks.refetch()]) }
  const restored = (rollbacks.data?.items ?? []).reduce((sum, item) => sum + (item.counts.succeeded ?? 0), 0)
  const undoable = job !== undefined && changesFields(job) && isFinished(job.status)
    && (job.counts.succeeded ?? 0) > restored && !rollbacks.data?.items.some(item => !isFinished(item.status))

  return <div className="mx-auto max-w-6xl space-y-6">
    <p><Link className={LINK} to="/jobs">{fillIn(messages.nav.back, { name: m.title })}</Link></p>
    {query.isLoading && <p role="status">{messages.scans.loading}</p>}
    {query.error && <p role="alert">{errorMessage(query.error)}</p>}
    {job && <>
      <div className="space-y-1">
        <h1 className="break-words text-2xl font-semibold">{jobSentence(job, options, fields)}</h1>
        <p className="text-sm text-muted-foreground">{formatDateTime(job.created_at)}
          {job.schedule_id !== null && `, ${m.automatic.toLocaleLowerCase()}`}, {m.statuses[job.status].toLocaleLowerCase()}</p>
      </div>
      {isFinished(job.status) ? <JobOutcome job={job} linked={false} /> : <JobProgress job={job} linked={false} />}
      {!isFinished(job.status) || job.status === 'cancelled' ? <JobControls job={job} refresh={refresh} /> : null}
      {job.counts.ambiguous > 0 && <p role="alert" className="rounded-md border border-amber-600 p-3 text-sm">{m.ambiguous}</p>}
      <div className="flex flex-wrap items-start gap-3">
        {!!job.restorable && isFinished(job.status) && <PutBack key={job.restorable} jobId={job.id} onDone={() => void refresh()} />}
        {undoable && !choosing && <UndoJob jobId={job.id} onDone={() => void refresh()} />}
        {!!job.retryable && <RetryJob jobId={job.id} onDone={() => void refresh()} />}
        {undoable && job.total > 1 && <Button variant="ghost" aria-expanded={choosing}
          onClick={() => setChoosing(!choosing)}>{m.someOnly}</Button>}
      </div>
      {undoable && choosing && <section aria-label={m.someOnly} className="rounded-lg border bg-card p-4">
        <UndoSome jobId={job.id} onDone={() => void refresh()} /></section>}
      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        {rollbacks.data?.items.map(item => <li key={item.id}><Link className={LINK} to={`/jobs/${item.id}`}>
          {m.undoLink} ({formatDateTime(item.created_at)})</Link></li>)}
        {job.rollback_of_job_id != null && <li><Link className={LINK} to={`/jobs/${job.rollback_of_job_id}`}>{m.original}</Link></li>}
        {job.retry_of_job_id != null && <li><Link className={LINK} to={`/jobs/${job.retry_of_job_id}`}>{m.original}</Link></li>}
        {job.retry_job_id != null && <li><Link className={LINK} to={`/jobs/${job.retry_job_id}`}>{m.retryLink}</Link></li>}
        {job.rule_id != null && <li><Link className={LINK} to={`/rules?rule=${job.rule_id}`}>{m.openAutomation}</Link></li>}
      </ul>
      <Documents job={job} options={options} fields={fields} />
      <details className="text-sm"><summary className="cursor-pointer text-muted-foreground focus-ring">{m.technical}</summary>
        <p className="mt-2">{fillIn(m.number, { id: job.id })}</p>
        <pre className="mt-2 overflow-x-auto rounded bg-muted p-3 text-xs">{JSON.stringify(
          { operations: job.operations, query: job.dataset_query }, null, 2)}</pre></details>
    </>}
  </div>
}
