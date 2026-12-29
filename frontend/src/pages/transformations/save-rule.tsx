import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router'

import { ApiError, collectionsApi, NetworkError, rulesApi } from '@/api/client'
import type { SavedRule, SavedRuleDefinition, Transformation } from '@/api/types'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

const INPUT = 'h-9 rounded-md border border-input bg-background px-2 text-sm'

/** Keeps the current setup as a rule: a new one, or the one being modified. */
export function SaveRule({ build, rule }: {
  build: (forCollection: boolean) => Transformation
  rule?: SavedRule | undefined
}) {
  const m = messages.rules
  const cache = useQueryClient()
  const collections = useQuery({ queryKey: ['collections'], queryFn: collectionsApi.list })
  const [name, setName] = useState(rule?.name ?? '')
  const [description, setDescription] = useState(rule?.description ?? '')
  const [target, setTarget] = useState<'filter' | 'collection'>(rule?.definition.target.kind ?? 'filter')
  const [collectionId, setCollectionId] = useState(
    rule?.definition.target.kind === 'collection' ? String(rule.definition.target.collection_id) : '')
  // The revision moves with each replacement made from here.
  const [current, setCurrent] = useState(rule)
  const [saved, setSaved] = useState<SavedRule | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function definition(): SavedRuleDefinition {
    const transformation = build(target === 'collection')
    if (target === 'collection') {
      const id = Number(collectionId)
      if (!Number.isSafeInteger(id) || id < 1) throw new Error(m.chooseCollection)
      return { target: { kind: 'collection', collection_id: id }, operations: transformation.operations }
    }
    if (transformation.targets.source !== 'dataset') throw new Error(m.datasetRequired)
    const query = transformation.targets.query
    if (!query.search && !query.filters?.root.children.length) throw new Error(m.filterRequired)
    return { target: { kind: 'filter', query }, operations: transformation.operations }
  }

  async function save(replacing: SavedRule | undefined) {
    setBusy(true)
    setError('')
    setSaved(null)
    try {
      const data = { name, description, definition: definition() }
      const result = replacing
        ? await rulesApi.update(replacing.id, { ...data, expected_revision: replacing.revision })
        : await rulesApi.create(data)
      if (replacing) setCurrent(result)
      setSaved(result)
      await cache.invalidateQueries({ queryKey: ['saved-rules'] })
    } catch (cause) {
      setError(cause instanceof Error && !(cause instanceof ApiError) && !(cause instanceof NetworkError)
        ? cause.message : errorMessage(cause, m.error))
    } finally { setBusy(false) }
  }

  return <section className="space-y-3 rounded-lg border p-4" aria-label={m.saveTitle}>
    <h2 className="font-semibold">{m.saveTitle}</h2>
    <p className="text-sm text-muted-foreground">{m.help}</p>
    <div className="flex flex-wrap items-end gap-2">
      <label className="text-sm">{m.name}<input className={`${INPUT} ml-2`} value={name}
        onChange={(event) => setName(event.target.value)} /></label>
      <label className="text-sm">{m.description}<input className={`${INPUT} ml-2`} value={description}
        onChange={(event) => setDescription(event.target.value)} /></label>
      <label className="text-sm">{m.target}<select className={`${INPUT} ml-2`} value={target}
        onChange={(event) => setTarget(event.target.value as typeof target)}>
        <option value="filter">{m.currentFilter}</option><option value="collection">{m.collection}</option>
      </select></label>
      {target === 'collection' && <select aria-label={m.chooseCollection} className={INPUT}
        value={collectionId} onChange={(event) => setCollectionId(event.target.value)}>
        <option value="">{m.chooseCollection}</option>
        {collections.data?.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>}
    </div>
    <div className="flex flex-wrap gap-2">
      {current && <Button disabled={busy || !name.trim()} onClick={() => void save(current)}>
        {fillIn(m.replace, { name: current.name })}</Button>}
      <Button variant={current ? 'outline' : 'default'} disabled={busy || !name.trim()}
        onClick={() => void save(undefined)}>{current ? m.saveNew : m.save}</Button>
    </div>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {saved && <p role="status" className="text-sm">{m.saved}{' '}
      <Link className="text-primary underline" to={`/rules?rule=${saved.id}`}>{m.openRule}</Link></p>}
  </section>
}
