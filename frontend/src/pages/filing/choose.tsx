import { useState } from 'react'

import { filingApi } from '@/api/client'
import { useCustomFields, useDocumentTypes, useTags } from '@/api/queries'
import type { DatasetQuery, FilingView } from '@/api/types'
import { DocumentPicker } from '@/components/document-picker'
import { useFieldOptions } from '@/components/scans/fields'
import { useScopeReady } from '@/components/scans/use-scope-ready'
import { Button } from '@/components/ui/button'
import { Step } from '@/components/ui/choice'
import { errorMessage } from '@/i18n/errors'
import { messages } from '@/i18n/messages'

import { FILLABLE, isOpen, MAX_FIELDS, withoutType } from './model'

export function ChooseDocuments({ onStarted }: { onStarted: (filing: FilingView) => void }) {
  const m = messages.filing
  const options = useFieldOptions()
  const hasTypes = (useDocumentTypes().data?.length ?? 0) > 0
  const hasTags = (useTags().data?.length ?? 0) > 0
  const fields = (useCustomFields().data ?? []).filter(field => FILLABLE.includes(field.data_type))
  const [query, setQuery] = useState<DatasetQuery>(() => withoutType(options.fields))
  const [types, setTypes] = useState(hasTypes)
  const [tags, setTags] = useState(hasTags)
  const [fieldIds, setFieldIds] = useState<number[]>([])
  const [replace, setReplace] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ready = useScopeReady(query)

  async function start() {
    setBusy(true); setError('')
    try {
      const { filing } = await filingApi.start({
        targets: { source: 'dataset', query }, types, tags, field_ids: fieldIds, replace })
      if (isOpen(filing)) onStarted(filing)
      else setError(m.nothing)
    } catch (cause) { setError(errorMessage(cause)) } finally { setBusy(false) }
  }

  return <>
    <Step number={1} title={m.documents}>
      <p className="text-sm text-muted-foreground">{m.documentsHelp}</p>
      <DocumentPicker query={query} onChange={setQuery} title={null} disabled={busy} />
    </Step>
    <Step number={2} title={m.what}>
      <div className="space-y-2">
        {hasTypes && <Tick label={m.types} checked={types} onChange={setTypes} />}
        {hasTags && <Tick label={m.tags} checked={tags} onChange={setTags} />}
      </div>
      {fields.length > 0 && <fieldset className="space-y-2">
        <legend className="font-medium">{m.fields}</legend>
        <p className="text-sm text-muted-foreground">{m.fieldsHelp}</p>
        <div className="grid gap-2 sm:grid-cols-2">{fields.map(field => <Tick key={field.id} label={field.name}
          checked={fieldIds.includes(field.id)}
          disabled={!fieldIds.includes(field.id) && fieldIds.length >= MAX_FIELDS}
          onChange={on => setFieldIds(ids => on ? [...ids, field.id] : ids.filter(id => id !== field.id))} />)}</div>
      </fieldset>}
      <details className="rounded-md border p-3 text-sm">
        <summary className="cursor-pointer">{m.advanced}</summary>
        <div className="mt-3 space-y-1">
          <Tick label={m.replace} checked={replace} onChange={setReplace} />
          <p className="text-muted-foreground">{m.replaceHelp}</p>
        </div>
      </details>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <Button disabled={busy || !ready || !(types || tags || fieldIds.length > 0)} onClick={() => void start()}>
        {busy ? m.preparing : m.prepare}</Button>
    </Step>
  </>
}

function Tick({ label, checked, disabled, onChange }: {
  label: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void
}) {
  return <label className="flex items-start gap-2">
    <input type="checkbox" className="mt-1" checked={checked} disabled={disabled}
      onChange={event => onChange(event.target.checked)} />
    <span className="break-words">{label}</span></label>
}
