/** What a person answers about a chart, and the definition it makes. Never an impossible one. */

import type {
  Calculation, ChartDefinition, ChartDisplay, ChartSource, CustomFieldRef, DatasetQuery, FieldRef, SavedAnalysis,
  SavedBoard, SavedChart, SavedStatement,
} from '@/api/types'
import { describeQuery } from '@/components/document-picker/model'
import type { FieldOptions } from '@/components/scans/fields'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { CREATED, dayFirst } from '@/pages/expectations/model'

export const MAX_SOURCES = 4
export const SAVED_KEY = ['analytics', 'saved'] as const

/** Documents, and what is read on them. `fields` is empty to count them. */
export interface Subject {
  applies_when: DatasetQuery
  fields: CustomFieldRef[]
  divided_by: CustomFieldRef | null
  period_field: FieldRef
}

export interface ChartDraft extends Omit<ChartDefinition, 'sources' | 'version'> {
  subject: Subject
  /** Other documents drawn on the same chart. */
  other: Subject | null
}

export const MODELS = ['yearly_cost', 'monthly_income', 'measure'] as const
export type Model = (typeof MODELS)[number]

export function blankSubject(): Subject {
  return { applies_when: {}, fields: [], divided_by: null, period_field: CREATED }
}

export function blankDraft(model: string | null): ChartDraft {
  const base: ChartDraft = { subject: blankSubject(), other: null, calculation: 'sum', display: 'bars', group_by: 'monthly',
    range: { kind: 'last_12_months' }, split_by: null, compare_years: false, cumulative: false, target: null, day_first: dayFirst() }
  if (model === 'yearly_cost') return { ...base, group_by: 'yearly', range: { kind: 'all' } }
  if (model === 'measure') return { ...base, calculation: 'last', display: 'line', range: { kind: 'all' } }
  return base
}

function sourcesOf(subject: Subject): ChartSource[] {
  const { applies_when, divided_by, period_field } = subject
  const fields = subject.fields.length > 0 ? subject.fields : [null]
  return fields.map(field => ({ applies_when, field, period_field,
    divided_by: field && divided_by && divided_by.field_id !== field.field_id ? divided_by : null }))
}

export function fromDefinition(definition: ChartDefinition): ChartDraft {
  const { sources, version: _, ...rest } = definition
  const same = (one: ChartSource, two: ChartSource) =>
    JSON.stringify([one.applies_when, one.period_field]) === JSON.stringify([two.applies_when, two.period_field])
  const first = sources[0] as ChartSource
  const subject = (found: ChartSource[]): Subject => ({ ...blankSubject(), ...(found[0] ? {
    applies_when: found[0].applies_when, divided_by: found.find(item => item.divided_by)?.divided_by ?? null,
    period_field: found[0].period_field } : {}), fields: found.flatMap(item => item.field ? [item.field] : []) })
  const others = sources.filter(item => !same(item, first))
  return { ...rest, subject: subject(sources.filter(item => same(item, first))), other: others.length > 0 ? subject(others) : null }
}

export function toDefinition(draft: ChartDraft): ChartDefinition {
  const { subject, other, ...rest } = draft
  const calculation = subject.fields.length === 0 ? 'count' : rest.calculation
  return { version: 1, sources: [...sourcesOf(subject), ...(other ? sourcesOf(other) : [])].slice(0, MAX_SOURCES),
    ...rest, calculation }
}

export const isDrawn = (display: ChartDisplay) => display === 'line' || display === 'bars'
export const isAdditive = (calculation: Calculation) => calculation === 'sum' || calculation === 'count'

/** Which answers still make sense next to the others. */
export function allowed(draft: ChartDraft) {
  const single = draft.other === null && draft.subject.fields.length <= 1
  const divided = draft.subject.divided_by !== null || (draft.other?.divided_by ?? null) !== null
  const additive = draft.subject.fields.length === 0 || (isAdditive(draft.calculation) && !divided)
  const shorter = isDrawn(draft.display) && draft.group_by !== 'yearly'
  return {
    split: single && draft.display !== 'number' && !draft.compare_years,
    share: single && additive,
    years: single && shorter && draft.split_by === null,
    cumulative: shorter && additive,
  }
}

/** Apply a change, then drop what it made impossible. */
export function change(draft: ChartDraft, next: Partial<ChartDraft>): ChartDraft {
  let result = { ...draft, ...next }
  if (result.subject.fields.length === 0) {
    result = { ...result, subject: { ...result.subject, divided_by: null },
      other: result.other && { ...result.other, fields: [], divided_by: null } }
  } else if (result.calculation === 'count') result = { ...result, calculation: 'sum' }
  if (result.display === 'share' && !allowed(result).share) result = { ...result, display: 'bars', split_by: null }
  if (result.display === 'share') result = { ...result, split_by: result.split_by ?? 'correspondent', compare_years: false }
  if (result.display === 'number') result = { ...result, split_by: null }
  if (result.compare_years && next.compare_years) result = { ...result, split_by: null, range: { kind: 'all' } }
  const possible = allowed(result)
  return { ...result, split_by: possible.split ? result.split_by : null,
    compare_years: result.compare_years && possible.years, cumulative: result.cumulative && possible.cumulative }
}

/** What is still missing before the chart can be drawn. */
export function problem(draft: ChartDraft): string | null {
  const m = messages.analytics
  const { range } = draft
  if (draft.other && draft.subject.fields.length > 0 && draft.other.fields.length === 0) return m.chooseOther
  if (range.kind === 'year' && !(range.year && range.year >= 1900 && range.year <= 2100)) return m.chooseYear
  if (range.kind === 'between' && !(range.start && range.end && range.start <= range.end)) return m.chooseDates
  if (draft.target && !(draft.target.value.trim() !== '' && Number.isFinite(Number(draft.target.value)))) return m.chooseTarget
  return null
}

export function autoName(draft: ChartDraft, options: FieldOptions): string {
  const m = messages.analytics
  const fields = draft.subject.fields.map(field => field.display_name ?? '').filter(Boolean).join(', ') || m.documentCount
  return fillIn(m.autoName[isDrawn(draft.display) ? draft.group_by : 'whole'], { field: fields,
    documents: describeQuery(draft.subject.applies_when, options) }).slice(0, 255)
}

/** A free name next to those already used: "Salaires (2)". */
export function copyName(name: string, used: string[]): string {
  for (let number = 2; ; number += 1) {
    const candidate = fillIn(messages.analytics.copyName, { name: name.slice(0, 245), number })
    if (!used.includes(candidate)) return candidate
  }
}

export function sorted(items: SavedAnalysis[] | undefined) {
  return {
    charts: (items ?? []).filter((item): item is SavedChart => item.kind === 'chart'),
    boards: (items ?? []).filter((item): item is SavedBoard => item.kind === 'board'),
    statements: (items ?? []).filter((item): item is SavedStatement => item.kind === 'statement'),
  }
}
