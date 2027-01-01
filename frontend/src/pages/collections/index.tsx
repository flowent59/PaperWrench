/** Collections: searches that fill themselves, and fixed lists of documents. */

import * as React from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams } from 'react-router'

import { collectionsApi } from '@/api/client'
import type { CollectionView, DatasetQuery } from '@/api/types'
import { DocumentPicker } from '@/components/document-picker'
import { KeepSearch } from '@/components/document-picker/keep'
import { describeQuery } from '@/components/document-picker/model'
import { PaperlessLink } from '@/components/documents/paperless-link'
import { useFieldOptions } from '@/components/scans/fields'
import { inputClass } from '@/components/scans/styles'
import { useScopeReady } from '@/components/scans/use-scope-ready'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { messages } from '@/i18n/messages'
import { errorMessage } from '@/i18n/errors'
import { formatDateValue, formatNumber } from '@/i18n/format'

const m = messages.collections

function memberCount(collection: CollectionView): string {
  return collection.member_count === null ? m.unusable
    : m.count(collection.member_count, formatNumber(collection.member_count))
}

function NewCollection({ onClose, onCreated }: {
  onClose: () => void; onCreated: (collection: CollectionView) => void
}) {
  const options = useFieldOptions()
  const [query, setQuery] = React.useState<DatasetQuery>({})
  const ready = useScopeReady(query)
  return <Card><CardContent className="space-y-5 pt-6">
    <DocumentPicker title={m.which} query={query} onChange={setQuery} allowSearch={false} />
    <KeepSearch query={query} options={options} ready={ready} onClose={onClose} onCreated={onCreated} />
  </CardContent></Card>
}

export function CollectionsPage() {
  const navigate = useNavigate()
  const listing = useQuery({ queryKey: ['collections'], queryFn: collectionsApi.list })
  const options = useFieldOptions()
  const [creating, setCreating] = React.useState(false)

  return <div className="mx-auto max-w-5xl space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold">{m.title}</h1>
        <p className="text-sm text-muted-foreground">{m.subtitle}</p>
      </div>
      {!creating && <Button onClick={() => setCreating(true)}>{m.new}</Button>}
    </div>
    {creating && <NewCollection onClose={() => setCreating(false)}
      onCreated={collection => void navigate(`/collections/${collection.id}`)} />}
    {listing.isPending ? <p role="status">{m.loading}</p>
      : listing.isError ? <p role="alert">{errorMessage(listing.error, m.error)}</p>
      : listing.data.length === 0 ? !creating && <p>{m.empty}</p>
      : <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{listing.data.map(item => <li key={item.id}>
        <Link to={`/collections/${item.id}`} aria-label={item.name}
          className="flex h-full flex-col gap-2 rounded-lg border bg-card p-4 shadow-sm hover:border-primary focus-ring">
          <span className="flex items-start justify-between gap-2">
            <strong className="min-w-0 break-words">{item.name}</strong>
            <Badge variant={item.kind === 'dynamic' ? 'default' : 'outline'} className="shrink-0">
              {item.kind === 'dynamic' ? m.dynamic : m.static}</Badge></span>
          <span className={item.member_count === null ? 'text-sm text-destructive' : 'text-sm'}>{memberCount(item)}</span>
          {item.filters && options.fields.length > 0 && <span className="break-words text-sm text-muted-foreground">
            {describeQuery({ filters: item.filters }, options)}</span>}
        </Link></li>)}</ul>}
  </div>
}

function EditDocuments({ collection, busy, onSave, onClose }: {
  collection: CollectionView; busy: boolean
  onSave: (query: DatasetQuery) => void; onClose: () => void
}) {
  const [query, setQuery] = React.useState<DatasetQuery>({ filters: collection.filters })
  const ready = useScopeReady(query)
  return <Card><CardContent className="space-y-4 pt-6">
    <DocumentPicker title={m.which} query={query} onChange={setQuery} allowSearch={false} />
    <div className="flex gap-2">
      <Button disabled={busy || !ready} onClick={() => onSave(query)}>{m.save}</Button>
      <Button variant="ghost" onClick={onClose}>{m.cancel}</Button>
    </div>
  </CardContent></Card>
}

