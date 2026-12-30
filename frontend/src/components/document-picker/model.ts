/**
 * What the picker shows, read from and written to an ordinary FilterSet.
 *
 * One choice per field, all of them required together. Several values of the
 * same field mean "any of them", which Paperless can always answer. A filter
 * that says more than this is left untouched and edited in the advanced form.
 */

import type {
  DatasetQuery, FieldCapability, FilterCondition, FilterNode, FilterOperator, FilterSet, Period,
} from '@/api/types'
import { refFor, valueLabel, type FieldOptions } from '@/components/scans/fields'
import { fillIn, formatDateValue, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { emptyFilterSet, fieldKey, findOperator, isEmpty } from '@/pages/explorer/filter-builder/model'
import { PERIODS } from '@/pages/explorer/filter-builder/periods'

export type TagMode = 'has_any_of' | 'has_all_of' | 'has_none_of'

export type Choice =
  | { kind: 'values'; values: (number | string)[]; tagMode?: TagMode }
  | { kind: 'text'; text: string; exact: boolean }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'period'; period: Period }
  | { kind: 'range'; min: string | number | null; max: string | number | null }
  | { kind: 'filled' }
  | { kind: 'unfilled' }

export type Panel = 'values' | 'text' | 'boolean' | 'date' | 'range' | 'filled'

const TAG_MODES: FilterOperator[] = ['has_any_of', 'has_all_of', 'has_none_of']

/** How a value of this field is chosen. */
export function panelFor(field: FieldCapability): Panel {
  switch (field.field_type) {
    case 'reference': case 'tag_set': case 'select': return 'values'
    case 'text': case 'long_text': case 'url': return 'text'
    case 'boolean': return 'boolean'
    case 'date': case 'datetime': return 'date'
    case 'integer': case 'float': case 'monetary': return 'range'
    default: return 'filled'
  }
}

export const canBeUnfilled = (field: FieldCapability) => field.unfilled?.expression != null
const presentOperator = (field: FieldCapability): FilterOperator | undefined =>
  (['is_present', 'has_value'] as const).find(operator => findOperator(field, operator))
export const canBeFilled = (field: FieldCapability) => presentOperator(field) !== undefined

function sameNode(node: FilterNode, other: FilterNode): boolean {
  if (node.kind === 'condition' && other.kind === 'condition') {
    return fieldKey(node) === fieldKey(other) && node.operator === other.operator && node.value == null
  }
  return node.kind === 'group' && other.kind === 'group' && node.operator === other.operator
    && node.children.length === other.children.length
    && node.children.every((child, index) => {
      const match = other.children[index]
      return match !== undefined && sameNode(child, match)
    })
}

function isUnfilled(node: FilterNode, field: FieldCapability): boolean {
  const expression = field.unfilled?.expression
  return expression != null && sameNode(node, expression)
}

function owner(node: FilterNode, fields: FieldCapability[]): FieldCapability | undefined {
  return fields.find(field => (node.kind === 'condition' && fieldKey(node) === field.key)
    || isUnfilled(node, field))
}

function readBounds(nodes: FilterCondition[]): Choice | null {
  const bounds = { min: null, max: null } as { min: string | number | null; max: string | number | null }
  for (const node of nodes) {
    const side = node.operator === 'greater_or_equal' ? 'min' : node.operator === 'less_or_equal' ? 'max' : null
    if (side === null || bounds[side] !== null) return null
    if (typeof node.value !== 'string' && typeof node.value !== 'number') return null
    bounds[side] = node.value
  }
  return { kind: 'range', ...bounds }
}

