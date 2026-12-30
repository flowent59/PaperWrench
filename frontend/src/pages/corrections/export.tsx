/** Choose fields, then download the file to correct. */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { correctionsApi } from '@/api/client'
import { useCustomFields } from '@/api/queries'
import type { CsvExportRequest, FieldRef, TransformationTarget } from '@/api/types'
import { useFieldOptions } from '@/components/scans/fields'
import { inputClass } from '@/components/scans/styles'
import { useScopeReady } from '@/components/scans/use-scope-ready'
import { EDITABLE_CORE_KEYS, keyLabel } from '@/components/scans/values'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatDateTime, formatNumber } from '@/i18n/format'
import { getLocale, messages } from '@/i18n/messages'
import { download } from '@/lib/download'

const EXPORTS_KEY = ['csv-exports']
const EDITABLE_CUSTOM = ['string', 'longtext', 'monetary', 'select', 'date', 'boolean', 'integer']
const MAX_COLUMNS = 50

function reference(key: string): FieldRef {
  return key.startsWith('core:')
    ? { source: 'core', name: key.slice('core:'.length) }
    : { source: 'custom_field', field_id: Number(key.slice('custom_field:'.length)) }
}

const RULES = ['fixed', 'empty', 'clear', 'reference', 'literal', 'save'] as const

export function ExportCard({ targets }: { targets: TransformationTarget }) {
  const m = messages.corrections
  const cache = useQueryClient()
  const options = useFieldOptions()
  const definitions = useCustomFields()
  const custom = (definitions.data ?? []).filter(field => EDITABLE_CUSTOM.includes(field.data_type))
  const keys = [...EDITABLE_CORE_KEYS, ...custom.map(field => `custom_field:${field.id}`)]
  const [columns, setColumns] = useState<string[]>([])
  const [delimiter, setDelimiter] = useState<CsvExportRequest['delimiter']>(getLocale() === 'fr' ? ';' : ',')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const ready = useScopeReady(targets.source === 'dataset' ? targets.query : {})

  async function run() {
    setBusy(true); setError(''); setDone(false)
    try {
      const file = await correctionsApi.export({
        targets, columns: columns.map(reference), delimiter,
      })
      download(file, `paperwrench-corrections-${new Date().toISOString().slice(0, 10)}.csv`)
      setDone(true)
      await cache.invalidateQueries({ queryKey: EXPORTS_KEY })
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }

  return <Card><CardContent className="space-y-5 pt-6">
    <h3 className="font-semibold">{m.exportTitle}</h3>
    {(options.error ?? definitions.error) != null &&
      <p role="alert">{errorMessage(options.error ?? definitions.error)}</p>}
    <fieldset className="space-y-2">
      <legend className="font-semibold">{m.columns}</legend>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{keys.map(key =>
        <label key={key} className="flex min-w-0 items-center gap-2 text-sm"><input type="checkbox"
          checked={columns.includes(key)}
          disabled={!columns.includes(key) && columns.length >= MAX_COLUMNS}
          onChange={event => setColumns(event.target.checked
            ? keys.filter(item => item === key || columns.includes(item))
            : columns.filter(item => item !== key))} />
          <span className="break-words">{keyLabel(key, custom)}</span></label>)}</div>
      <p className="text-sm text-muted-foreground">{columns.length === 0 ? m.noColumn
        : fillIn(m.selectedColumns, { count: columns.length })}</p>
    </fieldset>
    <div className="flex flex-wrap items-end gap-3">
      <label className="space-y-1 text-sm">{m.delimiter}
        <select className={`${inputClass} block`} value={delimiter}
          onChange={event => setDelimiter(event.target.value as CsvExportRequest['delimiter'])}>
          <option value=";">{m.delimiters.semicolon}</option>
          <option value=",">{m.delimiters.comma}</option>
        </select></label>
      <Button disabled={busy || columns.length === 0 || !ready} onClick={() => void run()}>
        {busy ? m.exporting : m.export}</Button>
    </div>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <p role="status">{done ? m.exported : ''}</p>
    <details className="text-sm">
      <summary className="cursor-pointer font-medium focus-ring">{m.rulesTitle}</summary>
      <ul className="mt-3 list-disc space-y-2 pl-5">{RULES.map(rule => <li key={rule}>{m.rules[rule]}</li>)}</ul>
    </details>
    <KeptExports />
  </CardContent></Card>
}

function KeptExports() {
  const m = messages.corrections
  const kept = useQuery({ queryKey: EXPORTS_KEY, queryFn: correctionsApi.exports })
  const [error, setError] = useState('')

  async function forget(id: string) {
    setError('')
    try { await correctionsApi.forget(id) } catch (cause) { setError(errorMessage(cause)) }
    await kept.refetch()
  }

  if (kept.isError) return <p role="alert">{errorMessage(kept.error)}</p>
  if (!kept.data?.length) return null
  return <section className="space-y-2" aria-label={m.kept}>
    <h3 className="font-semibold">{m.kept}</h3>
    <p className="text-sm text-muted-foreground">{m.keptHelp}</p>
    {error && <p role="alert">{error}</p>}
    <ul className="space-y-2">{kept.data.map(item => {
      const created = formatDateTime(item.created_at)
      return <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 text-sm">
        <span>{fillIn(m.keptEntry, { documents: formatNumber(item.documents),
          columns: item.columns.length, created, expires: formatDateTime(item.expires_at) })}</span>
        <Button variant="outline" size="sm" aria-label={fillIn(m.forgetLabel, { created })}
          onClick={() => void forget(item.id)}>{m.forget}</Button>
      </li>
    })}</ul>
  </section>
}
