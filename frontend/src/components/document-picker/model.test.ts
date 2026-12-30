import { describe, expect, it } from 'vitest'

import type { DatasetQuery, FilterSet } from '@/api/types'
import { PICKER_FIELDS } from '@/components/scans/test-utils'

import { choiceOf, describeQuery, isSimple, needsAdvanced, suggestionsFor, toggleValue, withChoice, type Choice } from './model'

const options = { fields: PICKER_FIELDS, grouping: undefined, error: null, references: {
  document_type: [{ id: 1, name: 'Invoice', document_count: 12 }, { id: 2, name: 'Payslip' }],
  correspondent: [{ id: 5, name: 'Électricité de France' }], tag: [{ id: 3, name: 'Paid' }, { id: 4, name: 'Late' }] } }
const field = (key: string) => PICKER_FIELDS.find(item => item.key === key)!
const EMPTY: FilterSet = { root: { kind: 'group', operator: 'and', children: [] } }
const asked = (...choices: [string, Choice][]): DatasetQuery =>
  ({ filters: choices.reduce((filters, [key, choice]) => withChoice(filters, field(key), choice), EMPTY) })

describe('one choice per field', () => {
  it.each<[string, Choice]>([
    ['core:document_type', { kind: 'values', values: [1] }],
    ['core:document_type', { kind: 'values', values: [1, 2] }],
    ['core:document_type', { kind: 'unfilled' }],
    ['core:correspondent', { kind: 'filled' }],
    ['core:tags', { kind: 'values', values: [3, 4], tagMode: 'has_all_of' }],
    ['core:created', { kind: 'period', period: 'this_year' }],
    ['core:created', { kind: 'range', min: '2026-01-01', max: '2026-12-31' }],
    ['core:created', { kind: 'range', min: null, max: '2026-12-31' }],
    ['core:title', { kind: 'text', text: 'bill', exact: false }],
    ['custom_field:1', { kind: 'text', text: 'FA-1', exact: true }],
    ['custom_field:1', { kind: 'unfilled' }],
    ['custom_field:2', { kind: 'range', min: '10', max: '20.50' }],
    ['custom_field:4', { kind: 'values', values: ['opt-1'] }],
  ])('reads back what it wrote for %s: %o', (key, choice) => {
    const filters = withChoice(EMPTY, field(key), choice)
    expect(choiceOf(filters, field(key))).toEqual(choice)
    expect(isSimple(filters, PICKER_FIELDS)).toBe(true)
    expect(withChoice(filters, field(key), null)).toEqual(EMPTY)
  })

  it('changes one answer in place and leaves the others', () => {
    const query = asked(['core:document_type', { kind: 'values', values: [1] }], ['core:tags', { kind: 'values', values: [3] }])
    const next = withChoice(query.filters!, field('core:document_type'), { kind: 'values', values: [2] })
    expect(next.root.children.map(node => node.kind === 'condition' && node.value)).toEqual([2, [3]])
    expect(toggleValue({ kind: 'values', values: [3], tagMode: 'has_none_of' }, 4)).toEqual({ kind: 'values', values: [3, 4], tagMode: 'has_none_of' })
    expect(toggleValue({ kind: 'values', values: [3] }, 3)).toBeNull()
  })

  it('never hides a filter it cannot say', () => {
    const condition = (operator: 'starts_with' | 'contains') => ({ kind: 'condition' as const,
      field: { source: 'custom_field' as const, field_id: 1 }, operator, value: 'FA' })
    const deleted = { ...condition('contains'), field: { source: 'custom_field' as const, field_id: 99 } }
    for (const filters of [
      { root: { ...EMPTY.root, children: [condition('starts_with')] } },
      { root: { ...EMPTY.root, children: [condition('contains'), condition('contains')] } },
      { root: { ...EMPTY.root, operator: 'or' as const, children: [condition('contains'), ...asked(['core:tags', { kind: 'values', values: [3] }]).filters!.root.children] } },
      { root: { ...EMPTY.root, children: [deleted] } },
    ]) expect(needsAdvanced({ filters }, options)).toBe(true)
  })
})

describe('the selection as a sentence', () => {
  it.each<[DatasetQuery, string]>([
    [{}, 'All documents'],
    [asked(['core:document_type', { kind: 'values', values: [1, 2] }], ['core:created', { kind: 'period', period: 'this_year' }]), 'Invoice or Payslip, this year'],
    [asked(['core:correspondent', { kind: 'unfilled' }], ['custom_field:2', { kind: 'range', min: '10', max: null }]), 'No correspondent, Total at least 10'],
    [asked(['core:tags', { kind: 'values', values: [3], tagMode: 'has_none_of' }], ['custom_field:1', { kind: 'unfilled' }]), 'Without Paid, Invoice number empty'],
    [{ search: { mode: 'content', text: 'water' } }, 'Text containing “water”'],
  ])('%o', (query, text) => { expect(describeQuery(query, options)).toBe(text) })
})

describe('typing instead of choosing', () => {
  const labels = (text: string, query: DatasetQuery = {}, search = true) => suggestionsFor(text, query, options, search).map(item => item.label)

  it('understands names without accents, periods and years, before plain words', () => {
    expect(labels('elec')).toEqual(['Correspondent: Électricité de France', 'Title containing “elec”', 'Text containing “elec”'])
    expect(labels('2026')[0]).toBe('Document date: 2026')
    expect(labels('this')).toContain('Document date: This year')
    expect(labels('elec', {}, false)).not.toContain('Text containing “elec”')
    expect(labels('  ')).toEqual([])
  })

  it('adds a second value of the same field to the first', () => {
    const query = asked(['core:document_type', { kind: 'values', values: [1] }])
    expect(labels('invoice', query)).not.toContain('Type: Invoice')
    const added = suggestionsFor('pay', query, options, true).find(item => item.label === 'Type: Payslip')
    expect(choiceOf(added!.query.filters!, field('core:document_type'))).toEqual({ kind: 'values', values: [1, 2] })
  })
})
