/** Names that the documents call for and Paperless lacks: rename, refuse, or create. */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'

import { filingApi } from '@/api/client'
import type { MissingName, OrganizationCreation } from '@/api/types'
import { inputClass } from '@/components/scans/styles'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { FORMATS, KINDS, MAX_NAME } from '@/pages/organization/model'

import { FILING_DOCUMENTS_KEY, FILING_KEY, FILING_MISSING_KEY } from './model'

type Edit = { kept?: boolean; name?: string; data_type?: string }

type Shown = MissingName & { id: string; proposed: string; kept: boolean }
type ListProps = { title: string; items: Shown[]; disabled: boolean; onEdit: (id: string, change: Edit) => void }

const idOf = (item: MissingName) => `${item.kind}:${item.name}`

export function MissingNames({ busy, onBusy }: { busy: boolean; onBusy: (busy: boolean) => void }) {
  const m = messages.missing
  const cache = useQueryClient()
  // Shown again after each reading and each result: always asked again then.
  const found = useQuery({ queryKey: FILING_MISSING_KEY, queryFn: filingApi.missing, refetchOnMount: 'always' })
  const [edits, setEdits] = useState<Record<string, Edit>>({})
  const [asking, setAsking] = useState(false)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const [results, setResults] = useState<OrganizationCreation[]>([])
  const items = (found.data ?? []).map(item => {
    const edit = edits[idOf(item)]
    // One document alone may be an oddity, and a field is a commitment: the person says.
    return { ...item, id: idOf(item), proposed: item.name, kept: edit?.kept ?? (item.documents > 1 && item.kind !== 'custom_field'),
      name: edit?.name ?? item.name, data_type: edit?.data_type ?? item.data_type }
  })
  const common = items.filter(item => item.documents > 1)
  const kept = items.filter(item => item.kept)
  const ready = kept.length > 0 && kept.every(item => item.name.trim())
  const failed = results.flatMap(({ kind, name, status }) =>
    status === 'created' || status === 'exists' ? [] : [{ kind, name, status }])

  function edit(id: string, change: Edit) {
    setEdits(all => ({ ...all, [id]: { ...all[id], ...change } })); setAsking(false)
  }

  async function accept() {
    setCreating(true); onBusy(true); setError('')
    try {
      const answer = await filingApi.acceptMissing(kept.map(item => ({ kind: item.kind, proposed: item.proposed,
        name: item.name.trim(), data_type: item.data_type })))
      setResults(answer.items)
      // The cards below need the new names to show them.
      await cache.invalidateQueries({ queryKey: ['metadata'] })
      await Promise.all([cache.invalidateQueries({ queryKey: FILING_KEY }),
        cache.invalidateQueries({ queryKey: FILING_DOCUMENTS_KEY }), cache.invalidateQueries({ queryKey: FILING_MISSING_KEY })])
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setAsking(false); setCreating(false); onBusy(false) }
  }

  if (items.length === 0 && results.length === 0 && !found.isError) return null
  return <section aria-label={m.title} className="space-y-4 rounded-lg border bg-card p-4 shadow-sm sm:p-5">
    <div>
      <h2 className="text-lg font-semibold">{m.title}</h2>
      {items.length > 0 && <p className="text-sm text-muted-foreground">{m.help}</p>}
    </div>
    {found.isError && <p role="alert" className="text-destructive">{errorMessage(found.error)}</p>}
    {results.length > failed.length && <p role="status">{m.done}</p>}
    {failed.length > 0 && <ul className="list-disc space-y-1 pl-5" role="alert">{failed.map(item =>
      <li key={`${item.kind}:${item.name}`}><strong>{item.name}</strong>, {messages.organization.failed[item.status]}</li>)}</ul>}
    {KINDS.filter(kind => kind !== 'custom_field').map(kind => <Names key={kind} title={messages.organization.kinds[kind]}
      items={common.filter(item => item.kind === kind)} disabled={creating} onEdit={edit} />)}
    <More title={m.fields} items={items.filter(item => item.kind === 'custom_field')} disabled={creating} onEdit={edit}
      help={m.fieldsHelp} />
    <More title={m.once} items={items.filter(item => item.documents < 2)} disabled={creating} onEdit={edit} />
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {items.length > 0 && !asking && <Button variant="outline" disabled={busy || !ready} onClick={() => setAsking(true)}>{m.accept}</Button>}
    {asking && <div role="group" aria-label={m.ask(kept.length, formatNumber(kept.length))} className="space-y-2 rounded-lg border border-primary p-4">
      <p className="font-semibold">{m.ask(kept.length, formatNumber(kept.length))}</p>
      <p className="break-words text-sm">{kept.map(item => item.name.trim()).join(', ')}</p>
      <p className="text-sm">{m.askHelp}</p>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || creating} onClick={() => void accept()}>{creating ? messages.organization.creating : m.confirm}</Button>
        <Button variant="ghost" disabled={creating} onClick={() => setAsking(false)}>{messages.filing.cancel}</Button>
      </div>
    </div>}
  </section>
}

function Names({ title, items, disabled, onEdit, hidden }: ListProps & { hidden?: boolean }) {
  const m = messages.missing
  if (items.length === 0) return null
  return <fieldset disabled={disabled}>
    <legend className={hidden ? 'sr-only' : 'font-medium'}>{title}</legend>
    <ul className="divide-y">{items.map(item =>
      <li key={item.id} className="space-y-1 py-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <input type="checkbox" checked={item.kept} aria-label={fillIn(m.keep, { name: item.proposed })}
            onChange={event => onEdit(item.id, { kept: event.target.checked })} />
          {item.existing_id === null
            ? <input className={`${inputClass} min-w-0 flex-1 basis-40`} maxLength={MAX_NAME} value={item.name} disabled={!item.kept}
              aria-label={fillIn(m.name, { name: item.proposed })} onChange={event => onEdit(item.id, { name: event.target.value })} />
            : <span className="break-words font-medium">{item.name} <span className="font-normal text-muted-foreground">({m.exists})</span></span>}
          {item.kind === 'custom_field' && <select className={inputClass} value={item.data_type ?? 'string'} disabled={!item.kept}
            aria-label={fillIn(messages.organization.format, { name: item.proposed })}
            onChange={event => onEdit(item.id, { data_type: event.target.value })}>
            {FORMATS.map(format => <option key={format} value={format}>{messages.organization.formats[format]}</option>)}</select>}
        </div>
        <p className="break-words pl-6 text-muted-foreground">{m.seen(item.documents, formatNumber(item.documents))}{' '}
          {item.examples.map((example, index) => <span key={example.document_id}>{index > 0 && ', '}
            <Link className="text-primary underline" to={`/documents/${example.document_id}`} target="_blank">
              {example.title || fillIn(m.untitled, { id: example.document_id })}</Link></span>)}
          {item.documents > item.examples.length && '…'}</p>
      </li>)}</ul>
  </fieldset>
}

/** Less certain names, out of the way until asked for. */
function More({ help, ...list }: ListProps & { help?: string }) {
  if (list.items.length === 0) return null
  const title = fillIn(list.title, { count: formatNumber(list.items.length) })
  return <details className="rounded-md border p-3">
    <summary className="cursor-pointer">{title}</summary>
    <div className="mt-3 space-y-2">
      {help && <p className="text-sm text-muted-foreground">{help}</p>}
      <Names {...list} title={title} hidden />
    </div>
  </details>
}
