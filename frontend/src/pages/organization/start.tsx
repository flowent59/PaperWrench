/** How to start. Nothing leaves before the person has seen the texts and pressed the button naming them. */

import { useState } from 'react'
import { Link } from 'react-router'

import { organizationApi } from '@/api/client'
import type { OrganizationDraft, OrganizationSample, SuggestionStatus } from '@/api/types'
import { Button } from '@/components/ui/button'
import { Choice, Step } from '@/components/ui/choice'
import { errorMessage } from '@/i18n/errors'
import { messages } from '@/i18n/messages'

import { starterDraft, THEMES, type Existing, type Theme } from './model'
import { ReadDocuments } from './read-documents'

interface Props {
  status: SuggestionStatus
  existing: Existing
  onReady: (draft: OrganizationDraft) => void
}

export function Start({ status, existing, onReady }: Props) {
  const m = messages.organization
  const [way, setWay] = useState<'documents' | 'starter' | null>(null)
  const [locked, setLocked] = useState(false)
  return <>
    <Step number={1} title={m.start}>
      <div className="grid gap-3 sm:grid-cols-2">{([
        ['documents', m.fromDocuments, m.fromDocumentsHelp], ['starter', m.fromStarter, m.fromStarterHelp],
      ] as const).map(([value, title, help]) => <Choice key={value} active={way === value} disabled={locked}
        onClick={() => setWay(value)}>
        <span className="block font-semibold">{title}</span>
        <span className="block font-normal text-muted-foreground">{help}</span></Choice>)}</div>
    </Step>
    {way === 'starter' && <Starter existing={existing} onReady={onReady} />}
    {way === 'documents' && !status.enabled && <Step number={2} title={m.pickTitle}>
      <p>{m.noAi}</p>
      <Link to="/settings" className="inline-block text-primary underline">{m.openSettings}</Link>
    </Step>}
    {way === 'documents' && status.enabled && <FromDocuments status={status} onReady={onReady} onBusy={setLocked} />}
  </>
}

function Starter({ existing, onReady }: Omit<Props, 'status'>) {
  const m = messages.organization
  const [themes, setThemes] = useState<ReadonlySet<Theme>>(new Set())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  async function propose() {
    const draft = starterDraft(themes, existing)
    setSaving(true); setError('')
    try { await organizationApi.saveDraft(draft); onReady(draft) }
    catch (cause) { setError(errorMessage(cause)); setSaving(false) }
  }
  return <Step number={2} title={m.themes}>
    <div className="grid gap-2 sm:grid-cols-2">{THEMES.map(theme => <label key={theme}
      className="flex min-h-11 items-center gap-2 rounded-lg border px-3 py-2 text-sm"><input type="checkbox"
        checked={themes.has(theme)} onChange={event => {
          const next = new Set(themes)
          if (event.target.checked) next.add(theme); else next.delete(theme)
          setThemes(next)
        }} />{m.starter[theme].name}</label>)}</div>
    <Button disabled={themes.size === 0 || saving} onClick={() => void propose()}>{m.seeProposal}</Button>
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </Step>
}

function FromDocuments({ status, onReady, onBusy }: Omit<Props, 'existing'> & { onBusy: (busy: boolean) => void }) {
  const m = messages.organization
  const [sample, setSample] = useState<OrganizationSample | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function pick() {
    setBusy(true); setError('')
    try { setSample(await organizationApi.sample()) }
    catch (cause) { setError(errorMessage(cause)) }
    finally { setBusy(false) }
  }
  if (sample?.items.length) return <ReadDocuments status={status} sample={sample}
    onReady={onReady} onBusy={onBusy} />
  return <Step number={2} title={m.pickTitle}>
    <p>{m.pickHelp}</p>
    <Button disabled={busy} onClick={() => void pick()}>{busy ? m.picking : m.pick}</Button>
    {sample && <p role="status">{m.nothing}</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </Step>
}
