import { describe, expect, it } from 'vitest'

import type { ChartDefinition, CustomFieldRef } from '@/api/types'

import { allowed, blankDraft, blankSubject, change, copyName, fromDefinition, problem, toDefinition, type ChartDraft } from './model'

const field = (field_id: number): CustomFieldRef => ({ source: 'custom_field', field_id, display_name: `Field ${field_id}` })
const reading = (draft: ChartDraft, ...ids: number[]) => change(draft, { subject: { ...draft.subject, fields: ids.map(field) } })

describe('what a chart asks', () => {
  it('counts documents until a value is chosen, and keeps the calculation of the example', () => {
    const draft = blankDraft('measure')
    expect(toDefinition(draft)).toMatchObject({ calculation: 'count', sources: [{ field: null }] })
    expect(toDefinition(reading(draft, 2))).toMatchObject({ calculation: 'last', display: 'line', sources: [{ field: field(2) }] })
  })

  it('reads a saved chart back as it was asked', () => {
    const one = { applies_when: {}, field: field(2), divided_by: field(3), period_field: { source: 'core', name: 'created' } } as const
    const definition: ChartDefinition = { ...toDefinition(reading(blankDraft(null), 2)), sources: [one, { ...one, field: field(4) },
      { ...one, period_field: field(1), divided_by: null }] }
    const draft = fromDefinition(definition)
    expect(draft.subject.fields).toEqual([field(2), field(4)])
    expect(draft.other).toMatchObject({ fields: [field(2)], period_field: field(1) })
    expect(toDefinition(draft)).toEqual(definition)
  })

  it('never keeps answers that contradict each other', () => {
    const monthly = reading(blankDraft(null), 2)
    const split = change(monthly, { split_by: 'correspondent' })
    expect(change(split, { compare_years: true })).toMatchObject({ split_by: null, compare_years: true, range: { kind: 'all' } })
    expect(change(change(monthly, { compare_years: true }), { group_by: 'yearly' }).compare_years).toBe(false)
    expect(change(change(monthly, { cumulative: true }), { calculation: 'average' }).cumulative).toBe(false)
    expect(change(change(monthly, { display: 'share' }), { calculation: 'average' })).toMatchObject({ display: 'bars', split_by: null })
    expect(change(monthly, { display: 'share' }).split_by).toBe('correspondent')
    expect(allowed(reading(monthly, 2, 3))).toMatchObject({ split: false, share: false, years: false, cumulative: true })
  })

  it('says what is missing', () => {
    const draft = reading(blankDraft(null), 2)
    expect(problem(draft)).toBeNull()
    expect(problem({ ...draft, other: blankSubject() })).not.toBeNull()
    expect(problem({ ...draft, range: { kind: 'between', start: '2026-02-01', end: '2026-01-01' } })).not.toBeNull()
    expect(problem({ ...draft, range: { kind: 'year', year: null } })).not.toBeNull()
  })

  it('finds a free name for a copy', () => {
    expect(copyName('Salaries', ['Salaries', 'Salaries (2)'])).toBe('Salaries (3)')
  })
})