function read(nodes: FilterNode[], field: FieldCapability): Choice | null {
  const [first] = nodes
  if (first === undefined) return null
  if (nodes.length === 1 && isUnfilled(first, field)) return { kind: 'unfilled' }
  if (!nodes.every((node): node is FilterCondition => node.kind === 'condition')) return null
  const panel = panelFor(field)
  const single = nodes.length === 1 ? nodes[0] : undefined
  if (single && single.operator === presentOperator(field)) return { kind: 'filled' }
  if (panel === 'date' && single?.operator === 'in_period') {
    return { kind: 'period', period: single.value as Period }
  }
  if (panel === 'date' || panel === 'range') {
    if (single?.operator === 'equals' && field.field_type !== 'datetime' && single.value != null) {
      return { kind: 'range', min: single.value as string, max: single.value as string }
    }
    return readBounds(nodes)
  }
  if (!single) return null
  if (panel === 'values') {
    if (field.field_type === 'tag_set') {
      return TAG_MODES.includes(single.operator) && Array.isArray(single.value)
        ? { kind: 'values', values: single.value as number[], tagMode: single.operator as TagMode } : null
    }
    if (single.operator === 'equals' && single.value != null) {
      return { kind: 'values', values: [single.value as number | string] }
    }
    return single.operator === 'in' && Array.isArray(single.value)
      ? { kind: 'values', values: single.value as (number | string)[] } : null
  }
  if (panel === 'boolean') {
    return single.operator === 'equals' && typeof single.value === 'boolean'
      ? { kind: 'boolean', value: single.value } : null
  }
  if (panel === 'text' && (single.operator === 'contains' || single.operator === 'equals')
    && typeof single.value === 'string') {
    return { kind: 'text', text: single.value, exact: single.operator === 'equals' }
  }
  return null
}

function nodesOf(filters: FilterSet, field: FieldCapability): FilterNode[] {
  return filters.root.children.filter(node =>
    (node.kind === 'condition' && fieldKey(node) === field.key) || isUnfilled(node, field))
}

export function choiceOf(filters: FilterSet, field: FieldCapability): Choice | null {
  return read(nodesOf(filters, field), field)
}

/** The picker can show and change this filter without losing anything. */
export function isSimple(filters: FilterSet, fields: FieldCapability[]): boolean {
  return (filters.root.operator === 'and' || filters.root.children.length < 2)
    && filters.root.children.every(node => {
      const field = owner(node, fields)
      return field !== undefined && choiceOf(filters, field) !== null
    })
}

/** The fields in use, in the order they were added. */
export function usedFields(filters: FilterSet, fields: FieldCapability[]): FieldCapability[] {
  const used: FieldCapability[] = []
  for (const node of filters.root.children) {
    const field = owner(node, fields)
    if (field && !used.includes(field)) used.push(field)
  }
  return used
}

function nodesFor(field: FieldCapability, choice: Choice): FilterNode[] {
  const condition = (operator: FilterOperator, value: unknown = null): FilterCondition =>
    ({ kind: 'condition', field: refFor(field), operator, value })
  switch (choice.kind) {
    case 'unfilled': return field.unfilled?.expression ? [structuredClone(field.unfilled.expression)] : []
    case 'filled': {
      const operator = presentOperator(field)
      return operator ? [condition(operator)] : []
    }
    case 'values': {
      const [value] = choice.values
      if (value === undefined) return []
      if (field.field_type === 'tag_set') return [condition(choice.tagMode ?? 'has_any_of', choice.values)]
      return [choice.values.length === 1 ? condition('equals', value) : condition('in', choice.values)]
    }
    case 'text': return choice.text === '' ? []
      : [condition(choice.exact ? 'equals' : 'contains', choice.text)]
    case 'boolean': return [condition('equals', choice.value)]
    case 'period': return [condition('in_period', choice.period)]
    case 'range': return [
      ...(choice.min === null ? [] : [condition('greater_or_equal', choice.min)]),
      ...(choice.max === null ? [] : [condition('less_or_equal', choice.max)]),
    ]
  }
}

