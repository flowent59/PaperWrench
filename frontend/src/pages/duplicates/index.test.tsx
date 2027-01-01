import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { DuplicatePlan, DuplicatePlanMember, DuplicateReview } from '@/api/types'
import { job, mockApi, renderPage, scan, type Call } from '@/components/scans/test-utils'

import { messages } from '@/i18n/messages'

import { DuplicatesPage } from './index'
import { sameFiles } from './model'

const done = scan({ kind: 'duplicates', target_id: 0, summary: { groups: 1, documents: 2 } })
const open: DuplicateReview = { state: 'open', decision: null, reference_document_id: null }
const member = (id: number, title: string, amount: string) => ({
  document_id: id, available: true, title, original_file_name: `${title}.pdf`,
  correspondent: { id: 5, name: 'Bank' }, document_type: null, added: '2026-12-01T10:00:00Z',
  values: { title, amount, date: '2026-11-30' }, identical_to: [] as number[],
})

afterEach(() => vi.unstubAllGlobals())

const m = messages.duplicates

describe('duplicates workshop', () => {
  it('asks for the fields a combination needs before searching', async () => {
    const calls = mockApi({
      'GET /scans/latest': null,
      'POST /duplicates/scans': { ...done, status: 'running' },
      'POST /scans/scan-1/advance': done,
      'GET /duplicates/scans/scan-1/groups': { items: [], page: 1, page_size: 10, total: 0,
        page_count: 0, counts: {} },
    })
    renderPage(<DuplicatesPage />)
    fireEvent.click(await screen.findByLabelText(m.combinations.reference))
    const start = screen.getByRole('button', { name: messages.scans.start })
    expect(start).toBeDisabled()
    await screen.findByRole('option', { name: 'Invoice number' })
    fireEvent.change(screen.getByLabelText(m.referenceField), { target: { value: 'custom_field:1' } })
    expect(start).toBeEnabled()
    fireEvent.click(start)
    expect(await screen.findByText(`✓ ${m.noCandidates}`)).toBeInTheDocument()
    expect(calls.find(call => call.path === '/duplicates/scans')?.body).toMatchObject({ criteria: {
      combinations: [['reference'], ['date', 'title'], ['correspondent', 'title']],
      reference_field: { source: 'custom_field', field_id: 1 }, amount_field: null,
    } })
  })

  /** A server that holds one group and applies what it is asked. */
  function server(members: ReturnType<typeof member>[], plan: Partial<DuplicatePlan> = {}, change = {}) {
    let review = open
    let left = members
    const reviewed = (item: { document_id: number; title: string | null }): DuplicatePlanMember => ({
      document_id: item.document_id, title: item.title ?? '', revision: `r${item.document_id}`, information: 2,
      shared: false, extras: [] })
    const shown = () => members.map(item => left.includes(item) ? item : { ...item, available: false, title: null })
    return mockApi({
      'GET /scans/latest': done,
      'GET /metadata/custom-fields': [],
      'GET /duplicates/scans/scan-1/search': { query: {}, criteria: {
        combinations: [['date', 'title']], reference_field: null, amount_field: null,
        date_field: { source: 'core', name: 'created' } } },
      'GET /duplicates/scans/scan-1/groups': ({ path }: Call) => {
        const listed = review.state === 'open' || !path.includes('state=todo')
        return { items: listed ? [{ key: 'abc', size: members.length, oversized: false,
          titles: shown().map(item => item.title), review }] : [],
        page: 1, page_size: 10, total: 1, page_count: 1, counts: { [review.state]: 1 } }
      },
      'GET /duplicates/scans/scan-1/groups/abc': () => ({ key: 'abc', size: members.length, outdated: false, review,
        members: shown(), reasons: [{ combination: ['date', 'title'], document_ids: members.map(item => item.document_id) }] }),
      'PUT /duplicates/scans/scan-1/groups/abc/review': ({ body }: Call) => {
        const { decision } = body as { decision: 'duplicates' | 'not_duplicates' }
        review = { state: decision, decision, reference_document_id: null }
        return review
      },
      'GET /duplicates/scans/scan-1/groups/abc/trash': ({ path }: Call) => {
        const keep = Number(/keep=(\d+)/u.exec(path)?.[1] ?? 0)
        return { keep: keep || 8, reason: keep ? 'chosen' : 'most_recent', can_delete: true,
          members: left.map(reviewed), ...plan }
      },
      'POST /duplicates/scans/scan-1/groups/abc/trash': ({ body }: Call) => {
        const gone = (body as { trash: { document_id: number }[] }).trash.map(item => item.document_id)
        left = left.filter(item => !gone.includes(item.document_id))
        return job({ id: 40, type: 'trash', source_kind: 'duplicates', restorable: 1, ...change })
      },
      'POST /jobs/40/restore': () => {
        left = members
        return job({ id: 41, type: 'restore', source_kind: 'duplicates' })
      },
    })
  }
  const pair = [member(7, 'Statement', 'EUR10.00'), member(8, 'Statement (2)', 'EUR10.00')]
  const sent = (calls: Call[], path: string) => calls.filter(call => call.method === 'POST' && call.path.endsWith(path))

  it('compares a group and goes on when the documents are different', async () => {
    const calls = server(pair)
    renderPage(<DuplicatesPage />)
    expect(await screen.findByLabelText(m.combinations.date_title)).toBeChecked()
    expect(screen.getByLabelText(m.combinations.correspondent_title)).not.toBeChecked()
    // The first pair is asked about without choosing it.
    const question = await screen.findByRole('region', { name: m.question })
    expect(await within(question).findByText('Why they are alike: same date, same title.')).toBeInTheDocument()
    // The file names differ, the amounts do not.
    expect(within(question).getAllByText(m.rows.file)[0]?.parentElement).toHaveTextContent('different')
    expect(within(question).getAllByText(m.rows.amount)[0]?.parentElement).not.toHaveTextContent('different')
    expect(within(question).queryByText(m.keepQuestion)).not.toBeInTheDocument()

    fireEvent.click(within(question).getByRole('button', { name: m.markDifferent }))
    expect(await screen.findByText(m.noted)).toBeInTheDocument()
    expect(calls.find(call => call.method === 'PUT')?.body)
      .toEqual({ decision: 'not_duplicates', reference_document_id: null })
  })

  it('keeps one copy after one confirmation, and puts the other back', async () => {
    const calls = server(pair, { members: [
      { document_id: 7, title: 'Statement', revision: 'r7', information: 3, shared: true, extras: [
        { field_key: 'core:notes', value: { kind: 'present', raw: 'Paid' }, kept: null, copyable: true },
        { field_key: 'core:archive_serial_number', value: { kind: 'present', raw: 12 }, kept: null, copyable: false },
      ] },
      { document_id: 8, title: 'Statement (2)', revision: 'r8', information: 3, shared: false, extras: [] },
    ] })
    renderPage(<DuplicatesPage />)
    fireEvent.click(await screen.findByRole('button', { name: m.markDuplicates }))
    // The group stays, although it has left the list of questions.
    expect(await screen.findByRole('radio', { name: /Statement \(2\) \(copy 2\).*Suggested: the most recent/ })).toBeChecked()
    const removal = screen.getByRole('region', { name: m.toTrash })
    expect(within(removal).getByText('Statement (copy 1)')).toBeInTheDocument()
    expect(within(removal).getByText('Paid')).toBeInTheDocument()
    expect(within(removal).getByText('12').closest('li')).toHaveTextContent(m.notCopied)
    expect(within(removal).getByText(/belongs to someone else/)).toBeInTheDocument()
    expect(within(removal).getByRole('checkbox', { name: new RegExp(m.copyFirst) })).toBeChecked()

    await waitFor(() => expect(screen.getByRole('button', { name: 'Move 1 copy to the trash' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Move 1 copy to the trash' }))
    const dialog = screen.getByRole('dialog', { name: 'Move this document to the trash?' })
    expect(dialog).toHaveTextContent('Statement (copy 1)')
    expect(dialog).toHaveTextContent('Kept: Statement (2) (copy 2)')
    expect(sent(calls, '/trash')).toHaveLength(0)
    fireEvent.click(within(dialog).getByRole('button', { name: m.trashConfirm }))
    expect(await screen.findByText('Done: 1 document moved to the trash.')).toBeInTheDocument()
    expect(sent(calls, '/trash').map(call => call.body)).toEqual([{ keep: { document_id: 8, revision: 'r8' },
      trash: [{ document_id: 7, revision: 'r7' }], copy_missing: true }])

    fireEvent.click(screen.getByRole('button', { name: messages.change.putBackAction }))
    expect(await screen.findByText(m.keepQuestion)).toBeInTheDocument()
    expect(sent(calls, '/jobs/40/restore')).toHaveLength(1)
  })

  it('lets a group of three keep two, and says when something went wrong', async () => {
    const calls = server([...pair, member(9, 'Statement', 'EUR10.00')], {}, {
      status: 'cancelled', restorable: 0, total: 1, counts: { succeeded: 0, permission: 1 } })
    renderPage(<DuplicatesPage />)
    fireEvent.click(await screen.findByRole('button', { name: m.markDuplicates }))
    fireEvent.click(await screen.findByRole('radio', { name: /copy 1/ }))
    await waitFor(() => expect(screen.getByRole('radio', { name: /copy 1/ })).toBeChecked())
    fireEvent.click(screen.getByRole('checkbox', { name: 'Statement (copy 3)' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Move 1 copy to the trash' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: 'Move 1 copy to the trash' }))
    fireEvent.click(screen.getByRole('button', { name: m.trashConfirm }))
    expect(await screen.findByText(messages.jobs.nothingDone)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: messages.change.why })).toHaveAttribute('href', '/jobs/40')
    expect(sent(calls, '/trash')[0]?.body).toEqual({ keep: { document_id: 7, revision: 'r7' },
      trash: [{ document_id: 8, revision: 'r8' }], copy_missing: false })
    expect(screen.queryByRole('button', { name: messages.change.putBackAction })).not.toBeInTheDocument()
  })

  it('offers no removal to an account that may not delete', async () => {
    server(pair, { can_delete: false })
    renderPage(<DuplicatesPage />)
    fireEvent.click(await screen.findByRole('button', { name: m.markDuplicates }))
    expect(await screen.findByText(m.cannotDelete)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /to the trash/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: m.keepAll }))
    expect(await screen.findByText(m.noted)).toBeInTheDocument()
  })

  it('says which documents have the same file, and who noticed it', async () => {
    const files = (...identical: number[][]) => identical.map((identical_to, index) => (
      { ...member(7 + index, 'Lease', 'EUR10.00'), identical_to }))
    expect(sameFiles(files([8], [], []))).toEqual({ groups: [[1, 2]], others: [3] })
    expect(sameFiles(files([8], [7, 9], [8]))).toEqual({ groups: [[1, 2, 3]], others: [] })

    server(files([8], [7], []))
    const { unmount } = renderPage(<DuplicatesPage />)
    expect(await screen.findByText('Copies 1 and 2 have exactly the same file.')).toBeInTheDocument()
    expect(screen.getByText(m.sameFileWhere)).toBeInTheDocument()
    expect(screen.getByText(/^Copy 3 has another file/)).toBeInTheDocument()
    unmount()
    server(files([], []))
    renderPage(<DuplicatesPage />)
    expect(await screen.findByText(m.noSameFile)).toBeInTheDocument()
    expect(screen.queryByText(m.sameFileWhere)).not.toBeInTheDocument()
  })
})
