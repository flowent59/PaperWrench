/** Expected periodic documents and the periods that have none. */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'

import { expectationsApi } from '@/api/client'
import type { Expectation, ExpectationInput, GroupValue } from '@/api/types'
import { useFieldOptions } from '@/components/scans/fields'
import { ScanPanel } from '@/components/scans/scan-panel'
import { useScan } from '@/components/scans/use-scan'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { errorMessage } from '@/i18n/errors'
import { messages } from '@/i18n/messages'

import { Coverage } from './coverage'
import { ExpectationForm } from './form'
import { blankExpectation, type SaveAction } from './model'

function inputOf({ name, definition }: Expectation): ExpectationInput {
  return { name, definition }
}

function Results({ expectation, dirty, expectedGroups, onAddGroup }: {
  expectation: Expectation; dirty: boolean
  expectedGroups: GroupValue[]; onAddGroup: (value: GroupValue) => void
}) {
  const m = messages.expectations
  const control = useScan('expectation', expectation.id)
  return <>
    <Card><CardContent className="space-y-3 pt-6">
      {dirty && <p role="status" className="text-sm">{m.unsaved}</p>}
      <ScanPanel control={control} disabled={dirty}
        create={() => expectationsApi.startScan(expectation.id)} />
    </CardContent></Card>
    {control.scan?.status === 'complete' && <Coverage key={control.scan.id}
      expectationId={expectation.id} expectedGroups={expectedGroups} onAddGroup={onAddGroup} />}
  </>
}

export function ExpectationsPage() {
  const m = messages.expectations
  const queryClient = useQueryClient()
  const options = useFieldOptions()
  const listing = useQuery({ queryKey: ['expectations'], queryFn: expectationsApi.list })
  const [selectedId, setSelectedId] = React.useState<number | null>(null)
  const [draft, setDraft] = React.useState<ExpectationInput>(blankExpectation)
  const [formKey, setFormKey] = React.useState(0)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<unknown>(null)
  const selected = listing.data?.find(item => item.id === selectedId) ?? null
  const dirty = selected !== null && JSON.stringify(inputOf(selected)) !== JSON.stringify(draft)

  function open(expectation: Expectation | null) {
    setSelectedId(expectation?.id ?? null)
    setDraft(expectation ? inputOf(expectation) : blankExpectation())
    setFormKey(key => key + 1)
    setError(null)
  }

  function addGroup(value: GroupValue) {
    setDraft(current => ({ ...current, definition: {
      ...current.definition, expected_groups: [...current.definition.expected_groups, value],
    } }))
    setFormKey(key => key + 1)
  }

  async function run(action: SaveAction) {
    setBusy(true)
    setError(null)
    try {
      const saved = await action()
      await listing.refetch()
      open(saved)
      if (saved) await queryClient.invalidateQueries({ queryKey: ['coverage', saved.id] })
    } catch (cause) {
      setError(cause)
    } finally {
      setBusy(false)
    }
  }

  return <div className="space-y-6 p-6">
    <div>
      <h1 className="text-2xl font-semibold">{m.title}</h1>
      <p className="text-sm text-muted-foreground">{m.subtitle}</p>
    </div>
    <Card><CardContent className="space-y-3 pt-6">
      <h2 className="text-lg font-semibold">{m.list}</h2>
      {listing.data?.length === 0 && <p className="text-sm">{m.none}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant={selected === null ? 'default' : 'outline'} onClick={() => open(null)}>{m.new}</Button>
        {listing.data?.map(item => <Button key={item.id} aria-pressed={item.id === selectedId}
          variant={item.id === selectedId ? 'default' : 'outline'}
          onClick={() => open(item)}>{item.name}</Button>)}
      </div>
      {listing.isError && <p role="alert">{errorMessage(listing.error)}</p>}
      {options.error !== null && <p role="alert">{errorMessage(options.error)}</p>}
    </CardContent></Card>
    {selected && <Results key={selected.id} expectation={selected} dirty={dirty}
      expectedGroups={draft.definition.expected_groups}
      onAddGroup={addGroup} />}
    <ExpectationForm key={formKey} selected={selected} draft={draft} onChange={setDraft}
      options={options} busy={busy}
      onSave={() => void run(() => selectedId === null
        ? expectationsApi.create(draft) : expectationsApi.update(selectedId, draft))}
      onDelete={() => {
        if (selectedId !== null && window.confirm(m.confirmDelete)) {
          void run(async () => { await expectationsApi.remove(selectedId); return null })
        }
      }} />
    {error !== null && <p role="alert" className="text-sm text-destructive">{errorMessage(error)}</p>}
  </div>
}