/** Replace what is asked of one field, in place. `null` asks nothing of it. */
export function withChoice(filters: FilterSet, field: FieldCapability, choice: Choice | null): FilterSet {
  const old = nodesOf(filters, field)
  const next = choice === null ? [] : nodesFor(field, choice)
  const at = old[0] === undefined ? filters.root.children.length : filters.root.children.indexOf(old[0])
  const before = filters.root.children.slice(0, at).filter(node => !old.includes(node))
  const after = filters.root.children.slice(at).filter(node => !old.includes(node))
  return { root: { ...filters.root, operator: 'and', children: [...before, ...next, ...after] } }
}

/** Add or remove one value, keeping the others. */
export function toggleValue(choice: Choice | null, value: number | string): Choice | null {
  const current = choice?.kind === 'values' ? choice : { kind: 'values' as const, values: [] }
  const values = current.values.includes(value)
    ? current.values.filter(item => item !== value) : [...current.values, value]
  return values.length === 0 ? null : { ...current, values }
}

const dateText = (value: string | number) => formatDateValue(`${value}T00:00:00`)

const amountText = (value: string | number) => formatNumber(Number(value))

/** What was chosen for one field, without the name of the field. */
export function describeChoice(field: FieldCapability, choice: Choice, options: FieldOptions): string {
  const m = messages.picker
  switch (choice.kind) {
    case 'unfilled': return m.withoutValue(field.key, m.unfilled)
    case 'filled': return m.filled
    case 'boolean': return choice.value ? m.yes : m.no
    case 'period': return m.period(choice.period, choice.period)
    case 'text': return fillIn(choice.exact ? m.exactly : m.containing, { text: choice.text })
    case 'values': {
      const names = choice.values.map(value => valueLabel(refFor(field), value, options))
      if (choice.tagMode === 'has_none_of') return fillIn(m.without, { names: names.join(', ') })
      return names.join(choice.tagMode === 'has_all_of' ? ` ${m.and} ` : ` ${m.or} `)
    }
    case 'range': {
      const isDate = panelFor(field) === 'date'
      const text = isDate ? dateText : amountText
      if (choice.min !== null && choice.min === choice.max) return text(choice.min)
      if (choice.min === null) return choice.max === null ? ''
        : fillIn(isDate ? m.until : m.atMost, { value: text(choice.max) })
      if (choice.max === null) return fillIn(isDate ? m.since : m.atLeast, { value: text(choice.min) })
      return fillIn(isDate ? m.betweenDates : m.between, { min: text(choice.min), max: text(choice.max) })
    }
  }
}

const NAMELESS = ['core:document_type', 'core:correspondent', 'core:created', 'core:tags', 'core:title']

function phrasePart(field: FieldCapability, choice: Choice, options: FieldOptions): string {
  const m = messages.picker
  const text = describeChoice(field, choice, options)
  const known = NAMELESS.includes(field.key)
  const lower = text.charAt(0).toLocaleLowerCase() + text.slice(1)
  if (choice.kind === 'unfilled') {
    return known && field.key !== 'core:title' ? lower : fillIn(m.fieldUnfilled, { field: field.label })
  }
  if (choice.kind === 'filled') return fillIn(m.fieldFilled, { field: field.label })
  if (choice.kind === 'period' && known) return lower
  if (field.key === 'core:title' && choice.kind === 'text' && !choice.exact) {
    return fillIn(m.titleHas, { text: choice.text })
  }
  return known ? text : fillIn(m.fieldValue, { field: field.label, value: text })
}

export function searchPhrase(search: DatasetQuery['search']): string {
  if (!search || search.text.trim() === '') return ''
  const m = messages.picker
  return fillIn(search.mode === 'title' ? m.titleHas : search.mode === 'content' ? m.contentHas : m.queryIs,
    { text: search.text.trim() })
}

