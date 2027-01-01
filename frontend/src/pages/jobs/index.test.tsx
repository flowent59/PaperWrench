import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { JobView, TargetView } from '@/api/types'
import { fillIn } from '@/i18n/format'
import { capabilities, CUSTOM_FIELDS, PICKER_FIELDS, preview, retitled, rowsPage } from '@/components/scans/test-utils'
import { messages } from '@/i18n/messages'

import { JobsPage, JobPage, jobSentence } from '.'
import { hasPaperlessPage } from './status'

const m = messages.jobs
const change = messages.change
const job: JobView = { id: 1, type: 'transform', rollback_of_job_id: null, rollback_job_id: null, title: 'Document transformation', status: 'partial', total: 2, processed: 2,
  counts: { pending: 0, reading: 0, writing: 0, succeeded: 1, unchanged: 0, conflict: 0, permission: 0,
    missing: 0, failed: 0, ambiguous: 1, cancelled: 0 }, source_kind: 'ids', dataset_query: null, operations: [],
  preview: null, created_at: '2026-09-24T10:00:00Z', started_at: '2026-09-24T10:00:01Z',
  finished_at: '2026-09-24T10:00:02Z', resumable: false, pausable: false, stoppable: false, schedule_id: null }
const target: TargetView = { document_id: 7, position: 0, title: 'Vacations', status: 'ambiguous',
  error: 'PROCESS_INTERRUPTED', http_status: null, attempts: 1, started_at: job.started_at, finished_at: job.finished_at }
const envelope = <T,>(items: T[], total = items.length) => ({ items, total, page: 1, page_size: 25, page_count: Math.ceil(total / 25) })

function setup(path = '/jobs/1', value = job) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/filters/capabilities')) return new Response(JSON.stringify(capabilities(PICKER_FIELDS)))
    if (url.includes('/metadata/')) return new Response('[]')
    if (url.endsWith('/rollback-preview')) return new Response(JSON.stringify(preview()))
    if (url.includes('/previews/p1')) return new Response(JSON.stringify(rowsPage([retitled(7, 'After', 'Before')])))
    if (url.includes('/rollback-candidates?')) return new Response(JSON.stringify(envelope([
      { document_id: 7, title: 'Vacations', status: 'available' }, { document_id: 8, title: 'Moved', status: 'conflict' }])))
    if (url.endsWith('/rollback')) return new Response(JSON.stringify({ ...job, id: 2, type: 'rollback', rollback_of_job_id: 1, status: 'completed' }))
    if (url.endsWith('/jobs/2') && value.id === 1) return new Response(JSON.stringify({ ...job, id: 2, type: 'rollback', rollback_of_job_id: 1, status: 'completed' }))
    if (url.includes('/operations?')) return new Response(JSON.stringify(envelope([{
      id: 1, document_id: 7, field_kind: 'core', field_key: 'core:title', status: 'ambiguous',
      before: { kind: 'present', raw: 'Before' }, intended: { kind: 'present', raw: 'Intended' },
      written: null, rollback_candidate: false, error: 'PROCESS_INTERRUPTED',
    }])))
    if (url.includes('/targets?')) return new Response(JSON.stringify(envelope([target], 100)))
    if (url.includes('/jobs?')) return new Response(JSON.stringify(envelope([value], 100)))
    if (url.includes('/rollbacks?')) return new Response(JSON.stringify(envelope(value.rollback_job_id ? [{
      ...value, id: 2, type: 'rollback', rollback_of_job_id: value.id,
      counts: { ...job.counts, succeeded: 0 },
    }] : [])))
    if (url.endsWith('/resume') && init?.method === 'POST') value = { ...value, status: 'running', resumable: false }
    if (url.endsWith('/pause') && init?.method === 'POST') value = { ...value, status: 'paused', resumable: true, pausable: false }
    if (url.endsWith('/stop') && init?.method === 'POST') value = { ...value, status: 'cancelled', pausable: false, stoppable: false }
    return new Response(JSON.stringify(value))
  })
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/jobs" element={<JobsPage />} /><Route path="/jobs/:jobId" element={<JobPage />} />
  </Routes></MemoryRouter></QueryClientProvider>)
  return { fetchMock, view }
}

afterEach(() => vi.unstubAllGlobals())

const posts = (fetchMock: ReturnType<typeof setup>['fetchMock']) =>
  fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => String(url).replace('/api/v1', ''))

