/** CSV round trip: export, correct in a spreadsheet, import, review, apply. */

import { messages } from '@/i18n/messages'

import { ExportCard } from './export'
import { ImportCard } from './import'

const RULES = ['fixed', 'empty', 'clear', 'reference', 'literal', 'save'] as const

export function CorrectionsPage() {
  const m = messages.corrections
  return <div className="space-y-6 p-6">
    <div>
      <h1 className="text-2xl font-semibold">{m.title}</h1>
      <p className="text-sm text-muted-foreground">{m.subtitle}</p>
    </div>
    <ExportCard />
    <details className="rounded-lg border p-4">
      <summary className="cursor-pointer font-semibold">{m.rulesTitle}</summary>
      <ul className="mt-3 list-disc space-y-2 pl-5 text-sm">{RULES.map(rule =>
        <li key={rule}>{m.rules[rule]}</li>)}</ul>
    </details>
    <ImportCard />
  </div>
}