/** One short sentence for the whole selection: "Facture, cette année". */
export function describeQuery(query: DatasetQuery, options: FieldOptions): string {
  const m = messages.picker
  const filters = query.filters ?? emptyFilterSet()
  const search = searchPhrase(query.search)
  if (isEmpty(filters) && search === '') return m.everything
  if (options.fields.length === 0) return search
  const parts = isSimple(filters, options.fields)
    ? usedFields(filters, options.fields).map(field =>
      phrasePart(field, choiceOf(filters, field) as Choice, options))
    : [m.advancedSelection]
  const text = [...parts, search].filter(Boolean).join(', ')
  return text.charAt(0).toLocaleUpperCase() + text.slice(1)
}

export interface Suggestion {
  id: string
  label: string
  count?: number | null | undefined
  query: DatasetQuery
}

const plain = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase().trim()

/** What the typed text may mean. The first ones are the likeliest. */
export function suggestionsFor(
  typed: string, query: DatasetQuery, options: FieldOptions, allowSearch: boolean,
): Suggestion[] {
  const m = messages.picker
  const text = typed.trim()
  if (text === '') return []
  const wanted = plain(text)
  const filters = query.filters ?? emptyFilterSet()
  const found: (Suggestion & { rank: number })[] = []
  const offer = (field: FieldCapability, name: string, choice: Choice | null, count?: number | null) => {
    const at = plain(name).split(/\s+/u).some(word => word.startsWith(wanted)) || plain(name).startsWith(wanted)
    if (choice === null || (!at && !(wanted.length > 1 && plain(name).includes(wanted)))) return
    found.push({ id: `${field.key}:${name}`, label: fillIn(m.suggestion, { field: field.label, value: name }),
      count, rank: plain(name) === wanted ? 0 : at ? 1 : 2,
      query: { ...query, filters: withChoice(filters, field, choice) } })
  }
  for (const field of options.fields) {
    const current = choiceOf(filters, field)
    if (panelFor(field) === 'values') {
      const names = field.field_type === 'select'
        ? field.select_options.map(option => ({ id: option.id, name: option.label, document_count: null }))
        : options.references[field.reference_kind ?? ''] ?? []
      for (const item of names) {
        if (current?.kind === 'values' && current.values.includes(item.id)) continue
        offer(field, item.name, toggleValue(current, item.id), item.document_count)
      }
    }
    if (field.key === 'core:created') {
      if (findOperator(field, 'in_period')) {
        for (const period of PERIODS) offer(field, m.period(period, period), { kind: 'period', period })
      }
      if (/^(19|20)\d\d$/u.test(text)) {
        offer(field, text, { kind: 'range', min: `${text}-01-01`, max: `${text}-12-31` })
      }
    }
  }
  const title = options.fields.find(field => field.key === 'core:title')
  const words: Suggestion[] = [
    ...(title ? [{ id: 'title', label: fillIn(m.titleHas, { text }),
      query: { ...query, filters: withChoice(filters, title, { kind: 'text', text, exact: false }) } }] : []),
    ...(allowSearch ? [{ id: 'content', label: fillIn(m.contentHas, { text }),
      query: { ...query, search: { mode: 'content' as const, text } } }] : []),
  ].map(item => ({ ...item, label: item.label.charAt(0).toLocaleUpperCase() + item.label.slice(1) }))
  const references = found.sort((a, b) => a.rank - b.rank).slice(0, 6)
  const exact = references.filter(item => item.rank === 0)
  return [...exact, ...references.filter(item => item.rank === 1), ...words,
    ...references.filter(item => item.rank === 2)].map(({ id, label, count, query: next }) =>
    ({ id, label, ...(count == null ? {} : { count }), query: next }))
}

/** The advanced form is needed: nothing here may be hidden from the user. */
export function needsAdvanced(query: DatasetQuery, options: FieldOptions): boolean {
  return options.fields.length > 0 && !isSimple(query.filters ?? emptyFilterSet(), options.fields)
}

export const isEverything = (query: DatasetQuery) =>
  isEmpty(query.filters ?? emptyFilterSet()) && !query.search?.text.trim()