export function CollectionPage() {
  const { collectionId } = useParams()
  const navigate = useNavigate()
  const id = Number(collectionId)
  const queryClient = useQueryClient()
  const options = useFieldOptions()
  const [page, setPage] = React.useState(1)
  const [renaming, setRenaming] = React.useState<{ name: string; description: string } | null>(null)
  const [editing, setEditing] = React.useState(false)
  const [error, setError] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const listing = useQuery({ queryKey: ['collections'], queryFn: collectionsApi.list })
  const members = useQuery({ queryKey: ['collections', id, 'members', page],
    queryFn: () => collectionsApi.members(id, page), enabled: Number.isInteger(id) && id > 0 })
  const collection = listing.data?.find(item => item.id === id)
  const dynamic = collection?.kind === 'dynamic'

  async function act(operation: () => unknown) {
    setBusy(true); setError('')
    try {
      await operation()
      await queryClient.invalidateQueries({ queryKey: ['collections'] })
      setRenaming(null); setEditing(false)
    } catch (cause) { setError(errorMessage(cause, m.error)) }
    finally { setBusy(false) }
  }

  /** A fixed list is given by its documents, read page by page. */
  async function modify() {
    if (!collection) return
    if (collection.filters) {
      await navigate('/modify', { state: { targets: { source: 'dataset', query: { filters: collection.filters } } } })
      return
    }
    setBusy(true); setError('')
    try {
      const ids: number[] = []
      let next = 1
      let pages = 1
      do {
        const part = await collectionsApi.members(id, next, 100)
        ids.push(...part.items.filter(item => item.available).map(item => item.document_id))
        pages = part.page_count
        next += 1
      } while (next <= pages)
      await navigate('/modify', { state: { targets: { source: 'ids', document_ids: ids } } })
    } catch (cause) { setError(errorMessage(cause, m.error)); setBusy(false) }
  }

  return <div className="mx-auto max-w-5xl space-y-4">
    <Link className="text-sm text-primary underline" to="/collections">{m.back}</Link>
    {listing.isError && <p role="alert">{errorMessage(listing.error, m.error)}</p>}
    {listing.isSuccess && !collection && <p role="alert">{m.notFound}</p>}
    {collection && <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h1 className="break-words text-2xl font-semibold">{collection.name}</h1>
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant={dynamic ? 'default' : 'outline'}>{dynamic ? m.dynamic : m.static}</Badge>
            {memberCount(collection)}
            {collection.filters && options.fields.length > 0 && <span className="text-muted-foreground">
              {describeQuery({ filters: collection.filters }, options)}</span>}</p>
          {collection.description && <p className="break-words text-sm text-muted-foreground">{collection.description}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || !collection.member_count} onClick={() => void modify()}>{m.modify}</Button>
          {dynamic && <Button variant="outline" disabled={editing} onClick={() => setEditing(true)}>{m.change}</Button>}
          <Button variant="outline" disabled={renaming !== null} onClick={() => setRenaming({
            name: collection.name, description: collection.description ?? '' })}>{m.rename}</Button>
          <Button variant="outline" disabled={busy} onClick={() => {
            if (window.confirm(m.deleteConfirm)) void act(async () => {
              await collectionsApi.remove(id); await navigate('/collections')
            })
          }}>{m.delete}</Button>
        </div>
      </div>
      {renaming && <div className="flex flex-wrap items-end gap-3 rounded-lg border p-4 text-sm">
        <label className="space-y-1"><span className="block">{m.name}</span><input className={inputClass}
          value={renaming.name} onChange={event => setRenaming({ ...renaming, name: event.target.value })} /></label>
        <label className="min-w-0 flex-1 space-y-1"><span className="block">{m.description}</span>
          <input className={`${inputClass} w-full`} value={renaming.description}
            onChange={event => setRenaming({ ...renaming, description: event.target.value })} /></label>
        <Button disabled={busy || !renaming.name.trim()} onClick={() => void act(() => collectionsApi.update(id, {
          name: renaming.name, description: renaming.description || null }))}>{m.save}</Button>
        <Button variant="ghost" onClick={() => setRenaming(null)}>{m.cancel}</Button>
      </div>}
      {editing && <EditDocuments collection={collection} busy={busy} onClose={() => setEditing(false)}
        onSave={query => { setPage(1); void act(() => collectionsApi.update(id, { name: collection.name,
          description: collection.description, ...(query.filters ? { filters: query.filters } : {}) })) }} />}
    </>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    <Card><CardContent className="space-y-3 pt-6">
      <h2 className="font-semibold">{m.members}</h2>
      {members.isPending ? <p role="status">{m.loading}</p>
        : members.isError ? <p role="alert">{errorMessage(members.error, m.error)}</p>
        : members.data.items.length === 0 ? <p>{dynamic ? m.emptyMembers : m.emptyFixed}{' '}
          {!dynamic && <Link className={buttonVariants({ variant: 'link' })} to="/documents">{messages.explorer.title}</Link>}</p>
        : <ul className="divide-y text-sm">{members.data.items.map(member => <li key={member.document_id}
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5">
          {member.document ? <span className="min-w-0">
            <Link className="break-words font-medium text-primary underline" to={`/documents/${member.document_id}`}>
              {member.document.title}</Link>
            <span className="block text-muted-foreground">{[member.document.document_type?.name,
              member.document.correspondent?.name, member.document.created && formatDateValue(member.document.created)]
              .filter(Boolean).join(', ')}</span>
            <PaperlessLink documentId={member.document_id} title={member.document.title} /></span>
            : <span>{m.unavailable}</span>}
          {collection?.kind !== 'dynamic' && <Button size="sm" variant="ghost" disabled={busy}
            aria-label={`${m.remove} ${member.document?.title ?? member.document_id}`}
            onClick={() => void act(() => collectionsApi.removeMembers(id, [member.document_id]))}>
            {m.remove}</Button>}
        </li>)}</ul>}
      {members.data && members.data.page_count > 1 && <div className="flex items-center gap-2">
        <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>{m.previous}</Button>
        <span>{m.page(page, members.data.page_count)}</span>
        <Button size="sm" variant="outline" disabled={page >= members.data.page_count}
          onClick={() => setPage(page + 1)}>{m.next}</Button>
      </div>}
    </CardContent></Card>
  </div>
}
