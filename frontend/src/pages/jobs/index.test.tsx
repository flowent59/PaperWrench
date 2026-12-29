import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { JobView, TargetView } from '@/api/types'
import { messages } from '@/i18n/messages'

import { JobsPage, JobPage } from '.'

const m = messages.jobs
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
    if (url.includes('/operations?')) return new Response(JSON.stringify(envelope([{
      id: 1, document_id: 7, field_kind: 'core', field_key: 'core:title', status: 'ambiguous',
      before: { kind: 'present', raw: 'Before' }, intended: { kind: 'present', raw: 'Intended' },
      written: null, rollback_candidate: false, error: 'PROCESS_INTERRUPTED',
    }])))
    if (url.includes('/targets?')) return new Response(JSON.stringify(envelope([target], 100)))
    if (url.includes('/jobs?')) return new Response(JSON.stringify(envelope([value], 100)))
    if (url.includes('/rollbacks?')) return new Response(JSON.stringify(envelope(value.rollback_job_id ? [{
      ...value, id: 2, type: 'rollback', rollback_of_job_id: value.id,
      rollback_counts: { selected: 2, restored: 1, skipped: 0, conflicted: 1 },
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

describe('durable History', () => {
  it('shows partial and ambiguous outcomes, actual operation evidence and an explicit rollback preview action', async () => {
    setup()
    await screen.findByText(m.ambiguous)
    expect(screen.getByRole('progressbar', { name: m.progress })).toHaveAttribute('value', '2')
    fireEvent.click(await screen.findByRole('button', { name: m.inspect }))
    const details = await screen.findByRole('region', { name: m.operations })
    await within(details).findByText('Before', { selector: 'dd' })
    expect(within(details).getByText('Intended', { selector: 'dd' })).toBeInTheDocument()
    expect(within(details).getByText(m.noProvenance)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Preview rollback' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Create rollback Job' })).not.toBeInTheDocument()
  })

  it('loads server target pages and status filters', async () => {
    const { fetchMock } = setup()
    await waitFor(() => expect(screen.getByRole('button', { name: m.next })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: m.next }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('page=2&page_size=25'))).toBe(true))
    fireEvent.change(screen.getByLabelText(m.show), { target: { value: 'ambiguous' } })
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('page=1&page_size=25&status=ambiguous'))).toBe(true))
  })

  it('refetches durable state after remount and resumes only on explicit action', async () => {
    const first = setup('/jobs/1', { ...job, status: 'interrupted', resumable: true, processed: 1 })
    await screen.findByText(m.interrupted)
    expect(first.fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
    first.view.unmount()
    const second = setup('/jobs/1', { ...job, status: 'interrupted', resumable: true, processed: 1 })
    fireEvent.click(await screen.findByRole('button', { name: m.resume }))
    await screen.findByText(new RegExp(m.statuses.running, 'i'))
    expect(second.fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/resume'))).toHaveLength(1)
  })

  it('paginates History without loading all Jobs', async () => {
    const { fetchMock } = setup('/jobs')
    await screen.findByRole('link', { name: 'Document transformation #1' })
    fireEvent.click(screen.getByRole('button', { name: m.next }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/jobs?page=2&page_size=25&scope=bulk&state=all'))).toBe(true))
  })

  it('pauses, resumes and reports each stored state', async () => {
    const { fetchMock } = setup('/jobs/1', { ...job, status: 'running', processed: 1, pausable: true, stoppable: true })
    fireEvent.click(await screen.findByRole('button', { name: m.pause }))
    await screen.findByText(m.states.paused)
    expect(screen.queryByRole('button', { name: m.pause })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: m.resume }))
    await screen.findByText(new RegExp(m.statuses.running, 'i'))
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').map(([url]) => String(url)))
      .toEqual(['/api/v1/jobs/1/pause', '/api/v1/jobs/1/resume'])
  })

  it('stops only after a confirmation that keeps restoring and the schedule separate', async () => {
    const { fetchMock } = setup('/jobs/1', { ...job, status: 'running', processed: 1, stoppable: true, schedule_id: 4 })
    fireEvent.click(await screen.findByRole('button', { name: m.stop }))
    const confirmation = screen.getByRole('region', { name: m.stopTitle })
    expect(confirmation).toHaveTextContent(m.stopHelp)
    expect(confirmation).toHaveTextContent(m.stopSchedule)
    fireEvent.click(within(confirmation).getByRole('button', { name: m.keepGoing }))
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: m.stop }))
    fireEvent.click(screen.getByRole('button', { name: m.stopConfirm }))
    await screen.findByText(m.states.cancelled)
    expect(screen.queryByRole('button', { name: m.stop })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Preview rollback' })).toBeInTheDocument()
  })

  it('lists Inspector edits on request and names Jobs in the active language', async () => {
    const { fetchMock } = setup('/jobs', { ...job, type: 'edit', title: 'Inspector edit' })
    await screen.findByRole('link', { name: `${m.titles.edit} #1` })
    fireEvent.change(screen.getByLabelText(m.scope), { target: { value: 'edits' } })
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('&scope=edits&state=all'))).toBe(true))
    fireEvent.change(screen.getByLabelText(m.status), { target: { value: 'active' } })
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('&scope=edits&state=active'))).toBe(true))
  })

  it('links original and rollback History and never offers recursive rollback', async () => {
    const first = setup('/jobs/1', { ...job, rollback_job_id: 2 })
    expect((await screen.findAllByRole('link', { name: 'Rollback Job #2' }))[0]).toHaveAttribute('href', '/jobs/2')
    const history = screen.getByRole('region', { name: messages.rollback.history })
    await within(history).findByRole('link', { name: 'Rollback Job #2' })
    expect(history).toHaveTextContent(/Selected: 2/)
    expect(history).toHaveTextContent(/Conflicted: 1/)
    expect(screen.getByRole('button', { name: 'Preview rollback' })).toBeInTheDocument()
    first.view.unmount()
    setup('/jobs/2', { ...job, id: 2, type: 'rollback', rollback_of_job_id: 1 })
    expect(await screen.findByRole('link', { name: 'Original Job #1' })).toHaveAttribute('href', '/jobs/1')
    expect(screen.queryByRole('button', { name: 'Preview rollback' })).not.toBeInTheDocument()
  })
})
