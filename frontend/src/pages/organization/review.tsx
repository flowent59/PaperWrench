/** Rename, set aside, add, then create what is missing in Paperless. */

import { useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { Link } from 'react-router'

import { organizationApi } from '@/api/client'
import type { OrganizationCreation, OrganizationDraft, OrganizationKind, PlanItem } from '@/api/types'
import { Button, buttonVariants } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { FORMATS, KINDS, MAX_ITEMS, MAX_NAME, newItem, OVERVIEW_KEY, same, toCreate, type Existing } from './model'

export function Review({ draft, existing, onRestart }: {
  draft: OrganizationDraft
  existing: Existing
  onRestart: () => void
}) {
  const m = messages.organization
  const cache = useQueryClient()
  const [items, setItems] = useState(draft.items)
  const [asking, setAsking] = useState<'create' | 'restart' | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [unsaved, setUnsaved] = useState('')
  const [results, setResults] = useState<OrganizationCreation[] | null>(null)
  /** Saves follow each other, so that the last change is the one kept. */
  const saving = useRef<Promise<unknown>>(Promise.resolve())
  const missing = toCreate(items)
  const count = formatNumber(missing.length)

  function change(next: PlanItem[]) {
    setItems(next)
    const save = () => next.length > 0 ? organizationApi.saveDraft({ ...draft, items: next }) : organizationApi.deleteDraft()
    saving.current = saving.current.then(save).then(() => setUnsaved(''), cause => setUnsaved(errorMessage(cause)))
  }

  async function create() {
    setAsking(null); setBusy(true); setError('')
    try {
      const answer = await organizationApi.create(missing.map(({ kind, name, data_type }) => ({ kind, name, data_type })))
      const failed = answer.items.filter(item => item.status !== 'created' && item.status !== 'exists')
      setResults(answer.items)
      // What failed stays, to try again.
      change(items.filter(item => failed.some(other => other.kind === item.kind && other.name === item.name)))
      await Promise.all([cache.invalidateQueries({ queryKey: ['metadata'] }), cache.invalidateQueries({ queryKey: OVERVIEW_KEY }),
        cache.invalidateQueries({ queryKey: ['cleanup'] })])
    } catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }

  async function restart() {
    setAsking(null); setBusy(true); setError('')
    try { await saving.current; await organizationApi.deleteDraft(); onRestart() }
    catch (cause) { setError(errorMessage(cause)); setBusy(false) }
  }

  const alerts = <>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {unsaved && <p role="alert" className="text-destructive">{m.notSaved} {unsaved}</p>}
  </>
  if (results) {
    const created = results.filter(item => item.status === 'created').length
    const existed = results.filter(item => item.status === 'exists').length
    const failed = results.flatMap(({ kind, name, status }) =>
      status === 'created' || status === 'exists' ? [] : [{ kind, name, status }])
    return <section aria-label={m.reviewTitle} className="space-y-4 rounded-lg border bg-card p-4 shadow-sm sm:p-5">
      <p role="status" className="text-lg font-semibold">{created > 0 && m.created(created, formatNumber(created))}
        {existed > 0 && ` ${m.existed(existed, formatNumber(existed))}`}</p>
      {failed.length > 0 && <div><h2 className="font-semibold">{m.failedTitle}</h2>
        <ul className="list-disc space-y-1 pl-5">{failed.map(item => <li key={`${item.kind}:${item.name}`}>
          <strong>{item.name}</strong> ({m.kinds[item.kind]}), {m.failed[item.status]}</li>)}</ul></div>}
      {created + existed > 0 && <p>{m.next}</p>}
      {alerts}
      <div className="flex flex-wrap items-center gap-3">
        {failed.length > 0 && <Button onClick={() => setResults(null)}>{m.reviewTitle}</Button>}
        {created + existed > 0 && <Link to="/filing" className={buttonVariants()}>{messages.filing.title}</Link>}
        <Button variant="outline" disabled={busy} onClick={() => void restart()}>{m.restart}</Button>
      </div>
    </section>
  }

  return <section aria-label={m.reviewTitle} className="space-y-4">
    <div>
      <h2 className="text-lg font-semibold">{m.reviewTitle}</h2>
      <p className="text-sm text-muted-foreground">{draft.source === 'starter' ? m.starterBasis : draft.source === 'assistant' ? m.assistantBasis
        : m.basis(draft.read, formatNumber(draft.read), formatNumber(draft.total))}</p>
    </div>
    <fieldset disabled={busy} className="space-y-4">{KINDS.map(kind => <Group key={kind} kind={kind} draft={draft}
      items={items} existing={existing} onChange={change} />)}</fieldset>
    {alerts}
    {missing.length === 0 && <p>{m.nothingToCreate}</p>}
    <div className="flex flex-wrap gap-2">
      <Button disabled={busy || missing.length === 0} onClick={() => setAsking('create')}>
        {busy ? m.creating : m.create(missing.length, count)}</Button>
      <Button variant="outline" disabled={busy} onClick={() => setAsking('restart')}>{m.restart}</Button>
    </div>
    {asking && <Dialog title={asking === 'create' ? m.createAsk(missing.length, count) : m.restartAsk}
      onClose={() => setAsking(null)} className="w-[min(32rem,95vw)] rounded-lg">
      <div className="space-y-4 p-4 text-sm">
        <p>{asking === 'create' ? m.createHelp : m.restartHelp}</p>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void (asking === 'create' ? create() : restart())}>
            {asking === 'create' ? m.createConfirm : m.restartConfirm}</Button>
          <Button variant="outline" onClick={() => setAsking(null)}>{m.cancel}</Button>
        </div>
      </div>
    </Dialog>}
  </section>
}

