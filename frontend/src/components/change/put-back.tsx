/** Take documents back out of the Paperless trash. Undoing asks nothing: it removes nothing. */

import { useMutation, useQueryClient } from '@tanstack/react-query'

import { jobsApi } from '@/api/client'
import type { JobView } from '@/api/types'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { messages } from '@/i18n/messages'

import { JobOutcome } from './follow'

/** Everything a removal or a restoration makes out of date. */
export const TRASH_QUERIES = ['jobs', 'job', 'job-rollbacks', 'job-targets', 'documents', 'document-history',
  'duplicate-group', 'duplicate-groups', 'duplicate-trash']

export function PutBack({ jobId, onDone }: { jobId: number; onDone?: (job: JobView) => void }) {
  const m = messages.change
  const cache = useQueryClient()
  const restore = useMutation({
    mutationFn: () => jobsApi.restore(jobId),
    onSuccess: job => onDone?.(job),
    // Even without an answer, something may be back.
    onSettled: () => Promise.all(TRASH_QUERIES.map(name => cache.invalidateQueries({ queryKey: [name] }))),
  })
  return <div className="space-y-2">
    {restore.data && <JobOutcome job={restore.data} />}
    {restore.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(restore.error)}</p>}
    {!restore.data && <Button variant="outline" disabled={restore.isPending} onClick={() => restore.mutate()}>
      {restore.isPending ? m.puttingBack : m.putBackAction}</Button>}
  </div>
}
