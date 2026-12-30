/** Optional AI suggestions for empty custom fields: choose, send, review, apply. */

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useLocation } from 'react-router'

import { suggestionsApi } from '@/api/client'
import type { SuggestionCandidates, SuggestionStatus } from '@/api/types'
import { Card, CardContent } from '@/components/ui/card'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { ChooseCard, type Asked } from './choose'
import { STATUS_KEY } from './model'
import { Round } from './round'

export function SuggestionsPage() {
  const m = messages.suggestions
  const status = useQuery({ queryKey: STATUS_KEY, queryFn: suggestionsApi.status })
  return <div className="mx-auto max-w-6xl space-y-6">
    <div>
      <h1 className="text-2xl font-semibold">{m.title}</h1>
      <p className="text-sm text-muted-foreground">{m.subtitle}</p>
    </div>
    {status.isPending && <p role="status">{messages.scans.loading}</p>}
    {status.isError && <p role="alert">{errorMessage(status.error)}</p>}
    {status.data && !status.data.enabled && <Card><CardContent className="space-y-2 pt-6">
      <h2 className="text-lg font-semibold">{m.disabledTitle}</h2>
      <p className="break-words">{m.disabled}</p>
      <Link className="inline-block text-primary underline" to="/settings">{messages.organization.openSettings}</Link>
      <p className="text-sm text-muted-foreground">{m.native}</p>
    </CardContent></Card>}
    {status.data?.enabled && <Workspace status={status.data} />}
  </div>
}

function Workspace({ status }: { status: SuggestionStatus }) {
  const m = messages.suggestions
  const asked = useLocation().state as Asked | null
  const [found, setFound] = useState<{ round: number; candidates: SuggestionCandidates } | null>(null)
  return <>
    <div className="space-y-1 text-sm">
      <p className="break-words">{fillIn(m.limits, { host: status.host ?? '', model: status.model ?? '',
        remaining: formatNumber(status.remaining_today) })}</p>
      <p className="text-muted-foreground">{m.native}</p>
    </div>
    <ChooseCard asked={asked} onReset={() => setFound(null)} onFound={candidates =>
      setFound(current => ({ round: (current?.round ?? 0) + 1, candidates }))} />
    {found && <Round key={found.round} status={status} candidates={found.candidates} />}
  </>
}
