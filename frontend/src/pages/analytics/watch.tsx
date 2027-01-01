/** Amounts out of the ordinary, amounts that come back, and dates ahead: to check, never an error. */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'
import { Link } from 'react-router'

import { analyticsApi } from '@/api/client'
import type { RegularAmount, WatchResult, WatchSettings } from '@/api/types'
import { formatPercent, formatValue } from '@/components/charts/values'
import { PaperlessLink } from '@/components/documents/paperless-link'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { fillIn, formatDateValue, formatNumber, intlLocale, labelled } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { exactIdsHref } from '@/pages/quality/navigation'

const KEY = ['analytics', 'watch'] as const
/** The first ones are enough to start with. */
const FIRST = 10
const LINK = 'text-primary underline focus-ring'

interface Signal { id: string; dismissed: boolean; field_name: string; correspondent: string | null; document_type: string | null }

const origin = (item: Signal) => [item.correspondent, item.document_type, item.field_name].filter(Boolean).join(' · ')

/** What a button of the list is about. */
const naming = (item: Signal) => 'title' in item ? String(item.title) : origin(item)

function Section<T extends Signal>({ title, help, empty, items, busy, onDismiss, children }: {
  title: string; help: string; empty: string; items: T[]; busy: boolean
  onDismiss: (item: T, dismissed: boolean) => void
  children: (item: T) => React.ReactNode
}) {
  const m = messages.watch
  const [all, setAll] = React.useState(false)
  const [more, setMore] = React.useState(false)
  const aside = items.filter(item => item.dismissed).length
  const kept = items.filter(item => all || !item.dismissed)
  const shown = more ? kept : kept.slice(0, FIRST)
  return <section aria-label={title} className="space-y-3">
    <h2 className="text-lg font-semibold">{title}</h2>
    <p className="text-sm text-muted-foreground">{help}</p>
    {shown.length === 0 ? <p role="status" className="text-sm">{empty}</p>
      : <ul className="divide-y rounded-lg border bg-card shadow-sm">{shown.map(item =>
        <li key={item.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
          <div className="min-w-0 flex-1 basis-60 space-y-1 break-words text-sm">{children(item)}</div>
          <Button variant="ghost" size="sm" disabled={busy} aria-label={labelled(item.dismissed ? m.restore : m.dismiss, naming(item))}
            onClick={() => onDismiss(item, !item.dismissed)}>
            {item.dismissed ? m.restore : m.dismiss}</Button></li>)}</ul>}
    {kept.length > shown.length && <Button variant="outline" size="sm" onClick={() => setMore(true)}>
      {messages.analytics.showMore(kept.length - shown.length, formatNumber(kept.length - shown.length))}</Button>}
    {aside > 0 && <Button variant="link" size="sm" className="px-0 underline" onClick={() => setAll(!all)}>
      {all ? m.hideDismissed : m.showDismissed(aside, formatNumber(aside))}</Button>}
  </section>
}

function Regular({ item }: { item: RegularAmount }) {
  const m = messages.watch
  return <>
    <p className="flex flex-wrap items-center gap-2"><strong>{origin(item)}</strong>
      {item.stopped && <Badge variant="outline">{m.stopped}</Badge>}</p>
    <p>{fillIn(m.regularLine, { rhythm: m.rhythms[item.rhythm], value: formatValue(item.latest.value, item.unit),
      total: formatValue(item.yearly_total, item.unit) })}</p>
    {item.change && <p>{fillIn(item.change.percent > 0 ? m.rose : m.fell, { before: formatValue(item.change.before, item.unit),
      after: formatValue(item.change.after, item.unit), percent: formatPercent(item.change.percent),
      date: formatDateValue(item.change.day) })}</p>}
    <p><Link className={LINK} to={exactIdsHref(item.document_ids)}>
      {messages.analytics.documents(item.document_ids.length, formatNumber(item.document_ids.length))}</Link>
      <span className="text-muted-foreground"> · {fillIn(m.latest, { date: formatDateValue(item.latest.day) })}</span></p>
  </>
}

function Choices({ title, choices, chosen, onChange }: {
  title: string; choices: WatchResult['date_choices']; chosen: number[]; onChange: (chosen: number[]) => void
}) {
  return <fieldset className="min-w-0 space-y-1"><legend className="font-semibold">{title}</legend>
    {choices.length === 0 && <p>{messages.watch.noField}</p>}
    {choices.map(item => <label key={item.field_id} className="flex min-h-8 items-center gap-2">
      <input type="checkbox" checked={chosen.includes(item.field_id)} onChange={event => onChange(event.target.checked
        ? [...chosen, item.field_id] : chosen.filter(id => id !== item.field_id))} />{item.name}</label>)}</fieldset>
}

function Settings({ found, busy, onSave }: { found: WatchResult; busy: boolean; onSave: (settings: WatchSettings) => void }) {
  const m = messages.watch
  const [amounts, setAmounts] = React.useState(found.settings.amount_fields.length > 0
    ? found.settings.amount_fields : found.amount_choices.map(item => item.field_id))
  const [dates, setDates] = React.useState(found.settings.date_fields)
  const every = amounts.length === found.amount_choices.length
  return <details className="rounded-lg border bg-card" open={found.settings.date_fields.length === 0 && found.date_choices.length > 0 || undefined}>
    <summary className="cursor-pointer px-4 py-2.5 text-sm text-muted-foreground focus-ring">{m.settings}</summary>
    <div className="space-y-4 border-t p-4 text-sm">
      <div className="grid gap-4 sm:grid-cols-2">
        <Choices title={m.whichAmounts} choices={found.amount_choices} chosen={amounts} onChange={setAmounts} />
        <Choices title={m.whichDates} choices={found.date_choices} chosen={dates} onChange={setDates} />
      </div>
      <Button size="sm" disabled={busy || (amounts.length === 0 && found.amount_choices.length > 0)}
        onClick={() => onSave({ amount_fields: every ? [] : amounts.slice(0, 20), date_fields: dates.slice(0, 20) })}>{messages.analytics.keep}</Button>
    </div>
  </details>
}

export function WatchPage() {
  const m = messages.watch
  const cache = useQueryClient()
  const found = useQuery({ queryKey: KEY, queryFn: () => analyticsApi.watch() })
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<unknown>(null)
  const data = found.data

  async function run(action: () => Promise<unknown>) {
    setBusy(true); setError(null)
    try { await action(); await cache.invalidateQueries({ queryKey: KEY }) } catch (cause) { setError(cause) } finally { setBusy(false) }
  }
  const dismiss = (item: Signal, dismissed: boolean) => void run(() => analyticsApi.dismiss(item.id, dismissed))
  const month = (day: string) => new Intl.DateTimeFormat(intlLocale(), { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${day}T00:00:00Z`))

  return <div className="mx-auto max-w-6xl space-y-8">
    <div className="space-y-1"><h1 className="text-2xl font-semibold">{m.title}</h1>
      <p className="text-sm text-muted-foreground">{m.subtitle}</p></div>
    {found.isPending && <p role="status">{messages.analytics.computing}</p>}
    {found.isError && <p role="alert">{errorMessage(found.error)}</p>}
    {error !== null && <p role="alert" className="text-sm text-destructive">{errorMessage(error)}</p>}
    {data && <>
      <Section title={m.coming} help={m.comingHelp} items={data.coming} busy={busy} onDismiss={dismiss}
        empty={data.settings.date_fields.length === 0 ? m.chooseDates : m.noComing}>{item => <>
          <p className="text-xs text-muted-foreground">{month(item.day)}</p>
          <p><strong>{formatDateValue(item.day)}</strong> · <Link className={LINK} to={`/documents/${item.document_id}`}>{item.title}</Link></p>
          <p className="text-muted-foreground">{origin(item)}</p>
          <PaperlessLink documentId={item.document_id} title={item.title} /></>}</Section>
      <Section title={m.unusual} help={m.unusualHelp} empty={m.noUnusual} items={data.unusual} busy={busy} onDismiss={dismiss}>{item => <>
        <p><strong>{formatValue(item.value, item.unit)}</strong> · <Link className={LINK} to={`/documents/${item.document_id}`}>{item.title}</Link></p>
        <p>{fillIn(Number(item.value) > Number(item.usual) ? m.higher : m.lower, { usual: formatValue(item.usual, item.unit) })}</p>
        <p className="text-muted-foreground">{origin(item)} · {formatDateValue(item.day)}</p>
        <PaperlessLink documentId={item.document_id} title={item.title} />
        <details><summary className="cursor-pointer text-muted-foreground focus-ring">{m.compared}</summary>
          <ul className="mt-1 space-y-0.5">{item.compared.map(entry => <li key={entry.document_id}>
            <Link className={LINK} to={`/documents/${entry.document_id}`}>{formatDateValue(entry.day)}</Link>{' '}
            <span className="tabular">{formatValue(entry.value, item.unit)}</span>{' '}
            <PaperlessLink documentId={entry.document_id} title={null} className="text-xs" /></li>)}</ul></details></>}</Section>
      <Section title={m.regular} help={m.regularHelp} empty={m.noRegular} items={data.regular} busy={busy} onDismiss={dismiss}>
        {item => <Regular item={item} />}</Section>
      <Settings key={JSON.stringify(data.settings)} found={data} busy={busy}
        onSave={settings => void run(() => analyticsApi.watchSettings(settings))} />
    </>}
  </div>
}
