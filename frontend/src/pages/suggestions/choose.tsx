/** Which documents and which empty fields. Nothing is sent to the provider here. */

import { useRef, useState } from 'react'

import { suggestionsApi } from '@/api/client'
import { useCustomFields } from '@/api/queries'
import type { DatasetQuery, SuggestionCandidates } from '@/api/types'
import { DocumentPicker } from '@/components/document-picker'
import { useFieldOptions } from '@/components/scans/fields'
import { useScopeReady } from '@/components/scans/use-scope-ready'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { errorMessage } from '@/i18n/errors'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

const EDITABLE = ['string', 'longtext', 'monetary', 'select', 'date', 'boolean', 'integer']
const MAX_FIELDS = 10

/** What the "Modify" page already knows. */
export interface Asked { query?: DatasetQuery; fieldId?: number | null }

export function ChooseCard({ asked, onReset, onFound }: {
  asked: Asked | null
  /** The choice changed: earlier results no longer describe it. */
  onReset: () => void
  onFound: (candidates: SuggestionCandidates) => void
}) {
  const m = messages.suggestions
  const options = useFieldOptions()
  const definitions = useCustomFields()
  const custom = (definitions.data ?? []).filter(field => EDITABLE.includes(field.data_type))
  const [query, setQuery] = useState<DatasetQuery>(asked?.query ?? {})
  const [fieldIds, setFieldIds] = useState<number[]>(asked?.fieldId ? [asked.fieldId] : [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ready = useScopeReady(query)
  const latest = useRef(0)

  function changed() { latest.current += 1; setBusy(false); setError(''); onReset() }

  async function run() {
    changed()
    const request = latest.current
    setBusy(true)
    try {
      const candidates = await suggestionsApi.candidates(query, fieldIds)
      if (request === latest.current) onFound(candidates)
    } catch (cause) { if (request === latest.current) setError(errorMessage(cause)) }
    finally { if (request === latest.current) setBusy(false) }
  }

  return <Card><CardContent className="space-y-5 pt-6">
    <h2 className="text-lg font-semibold">{m.chooseTitle}</h2>
    {(options.error ?? definitions.error) != null &&
      <p role="alert">{errorMessage(options.error ?? definitions.error)}</p>}
    <DocumentPicker query={query} onChange={next => { changed(); setQuery(next) }} />
    <fieldset className="space-y-2">
      <legend className="font-semibold">{m.fields}</legend>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{custom.map(field =>
        <label key={field.id} className="flex min-w-0 items-center gap-2 text-sm"><input type="checkbox"
          checked={fieldIds.includes(field.id)}
          disabled={!fieldIds.includes(field.id) && fieldIds.length >= MAX_FIELDS}
          onChange={event => { changed(); setFieldIds(event.target.checked
            ? [...fieldIds, field.id] : fieldIds.filter(id => id !== field.id)) }} />
          <span className="break-words">{field.name}</span></label>)}</div>
      <p className="text-sm text-muted-foreground">{fieldIds.length === 0 ? m.noField
        : fillIn(m.selectedFields, { count: fieldIds.length })}</p>
    </fieldset>
    <Button disabled={busy || fieldIds.length === 0 || !ready} onClick={() => void run()}>
      {busy ? m.preparing : m.prepare}</Button>
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </CardContent></Card>
}
