/** Change documents: what to do, on which ones, and what it gives, on one page. */

import * as React from 'react'
import { Link, useLocation } from 'react-router'

import { useCustomFields } from '@/api/queries'
import type { DatasetQuery, ExtractOperation, TransformationOperation, TransformationTarget } from '@/api/types'
import { useFieldOptions } from '@/components/scans/fields'
import { Button } from '@/components/ui/button'
import { Step } from '@/components/ui/choice'
import { errorMessage } from '@/i18n/errors'
import { labelled } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { ExportCard } from '@/pages/corrections/export'
import { ImportCard } from '@/pages/corrections/import'

import { ActionChoice, ActionForm, questionFor } from './form'
import { draftFrom, emptyDraft, operationsFor, type Action, type ActionDraft } from './model'
import { Outcome, TargetChoice, useTargets } from './outcome'

/** Used once per opening of the page. */
export interface ModifyState {
  targets?: TransformationTarget
  operations?: TransformationOperation[]
  action?: Action
  fieldKey?: string
}

export function ModifyRoute() {
  const location = useLocation()
  return <ModifyPage key={location.key} state={location.state as ModifyState | null} />
}

function ModifyPage({ state }: { state: ModifyState | null }) {
  const m = messages.modify
  const options = useFieldOptions()
  const fieldsQuery = useCustomFields()
  const fields = fieldsQuery.data ?? []
  const [edited, setDraft] = React.useState<ActionDraft | null>(() => state?.action
    ? { ...emptyDraft(state.action), fieldKey: state.fieldKey ?? '' } : null)
  const reopened = React.useMemo(() => state?.operations && fieldsQuery.data
    ? draftFrom(state.operations, fieldsQuery.data) : null, [state, fieldsQuery.data])
  // Operations too precise for this page are still applied as they are.
  const ready = edited === null && state?.operations && fieldsQuery.data && reopened === null ? state.operations : null
  const draft = edited ?? reopened ?? emptyDraft()
  const [extract, setExtract] = React.useState<ExtractOperation | null>(null)
  const [targets, setTargets] = React.useState<TransformationTarget>(state?.targets ?? { source: 'dataset', query: {} })
  const [applied, setApplied] = React.useState(false)
  const sample = useTargets(targets)
  const reading = draft.action === 'fill' && draft.way === 'read'
  const operations = ready ?? (reading ? extract && [extract] : operationsFor(draft, fields))
  const query: DatasetQuery = targets.source === 'dataset' ? targets.query : {}
  const sheet = draft.action === 'sheet'

  return <div className="mx-auto max-w-7xl space-y-5">
    <h1 className="text-2xl font-semibold">{m.title}</h1>
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <fieldset disabled={applied} aria-label={m.title} className="min-w-0 space-y-5">
        <Step number={1} title={m.chooseAction}>
          {ready ? <div className="space-y-2 text-sm"><p>{m.advancedOperations}</p>
            <Button variant="outline" size="sm" onClick={() => setDraft(emptyDraft())}>{m.startOver}</Button></div>
            : <ActionChoice value={draft.action} onChange={next => { setExtract(null); setDraft(next) }} />}
        </Step>
        <Step number={2} title={m.chooseDocuments}>
          <TargetChoice targets={targets} onChange={setTargets} disabled={applied} />
        </Step>
        {!ready && draft.action && !sheet && <Step number={3} title={questionFor(draft)}>
          <ActionForm draft={draft} onChange={next => setDraft(next)} fields={fields} options={options}
            documents={sample.documents} extract={extract} onExtract={setExtract}
            aiState={{ query, fieldId: Number(draft.fieldKey.replace('custom_field:', '')) || null }} />
        </Step>}
        {sheet && <Step number={3} title={questionFor(draft)}>
          <p className="text-sm">{m.sheetHelp}</p>
          <ExportCard targets={targets} /><ImportCard />
        </Step>}
        {fieldsQuery.isError && <p role="alert">{errorMessage(fieldsQuery.error)}</p>}
        <nav aria-label={m.more} className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
          <span>{labelled(m.more)}</span>
          <Link className="underline" to="/transformations"
            state={{ targets, ...(operations ? { operations } : {}) }}>{m.advanced}</Link>
          <Link className="underline" to="/extraction">{m.templates}</Link>
          <Link className="underline" to="/suggestions">{m.ai}</Link>
        </nav>
      </fieldset>
      {!sheet && <Outcome targets={targets} operations={operations} found={sample}
        waiting={draft.action ? m.waiting : m.start} onApplied={() => setApplied(true)} />}
    </div>
  </div>
}