function Group({ kind, draft, items, existing, onChange }: {
  kind: OrganizationKind
  draft: OrganizationDraft
  items: PlanItem[]
  existing: Existing
  onChange: (items: PlanItem[]) => void
}) {
  const m = messages.organization
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const mine = items.filter(item => item.kind === kind)
  const known = mine.filter(item => item.existing_id !== null)
  const taken = (text: string, except?: PlanItem) => mine.some(item => item !== except && same(item.name, text))

  return <section aria-label={m.kinds[kind]} className="space-y-3 rounded-lg border bg-card p-4 shadow-sm sm:p-5">
    <div>
      <h3 className="font-semibold">{m.kinds[kind]}</h3>
      <p className="text-sm text-muted-foreground">{m.kindHelp[kind]}</p>
    </div>
    <ul className="divide-y">{mine.filter(item => item.existing_id === null).map(item => <Row key={item.name} item={item}
      counted={draft.source === 'ai'} taken={text => taken(text, item)}
      onChange={next => onChange(items.map(other => other === item ? next : other))}
      onRename={text => onChange(items.map(other => other === item
        // Renamed as something Paperless has: nothing to create any more.
        ? { ...item, ...newItem(kind, text, existing, item.data_type ?? undefined), documents: item.documents, seen_as: item.seen_as } : other))} />)}</ul>
    {known.length > 0 && <p className="break-words text-sm">
      {fillIn(m.already, { names: known.map(item => item.name).join(', ') })}</p>}
    <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
      event.preventDefault()
      const text = name.trim()
      if (!text) return
      if (taken(text)) { setError(m.taken); return }
      onChange([...items, newItem(kind, text, existing)]); setName(''); setError('')
    }}>
      <label className="min-w-0 flex-1 basis-48 space-y-1 text-sm"><span className="block">{m.addLabel[kind]}</span>
        <input className="w-full rounded-md border bg-background p-2" maxLength={MAX_NAME} value={name}
          onChange={event => { setName(event.target.value); setError('') }} /></label>
      <Button type="submit" variant="outline" className="h-10" disabled={!name.trim() || items.length >= MAX_ITEMS}>{m.add}</Button>
    </form>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
  </section>
}

function Row({ item, counted, taken, onChange, onRename }: {
  item: PlanItem
  counted: boolean
  taken: (name: string) => boolean
  onChange: (item: PlanItem) => void
  onRename: (name: string) => void
}) {
  const m = messages.organization
  const [name, setName] = useState<string | null>(null)
  const [error, setError] = useState('')
  const label = { name: item.name }
  if (name !== null) return <li className="py-3"><form className="flex flex-wrap items-center gap-2" onSubmit={event => {
    event.preventDefault()
    const text = name.trim()
    if (!text) return
    if (taken(text)) { setError(m.taken); return }
    setName(null); setError('')
    if (text !== item.name) onRename(text)
  }}>
    <input className="min-w-0 flex-1 basis-48 rounded-md border bg-background p-2" autoFocus maxLength={MAX_NAME}
      aria-label={fillIn(m.newName, label)} value={name}
      onChange={event => { setName(event.target.value); setError('') }} />
    <Button type="submit" disabled={!name.trim()}>{m.ok}</Button>
    <Button type="button" variant="outline" onClick={() => { setName(null); setError('') }}>{m.cancel}</Button>
    {error && <p role="alert" className="w-full text-sm text-destructive">{error}</p>}
  </form></li>
  return <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 text-sm">
    <div className="min-w-0 flex-1 basis-48">
      <p className={item.kept ? 'break-words font-medium' : 'break-words text-muted-foreground line-through'}>{item.name}</p>
      {counted && item.documents > 0 && <p className="text-muted-foreground">
        {m.seen(item.documents, formatNumber(item.documents))}</p>}
      {item.seen_as.length > 0 && <p className="break-words text-muted-foreground">
        {fillIn(m.seenAs, { names: item.seen_as.join(', ') })}</p>}
    </div>
    {item.kept && item.kind === 'custom_field' && <select className="rounded-md border bg-background p-2"
      aria-label={fillIn(m.format, label)} value={item.data_type ?? 'string'}
      onChange={event => onChange({ ...item, data_type: event.target.value })}>
      {FORMATS.map(format => <option key={format} value={format}>{m.formats[format]}</option>)}</select>}
    <div className="flex gap-2">
      {item.kept && <Button size="sm" variant="outline" aria-label={fillIn(m.renameLabel, label)}
        onClick={() => setName(item.name)}>{m.rename}</Button>}
      <Button size="sm" variant="outline" aria-label={fillIn(item.kept ? m.removeLabel : m.putBackLabel, label)}
        onClick={() => onChange({ ...item, kept: !item.kept })}>{item.kept ? m.removeItem : m.putBack}</Button>
    </div>
  </li>
}