describe('history', () => {
  it('says how it went, what is uncertain and what changed on a document', async () => {
    setup()
    await screen.findByText(m.ambiguous)
    expect(screen.getByText(change.done(1, '1'))).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: change.why })).not.toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: fillIn(m.seeChangeLabel, { title: 'Vacations' }) }))
    expect((await screen.findByText('Before')).tagName).toBe('DEL')
    expect(screen.getByText('Intended').tagName).toBe('INS')
  })

  it('links to Paperless only what is not in its trash', async () => {
    expect(hasPaperlessPage('edit', 'ambiguous')).toBe(true)
    expect(hasPaperlessPage('restore', 'succeeded')).toBe(true)
    expect(hasPaperlessPage('restore', 'failed')).toBe(false)
    const connected = async (type: JobView['type']) => {
      const { fetchMock, view } = setup('/jobs/1', { ...job, type })
      const original = fetchMock.getMockImplementation()!
      fetchMock.mockImplementation(async (...call) => String(call[0]).endsWith('/system/paperless')
        ? new Response(JSON.stringify({ configured: true, public_url: 'https://example.org' })) : original(...call))
      return view
    }
    const label = fillIn(messages.documentPreview.paperlessLabel, { name: 'Vacations (#7)' })
    const view = await connected('edit')
    expect(await screen.findByRole('link', { name: label })).toBeInTheDocument()
    view.unmount()
    await connected('trash')
    await screen.findByText('Vacations')
    expect(screen.queryByRole('link', { name: label })).not.toBeInTheDocument()
  })

  it('does not invent a new value for a document left aside', async () => {
    const { fetchMock } = setup()
    const original = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (...call) => String(call[0]).includes('/operations?')
      ? new Response(JSON.stringify(envelope([{ id: 1, field_key: 'core:title', status: 'failed', before: null, intended: null,
        written: null, error: 'TEMPLATE_UNRESOLVED', http_status: null, attempts: 0 }]))) : original(...call))
    fireEvent.click(await screen.findByRole('button', { name: fillIn(m.seeChangeLabel, { title: 'Vacations' }) }))
    expect(await screen.findByText(new RegExp(m.operationStatuses.failed))).toBeInTheDocument()
    expect(screen.queryByText(change.empty)).not.toBeInTheDocument()
  })

  it('undoes everything after showing it and one confirmation', async () => {
    const { fetchMock } = setup()
    fireEvent.click(await screen.findByRole('button', { name: change.undo }))
    const question = await screen.findByRole('group', { name: change.undo })
    expect(question).toHaveTextContent(change.undoAsk(1, '1'))
    expect(question).toHaveTextContent(change.race)
    await within(question).findByText('After')
    expect(posts(fetchMock)).toEqual(['/jobs/1/rollback-preview'])
    fireEvent.click(within(question).getByRole('button', { name: change.undoYes }))
    expect(await screen.findByText(change.restored(1, '1'))).toBeInTheDocument()
    const sent = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/jobs/1/rollback'))
    expect(JSON.parse(String(sent?.[1]?.body))).toMatchObject({ preview_id: 'p1', preview_token: 'secret',
      acknowledge: true, acknowledge_external_race: true })
  })

  it('leaves everything alone when the answer is no', async () => {
    const { fetchMock } = setup()
    fireEvent.click(await screen.findByRole('button', { name: change.undo }))
    fireEvent.click(await screen.findByRole('button', { name: change.no }))
    expect(await screen.findByRole('button', { name: change.undo })).toBeInTheDocument()
    expect(posts(fetchMock)).toEqual(['/jobs/1/rollback-preview'])
    await waitFor(() => expect(fetchMock.mock.calls.some(([url, init]) =>
      String(url).endsWith('/previews/p1') && init?.method === 'DELETE')).toBe(true))
  })

  it('undoes only the ticked documents, never one that changed since', async () => {
    const { fetchMock } = setup()
    fireEvent.click(await screen.findByRole('button', { name: m.someOnly }))
    const some = await screen.findByRole('region', { name: m.someOnly })
    expect(await within(some).findByRole('checkbox', { name: /Moved/ })).toBeDisabled()
    fireEvent.click(within(some).getByRole('checkbox', { name: 'Vacations' }))
    fireEvent.click(within(some).getByRole('button', { name: change.undo }))
    await within(some).findByRole('group', { name: change.undo })
    const sent = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/rollback-preview'))
    expect(JSON.parse(String(sent?.[1]?.body))).toEqual({ document_ids: [7] })
  })

  it('loads server target pages and result filters', async () => {
    const { fetchMock } = setup()
    const next = messages.scans.next
    await waitFor(() => expect(screen.getByRole('button', { name: next })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: next }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('page=2&page_size=25'))).toBe(true))
    fireEvent.change(screen.getByLabelText(m.show), { target: { value: 'ambiguous' } })
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('page=1&page_size=25&status=ambiguous'))).toBe(true))
  })

  it('refetches durable state after remount and resumes only on explicit action', async () => {
    const first = setup('/jobs/1', { ...job, status: 'interrupted', resumable: true, processed: 1 })
    await screen.findByText(m.interrupted)
    expect(posts(first.fetchMock)).toEqual([])
    first.view.unmount()
    const second = setup('/jobs/1', { ...job, status: 'interrupted', resumable: true, processed: 1 })
    fireEvent.click(await screen.findByRole('button', { name: m.resume }))
    await screen.findByText(/in progress$/u)
    expect(posts(second.fetchMock)).toEqual(['/jobs/1/resume'])
  })

  it('pauses, resumes and reports each stored state', async () => {
    const { fetchMock } = setup('/jobs/1', { ...job, status: 'running', processed: 1, pausable: true, stoppable: true })
    fireEvent.click(await screen.findByRole('button', { name: m.pause }))
    await screen.findByText(m.states.paused)
    expect(screen.queryByRole('button', { name: m.pause })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: m.resume }))
    await screen.findByText(/in progress$/u)
    expect(posts(fetchMock)).toEqual(['/jobs/1/pause', '/jobs/1/resume'])
  })

  it('stops only after a confirmation that keeps the automation separate', async () => {
    const { fetchMock } = setup('/jobs/1', { ...job, status: 'running', processed: 1, stoppable: true, schedule_id: 4 })
    fireEvent.click(await screen.findByRole('button', { name: m.stop }))
    const confirmation = screen.getByRole('region', { name: m.stopTitle })
    expect(confirmation).toHaveTextContent(m.stopHelp)
    expect(confirmation).toHaveTextContent(m.stopSchedule)
    fireEvent.click(within(confirmation).getByRole('button', { name: m.keepGoing }))
    expect(posts(fetchMock)).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: m.stop }))
    fireEvent.click(screen.getByRole('button', { name: m.stopConfirm }))
    await screen.findByText(m.states.cancelled)
    expect(screen.queryByRole('button', { name: m.stop })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: change.undo })).toBeInTheDocument()
  })

  it('lists changes as sentences, one page at a time, with simple views', async () => {
    const { fetchMock } = setup('/jobs', { ...job, operations: [
      { operation: 'set', field: { source: 'core', name: 'title' }, value: 'New' }] })
    expect(await screen.findByRole('link', { name: /See details: Set Title to “New”/ })).toHaveAttribute('href', '/jobs/1')
    expect(screen.getByRole('link', { name: change.why })).toHaveAttribute('href', '/jobs/1')
    fireEvent.click(screen.getByRole('button', { name: messages.scans.next }))
    const listed = (end: string) => waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith(end))).toBe(true))
    await listed('/jobs?page=2&page_size=25&scope=all&state=all')
    fireEvent.click(screen.getByRole('button', { name: m.views.edits }))
    await listed('/jobs?page=1&page_size=25&scope=edits&state=all')
    fireEvent.click(screen.getByRole('button', { name: m.views.active }))
    await listed('/jobs?page=1&page_size=25&scope=all&state=active')
  })

  it('names a change after its automation, or after what it did', () => {
    const options = { fields: PICKER_FIELDS, grouping: undefined, error: null, references: { tag: [{ id: 3, name: 'Paid' }] } }
    const tagged: JobView = { ...job, operations: [{ operation: 'tags_delta', field: { source: 'core', name: 'tags' }, add: [3], remove: [] }] }
    expect(jobSentence(tagged, options, CUSTOM_FIELDS)).toBe('Add the tag Paid')
    expect(jobSentence({ ...tagged, rule_name: 'Paid bills' }, options, CUSTOM_FIELDS)).toBe('Paid bills')
    expect(jobSentence({ ...tagged, type: 'edit' }, options, CUSTOM_FIELDS)).toBe(m.titles.edit)
  })

  it('links a change and its undo, and never undoes an undo', async () => {
    const first = setup('/jobs/1', { ...job, rollback_job_id: 2 })
    expect(await screen.findByRole('link', { name: new RegExp(m.undoLink) })).toHaveAttribute('href', '/jobs/2')
    // That undo put nothing back: another one is still possible.
    expect(screen.getByRole('button', { name: change.undo })).toBeInTheDocument()
    first.view.unmount()
    setup('/jobs/2', { ...job, id: 2, type: 'rollback', rollback_of_job_id: 1 })
    expect(await screen.findByRole('link', { name: m.original })).toHaveAttribute('href', '/jobs/1')
    expect(screen.queryByRole('button', { name: change.undo })).not.toBeInTheDocument()
  })
})
