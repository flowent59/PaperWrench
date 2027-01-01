import type { JobStatus, JobView, TargetStatus } from '@/api/types'
import { messages } from '@/i18n/messages'

const FINISHED: readonly JobStatus[] = ['completed', 'partial', 'failed', 'cancelled']
const MOVING: readonly JobStatus[] = ['pending', 'running', 'pausing', 'stopping']

/** The outcome is final. A paused or interrupted Job is not finished. */
export const isFinished = (status: JobStatus) => FINISHED.includes(status)

/** The state changes without any action, so the screen keeps asking. */
export const isMoving = (status: JobStatus | undefined) => status !== undefined && MOVING.includes(status)

/** Wrote values on documents, which can go back to what they were. */
export const changesFields = (job: Pick<JobView, 'type' | 'source_kind'>) =>
  (job.type === 'transform' || job.type === 'edit') && job.source_kind !== 'notes'

/** Paperless still has a page for it: it was not put in the trash, or it came back. */
export const hasPaperlessPage = (type: JobView['type'], outcome: TargetStatus) =>
  type === 'restore' ? outcome === 'succeeded' || outcome === 'unchanged' : type !== 'trash'

const DEFAULT_TITLE = 'Document transformation'

/** Titles the server writes are translated. A rule's name is kept. */
export function jobTitle(job: Pick<JobView, 'type' | 'source_kind' | 'rule_id' | 'title'>): string {
  const { titles } = messages.jobs
  if (job.type === 'rollback') return titles.rollback
  if (job.type === 'trash') return titles.trash
  if (job.type === 'restore') return titles.restore
  if (job.source_kind === 'notes') return titles.notes
  if (job.type === 'edit') return job.source_kind === 'duplicates' ? titles.copied : titles.edit
  if (job.source_kind === 'csv') return titles.csv
  if (job.source_kind === 'ai') return titles.ai
  return job.title === DEFAULT_TITLE && job.rule_id == null ? titles.transform : job.title
}
