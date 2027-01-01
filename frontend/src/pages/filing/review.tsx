/** One card per document: what the AI proposes, where it read it, and the person's choice. */

import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { Link } from 'react-router'

import { filingApi } from '@/api/client'
import { useCustomFields } from '@/api/queries'
import type { CustomFieldDefinition, FilingChoice, FilingItem, FilingPageView, FilingStatus, FilingView } from '@/api/types'
import { PaperlessLink } from '@/components/documents/paperless-link'
import { useFieldOptions, valueLabel, type FieldOptions } from '@/components/scans/fields'
import { Pager } from '@/components/scans/pager'
import { inputClass } from '@/components/scans/styles'
import { Button } from '@/components/ui/button'
import { Choice, Step } from '@/components/ui/choice'
import { errorMessage, issueMessage } from '@/i18n/errors'
import { fillIn, formatCurrency, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { ValueField } from '@/pages/modify/form'
import { fillValue } from '@/pages/modify/model'

import { FILING_DOCUMENTS_KEY, FILING_KEY } from './model'

const TABS: FilingStatus[] = ['proposed', 'unsure', 'failed']

export function ReviewProposals({ filing, busy }: { filing: FilingView; busy: boolean }) {
  const m = messages.filing
  const cache = useQueryClient()
  const options = useFieldOptions()
  const fields = useCustomFields().data ?? []
  const filled = TABS.filter(tab => filing[tab] > 0)
  const [asked, setAsked] = useState<FilingStatus>('proposed')
  const status = filled.includes(asked) ? asked : filled[0] ?? 'proposed'
  const [place, setPlace] = useState({ status, page: 1 })
  const page = place.status === status ? place.page : 1
  const [error, setError] = useState('')
  const documents = useQuery({ queryKey: [...FILING_DOCUMENTS_KEY, status, page],
    queryFn: () => filingApi.documents(status, page), placeholderData: keepPreviousData })

  async function readAgain() {
    setError('')
    try {
      cache.setQueryData(FILING_KEY, await filingApi.readAgain())
      void cache.invalidateQueries({ queryKey: FILING_DOCUMENTS_KEY })
    } catch (cause) { setError(errorMessage(cause)) }
  }

  return <Step number={2} title={m.reviewTitle}>
    <p className="text-sm text-muted-foreground">{m.reviewHelp}</p>
    <div className="flex flex-wrap gap-2">{filled.map(tab => <Choice key={tab} active={tab === status}
      onClick={() => setAsked(tab)}>{fillIn(m.tabs[tab], { count: formatNumber(filing[tab]) })}</Choice>)}</div>
    {status === 'unsure' && <p className="text-sm">{m.unsureHelp}</p>}
    {status === 'failed' && <Button variant="outline" disabled={busy} onClick={() => void readAgain()}>{m.readAgain}</Button>}
    {(error || documents.isError) && <p role="alert" className="text-destructive">{error || errorMessage(documents.error)}</p>}
    {documents.isPending && <p role="status">{messages.scans.loading}</p>}
    {documents.data && <ul className="space-y-3">{documents.data.items.map(item =>
      item.status === 'failed' || item.current === null
        ? <li key={item.document_id} className="rounded-lg border p-4">
          <p className="break-words font-medium">{item.title ?? m.gone}</p>
          {item.error_code && <p className="text-sm">{issueMessage(item.error_code)}</p>}
          {item.title !== null && <PaperlessLink documentId={item.document_id} title={item.title} />}
        </li>
        : <ProposalCard key={`${item.document_id}:${JSON.stringify(item.proposal)}`} item={item} filing={filing} options={options} fields={fields} />)}</ul>}
    <Pager page={page} pages={documents.data?.page_count ?? 1} onChange={next => setPlace({ status, page: next })} />
  </Step>
}

/** Keyed by its proposal too: a name just created changes what the card starts from. */
function ProposalCard({ item, filing, options, fields }: {
  item: FilingItem; filing: FilingView; options: FieldOptions; fields: CustomFieldDefinition[]
}) {
  const m = messages.filing
  const cache = useQueryClient()
  const [choice, setChoice] = useState(item.choice)
  const [error, setError] = useState('')
  /** Saved one after the other, so that the last click wins. */
  const saving = useRef<Promise<unknown>>(Promise.resolve())
  const saved = useRef(item.choice)
  const title = item.title ?? m.gone
  const named = { title }
  const tags = options.references.tag ?? []
  const types = options.references.document_type ?? []
  const nameOf = (items: typeof tags, id: number) => items.find(entry => entry.id === id)?.name ?? messages.inspector.unknown
  const current = item.current ?? { document_type: null, tag_ids: [] }
  // What is offered stays visible once refused, to be able to take it back.
  const [shownTags, setShownTags] = useState(() => [...new Set([
    ...item.proposal.tags.map(tag => tag.id), ...item.choice.tag_ids])])
  const addable = tags.filter(tag => !shownTags.includes(tag.id) && !current.tag_ids.includes(tag.id))

  const asked = filing.field_ids.map(id => fields.find(field => field.id === id)).filter(field => field !== undefined)
  // Decided when the card opens, so that a field does not move while it is filled in.
  const [found] = useState(() => filing.field_ids.filter(id => item.proposal.fields.some(hint => hint.field_id === id)
    || item.choice.values.some(entry => entry.field_id === id)))
  const value = (field: CustomFieldDefinition) => <FieldValue key={field.id} title={title} field={field} fields={fields}
    options={options} proposed={item.proposal.fields.find(hint => hint.field_id === field.id)}
    value={choice.values.find(entry => entry.field_id === field.id)?.value}
    onChange={next => change({ values: [...choice.values.filter(entry => entry.field_id !== field.id),
      ...(next === undefined ? [] : [{ field_id: field.id, value: next }])] })} />

  function change(next: Partial<FilingChoice>) {
    const wanted = { ...choice, ...next }
    setChoice(wanted); setError('')
    saving.current = saving.current.then(() => filingApi.choose(item.document_id, wanted)).then(() => {
      saved.current = wanted
      // Coming back to this page of the list must not show an older choice.
      cache.setQueriesData<FilingPageView>({ queryKey: FILING_DOCUMENTS_KEY }, list => list && { ...list,
        items: list.items.map(entry => entry.document_id === item.document_id ? { ...entry, choice: wanted } : entry) })
      return cache.invalidateQueries({ queryKey: FILING_KEY, exact: true })
    }, (cause: unknown) => { setChoice(saved.current); setError(errorMessage(cause)) })
  }

  return <li className="space-y-3 rounded-lg border p-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <label className="flex min-w-0 items-start gap-2 font-medium">
        <input type="checkbox" className="mt-1" checked={choice.kept} aria-label={fillIn(m.keepLabel, named)}
          onChange={event => change({ kept: event.target.checked })} />
        <span className="break-words">{title}</span></label>
      <span className="flex flex-wrap gap-x-4 gap-y-1">
        <Link className="text-sm text-primary underline" to={`/documents/${item.document_id}`} target="_blank"
          aria-label={fillIn(m.openLabel, named)}>{m.open}</Link>
        <PaperlessLink documentId={item.document_id} title={item.title} />
      </span>
    </div>
    {choice.kept && <div className="space-y-3 pl-6">
      {filing.types && <div className="space-y-1">
        <label className="flex flex-wrap items-center gap-2 text-sm"><span>{m.type}</span>
          <select className={inputClass} aria-label={fillIn(m.typeLabel, named)} value={choice.document_type ?? ''}
            onChange={event => change({ document_type: event.target.value ? Number(event.target.value) : null })}>
            <option value="">{m.noType}</option>
            {types.map(type => <option key={type.id} value={type.id}>{type.name}</option>)}
          </select>
          {current.document_type !== null && <span className="text-muted-foreground">
            {fillIn(m.now, { name: nameOf(types, current.document_type) })}</span>}
        </label>
        <Passage text={item.proposal.document_type?.evidence} />
      </div>}
      {filing.tags && <div className="space-y-1 text-sm">
        {shownTags.map(id => <div key={id}>
          <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={choice.tag_ids.includes(id)}
            onChange={event => change({ tag_ids: event.target.checked
              ? [...choice.tag_ids, id] : choice.tag_ids.filter(tag => tag !== id) })} />
            <span className="break-words">{nameOf(tags, id)}</span></label>
          <Passage text={item.proposal.tags.find(tag => tag.id === id)?.evidence} />
        </div>)}
        {addable.length > 0 && <select className={inputClass} value="" aria-label={fillIn(m.addTagLabel, named)}
          onChange={event => {
            const id = Number(event.target.value)
            setShownTags(ids => [...ids, id]); change({ tag_ids: [...choice.tag_ids, id] })
          }}>
          <option value="">{m.addTag}</option>
          {addable.map(tag => <option key={tag.id} value={tag.id}>{tag.name}</option>)}
        </select>}
      </div>}
      {asked.filter(field => found.includes(field.id)).map(value)}
      {found.length < asked.length && <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">
          {fillIn(m.emptyFields, { count: formatNumber(asked.length - found.length) })}</summary>
        <div className="mt-2 space-y-3">{asked.filter(field => !found.includes(field.id)).map(value)}</div>
      </details>}
    </div>}
    {error && <p role="alert" className="text-sm text-destructive">{m.notSaved} {error}</p>}
  </li>
}

type Value = string | number | boolean

function FieldValue({ title, field, fields, options, proposed, value, onChange }: {
  title: string; field: CustomFieldDefinition; fields: CustomFieldDefinition[]; options: FieldOptions
  proposed: FilingItem['proposal']['fields'][number] | undefined
  value: Value | undefined; onChange: (value: Value | undefined) => void
}) {
  const m = messages.filing
  const [draft, setDraft] = useState<string | null>(null)
  /** The last value kept, to tick it again. */
  const [last, setLast] = useState(value ?? proposed?.value)
  const key = `custom_field:${field.id}`
  const named = { field: field.name, title }
  const typed = draft === null ? null : fillValue(key, draft, fields) as Value | null
  const amount = field.data_type === 'monetary' ? /^([A-Z]{3})(-?\d+(?:\.\d+)?)$/u.exec(String(last)) : null
  const label = last === undefined ? m.noValue : amount?.[1] && amount[2] ? formatCurrency(amount[1], amount[2])
    : valueLabel({ source: 'custom_field', field_id: field.id, display_name: field.name }, last, options)
  return <div className="space-y-1 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={value !== undefined}
        disabled={last === undefined} onChange={event => onChange(event.target.checked ? last : undefined)} />
        <span className="break-words">{field.name} : <span className="font-medium">{label}</span></span></label>
      {draft === null && <Button variant="ghost" size="sm" aria-label={fillIn(m.fixLabel, named)}
        onClick={() => setDraft(last === undefined ? '' : String(last))}>{m.fix}</Button>}
    </div>
    {value === proposed?.value && <Passage text={proposed?.evidence} />}
    {proposed?.doubtful && <p className="text-warning">{m.doubtful}</p>}
    {draft !== null && <div className="space-y-2 rounded-md border p-3">
      <ValueField fieldKey={key} value={draft} fields={fields} options={options} onChange={setDraft} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={typed === null} onClick={() => {
          if (typed !== null) { setLast(typed); onChange(typed); setDraft(null) }
        }}>{m.keepValue}</Button>
        <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>{m.cancel}</Button>
      </div>
    </div>}
  </div>
}

function Passage({ text }: { text: string | undefined }) {
  return text ? <p className="break-words pl-6 text-sm text-muted-foreground">{fillIn(messages.filing.passage, { text })}</p> : null
}
