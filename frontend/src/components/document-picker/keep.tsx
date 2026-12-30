/** Turn the current search into a collection. */

import { useQueryClient } from '@tanstack/react-query'
import * as React from 'react'
import { Link } from 'react-router'

import { collectionsApi } from '@/api/client'
import type { CollectionView, DatasetQuery, FilterSet } from '@/api/types'
import type { FieldOptions } from '@/components/scans/fields'
import { inputClass } from '@/components/scans/styles'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { emptyFilterSet } from '@/pages/explorer/filter-builder/model'

import { choiceOf, describeQuery, withChoice } from './model'

/** A collection has filters only: words of the title fit, a search in the text does not. */
export function collectionFilters(query: DatasetQuery, options: FieldOptions): FilterSet | null {
  const filters = query.filters ?? emptyFilterSet()
  const text = query.search?.text.trim() ?? ''
  if (text === '') return filters
  const title = options.fields.find(field => field.key === 'core:title')
  return query.search?.mode === 'title' && title && filters.root.operator === 'and'
    && choiceOf(filters, title) === null
    ? withChoice(filters, title, { kind: 'text', text, exact: false }) : null
}

export function KeepSearch({ query, options, ready, onClose, onCreated }: {
  query: DatasetQuery
  options: FieldOptions
  ready: boolean
  onClose: () => void
  onCreated?: (collection: CollectionView) => void
}) {
  const m = messages.collections
  const cache = useQueryClient()
  const [typed, setTyped] = React.useState<string | null>(null)
  const [follow, setFollow] = React.useState(true)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const [saved, setSaved] = React.useState<CollectionView | null>(null)
  const name = typed ?? describeQuery(query, options).slice(0, 200)
  const filters = collectionFilters(query, options)

  async function save() {
    if (filters === null) return
    setBusy(true); setError('')
    try {
      const created = await collectionsApi.create({
        name: name.trim(), description: null, kind: follow ? 'dynamic' : 'static', filters,
      })
      await cache.invalidateQueries({ queryKey: ['collections'] })
      if (onCreated) onCreated(created)
      else setSaved(created)
    } catch (cause) { setError(errorMessage(cause, m.error)) }
    finally { setBusy(false) }
  }

  if (saved) return <p role="status" className="rounded-lg bg-success/15 px-4 py-3 text-sm">
    {fillIn(m.kept, { name: saved.name })}{' '}
    <Link className="text-primary underline" to={`/collections/${saved.id}`}>{m.open}</Link></p>
  return <section aria-label={m.keep} className="space-y-3 rounded-lg border bg-muted/40 p-4">
    {filters === null ? <p role="alert" className="text-sm">{m.noTextSearch}</p> : <>
      <label className="block space-y-1"><span className="block font-semibold">{m.askName}</span>
        <input className={`${inputClass} w-full`} value={name} maxLength={255}
          onChange={event => setTyped(event.target.value)} /></label>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={follow}
        onChange={event => setFollow(event.target.checked)} /><span>{m.follow}</span></label>
    </>}
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    <div className="flex flex-wrap gap-2">
      {filters !== null && <Button disabled={busy || !ready || !name.trim()} onClick={() => void save()}>{m.save}</Button>}
      <Button variant="ghost" onClick={onClose}>{m.cancel}</Button>
    </div>
  </section>
}
