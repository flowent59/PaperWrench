/** Saved displays: a search with its columns and its sort. */

import { useQueryClient } from '@tanstack/react-query'
import * as React from 'react'

import { savedViewsApi } from '@/api/client'
import type { SavedExplorerView, SavedExplorerViewDefinition } from '@/api/types'
import { inputClass } from '@/components/scans/styles'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { messages } from '@/i18n/messages'

export function SavedViews({ views, initial, definition, onOpen }: {
  views: SavedExplorerView[]
  /** Opened by the page itself. */
  initial?: SavedExplorerView
  definition: SavedExplorerViewDefinition
  onOpen: (definition: SavedExplorerViewDefinition) => void
}) {
  const m = messages.explorer
  const cache = useQueryClient()
  const [open, setOpen] = React.useState(false)
  const [picked, setPicked] = React.useState<number | '' | null>(null)
  const [edited, setEdited] = React.useState<{ name: string; is_default: boolean } | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState('')
  const id = picked ?? initial?.id ?? ''
  const view = views.find(item => item.id === id)
  const { name, is_default } = edited ?? { name: view?.name ?? '', is_default: view?.is_default ?? false }

  async function run(action: () => Promise<number | ''>) {
    setBusy(true); setError('')
    try {
      const next = await action()
      await cache.invalidateQueries({ queryKey: ['saved-views'] })
      setPicked(next); setEdited(null)
    } catch (cause) { setError(errorMessage(cause, m.savedViewError)) }
    finally { setBusy(false) }
  }

  return <div className="relative">
    <Button variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>{m.savedViews}</Button>
    {open && <div className="absolute right-0 z-10 mt-1 w-80 max-w-[85vw] space-y-3 rounded-md border bg-card p-3 text-sm shadow-md">
      <p className="text-muted-foreground">{m.savedViewsHelp}</p>
      <select aria-label={m.savedViews} className={`${inputClass} w-full`} value={id} disabled={busy}
        onChange={event => {
          const next = views.find(item => item.id === Number(event.target.value))
          setPicked(next?.id ?? ''); setEdited(null)
          if (next) onOpen(next.definition)
        }}>
        <option value="">{m.chooseSavedView}</option>
        {views.map(item => <option key={item.id} value={item.id}>
          {item.name}{item.is_default ? ` · ${m.defaultView}` : ''}</option>)}
      </select>
      <label className="block space-y-1"><span className="block">{m.savedViewName}</span>
        <input className={`${inputClass} w-full`} value={name}
          onChange={event => setEdited({ name: event.target.value, is_default })} /></label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={is_default}
        onChange={event => setEdited({ name, is_default: event.target.checked })} />{m.defaultView}</label>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy || !name.trim()} onClick={() => void run(async () => {
          const data = { name, definition, is_default }
          return (view ? await savedViewsApi.update(view.id, data) : await savedViewsApi.create(data)).id
        })}>{view ? m.updateView : m.saveView}</Button>
        {view && <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => {
          await savedViewsApi.remove(view.id); return ''
        })}>{m.deleteView}</Button>}
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>}
  </div>
}
