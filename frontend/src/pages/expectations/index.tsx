/** Documents that come back regularly, and the periods that have none. */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'

import { expectationsApi } from '@/api/client'
import type { Expectation, GroupValue } from '@/api/types'
import { useFieldOptions } from '@/components/scans/fields'
import { ScanPanel } from '@/components/scans/scan-panel'
import { useScan } from '@/components/scans/use-scan'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { labelled } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { Coverage } from './coverage'
import { ExpectationForm } from './form'

function Expected({ expectation, startNow, onChange }: {
  expectation: Expectation; startNow: boolean; onChange: () => void
}) {
  const m = messages.expectations
  const cache = useQueryClient()
  const control = useScan('expectation', expectation.id)
  const { scan, loaded, start } = control
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<unknown>(null)
  const started = React.useRef(false)
  const wanted = loaded && (scan === null || startNow)
  const create = () => expectationsApi.startScan(expectation.id)
  React.useEffect(() => {
    if (!wanted || started.current) return
    started.current = true
    void start(() => expectationsApi.startScan(expectation.id))
  }, [wanted, start, expectation.id])

  async function addGroup(value: GroupValue) {
    setBusy(true); setError(null)
    try {
      const { name, definition } = expectation
      await expectationsApi.update(expectation.id, { name, definition: {
        ...definition, expected_groups: [...definition.expected_groups, value] } })
      await cache.invalidateQueries({ queryKey: ['expectations'] })
      await start(create)
    } catch (cause) { setError(cause) }
    finally { setBusy(false) }
  }

  return <section aria-label={expectation.name} className="space-y-4 rounded-lg border bg-card p-4 shadow-sm sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <h2 className="min-w-0 break-words text-lg font-semibold">{expectation.name}</h2>
      <Button variant="ghost" size="sm" aria-label={labelled(m.change, expectation.name)} onClick={onChange}>{m.change}</Button>
    </div>
    {scan?.status === 'complete' && <Coverage key={scan.id} expectationId={expectation.id} name={expectation.name}
      busy={busy} onAddGroup={value => void addGroup(value)} />}
    {error !== null && <p role="alert" className="text-sm text-destructive">{errorMessage(error)}</p>}
    <ScanPanel compact control={control} create={create} />
  </section>
}

export function ExpectationsPage() {
  const m = messages.expectations
  const cache = useQueryClient()
  const options = useFieldOptions()
  const listing = useQuery({ queryKey: ['expectations'], queryFn: expectationsApi.list })
  const [editing, setEditing] = React.useState<Expectation | 'new' | null>(null)
  const [savedId, setSavedId] = React.useState<number | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<unknown>(null)
  const selected = editing === 'new' ? null : editing

  async function run(action: () => Promise<Expectation | null>) {
    setBusy(true); setError(null)
    try {
      const saved = await action()
      setSavedId(saved?.id ?? null)
      if (saved) await cache.invalidateQueries({ queryKey: ['coverage', saved.id] })
      await listing.refetch()
      setEditing(null)
    } catch (cause) { setError(cause) }
    finally { setBusy(false) }
  }

  if (editing !== null) return <div className="mx-auto max-w-4xl space-y-5">
    <h1 className="text-2xl font-semibold">{selected ? m.edit : m.createTitle}</h1>
    {options.error !== null && <p role="alert">{errorMessage(options.error)}</p>}
    <ExpectationForm key={selected?.id ?? 0} selected={selected} options={options} busy={busy}
      onCancel={() => { setError(null); setEditing(null) }}
      onSave={draft => void run(() => selected ? expectationsApi.update(selected.id, draft) : expectationsApi.create(draft))}
      onDelete={() => {
        if (selected && window.confirm(m.confirmDelete)) {
          void run(async () => { await expectationsApi.remove(selected.id); return null })
        }
      }} />
    {error !== null && <p role="alert" className="text-sm text-destructive">{errorMessage(error)}</p>}
  </div>

  return <div className="mx-auto max-w-6xl space-y-6">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">{m.title}</h1>
        <p className="text-sm text-muted-foreground">{m.subtitle}</p>
      </div>
      {(listing.data?.length ?? 0) > 0 && <Button onClick={() => setEditing('new')}>{m.new}</Button>}
    </div>
    {listing.isError && <p role="alert">{errorMessage(listing.error)}</p>}
    {listing.data?.length === 0 && <div className="space-y-4 rounded-lg border bg-card p-6">
      <p>{m.none}</p><Button onClick={() => setEditing('new')}>{m.newFirst}</Button></div>}
    {listing.data?.map(item => <Expected key={item.id} expectation={item} startNow={item.id === savedId}
      onChange={() => { setError(null); setEditing(item) }} />)}
  </div>
}
