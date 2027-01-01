/** Decide on document types, tags and custom fields: from the documents, or from a ready-made base. */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'

import { organizationApi, suggestionsApi } from '@/api/client'
import { useCustomFields, useDocumentTypes, useTags } from '@/api/queries'
import type { OrganizationDraft } from '@/api/types'
import { STATUS_KEY } from '@/pages/suggestions/model'
import { errorMessage } from '@/i18n/errors'
import { formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { DRAFT_KEY, OVERVIEW_KEY, type Existing } from './model'
import { Review } from './review'
import { Start } from './start'

export function OrganizationPage() {
  const m = messages.organization
  const cache = useQueryClient()
  const draft = useQuery({ queryKey: DRAFT_KEY, queryFn: organizationApi.draft,
    // The page holds the latest version: a copy kept aside would only be older.
    staleTime: Infinity, gcTime: 0 })
  const status = useQuery({ queryKey: STATUS_KEY, queryFn: suggestionsApi.status })
  const [types, tags, fields] = [useDocumentTypes(), useTags(), useCustomFields()]
  const [round, setRound] = useState(0)
  const existing: Existing | null = types.data && tags.data && fields.data
    ? { document_type: types.data, tag: tags.data, custom_field: fields.data } : null
  const error = draft.error ?? status.error ?? types.error ?? tags.error ?? fields.error

  function open(next: OrganizationDraft | null) {
    cache.setQueryData(DRAFT_KEY, next)
    setRound(value => value + 1)
  }

  return <div className="mx-auto max-w-4xl space-y-5">
    <div>
      <h1 className="text-2xl font-semibold">{m.title}</h1>
      <p className="text-sm text-muted-foreground">{m.subtitle}</p>
    </div>
    {error != null && <p role="alert" className="text-destructive">{errorMessage(error)}</p>}
    {error == null && (draft.data === undefined || !status.data || !existing) && <p role="status">{messages.scans.loading}</p>}
    {draft.data !== undefined && status.data && existing && (draft.data
      ? <Review key={round} draft={draft.data} existing={existing} onRestart={() => open(null)} />
      : <><State /><Start key={round} status={status.data} existing={existing} onReady={open} /></>)}
  </div>
}

function State() {
  const m = messages.organization
  const overview = useQuery({ queryKey: OVERVIEW_KEY, queryFn: organizationApi.overview })
  if (overview.isError) return <p role="alert" className="text-destructive">{errorMessage(overview.error)}</p>
  if (!overview.data) return <p role="status">{messages.scans.loading}</p>
  const data = overview.data
  return <section aria-label={m.stateTitle} className="space-y-3 rounded-lg border bg-card p-4 shadow-sm sm:p-5">
    <h2 className="text-lg font-semibold">{m.stateTitle}</h2>
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">{([
      [m.state.documents, data.documents], [m.state.withoutType, data.without_type],
      [m.state.usedOnce, data.tags_used_once], [m.state.closeNames, data.close_names],
    ] as const).map(([label, count]) => <div key={label} className="flex flex-col-reverse justify-end rounded-md border p-3">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-2xl font-semibold">{formatNumber(count)}</dd>
    </div>)}</dl>
    <div className="flex flex-wrap gap-x-5 gap-y-1">
      {data.without_type > 0 && <Link to="/filing" className="text-primary underline">{messages.filing.entry}</Link>}
      {data.close_names > 0 && <Link to="/cleanup" className="text-primary underline">{m.cleanup}</Link>}
    </div>
  </section>
}
