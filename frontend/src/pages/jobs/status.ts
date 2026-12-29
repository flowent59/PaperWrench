import type { JobStatus, JobView } from '@/api/types'
import { messages } from '@/i18n/messages'

const FINISHED: readonly JobStatus[] = ['completed', 'partial', 'failed', 'cancelled']
const MOVING: readonly JobStatus[] = ['pending', 'running', 'pausing', 'stopping']

/** The outcome is final. A paused or interrupted Job is not finished. */
export const isFinished = (status: JobStatus) => FINISHED.includes(status)

/** The state changes without any action, so the screen keeps asking. */
export const isMoving = (status: JobStatus | undefined) => status !== undefined && MOVING.includes(status)

const DEFAULT_TITLE = 'Document transformation'

/** Titles the server writes are translated. A rule's name is kept. */
export function jobTitle(job: Pick<JobView, 'type' | 'source_kind' | 'rule_id' | 'title'>): string {
  const { titles } = messages.jobs
  if (job.type === 'rollback') return messages.rollback.linked
  if (job.type === 'edit') return titles.edit
  if (job.source_kind === 'csv') return titles.csv
  if (job.source_kind === 'ai') return titles.ai
  return job.title === DEFAULT_TITLE && job.rule_id == null ? titles.transform : job.title
}
