import { describe, expect, it } from 'vitest'

import type { SchemaRule } from '@/api/types'
import { FIELDS } from '@/components/scans/test-utils'

import { describeRule, isRuleReady, kindsFor, newRule } from './model'

const options = { fields: FIELDS, grouping: undefined, error: null,
  references: { correspondent: [{ id: 5, name: 'Bank' }] } }
const [created, correspondent, number, total, , category] = FIELDS as [
  (typeof FIELDS)[number], (typeof FIELDS)[number], (typeof FIELDS)[number],
  (typeof FIELDS)[number], (typeof FIELDS)[number], (typeof FIELDS)[number],
]

describe('schema rule kinds', () => {
  it('only offers the kinds a field type supports', () => {
    expect(kindsFor(number, FIELDS)).toEqual(['required', 'equals', 'pattern', 'required_when', 'unique'])
    expect(kindsFor(total, FIELDS)).toEqual(['required', 'equals', 'range', 'compare', 'required_when', 'unique'])
    // No other date field to compare with.
    expect(kindsFor(created, FIELDS)).not.toContain('compare')
    expect(kindsFor({ ...number, field_type: 'tag_set' }, FIELDS)).toEqual(['required', 'required_when'])
  })

  it('compares a field with another one of the same family', () => {
    expect(newRule(total, 'compare', FIELDS)).toMatchObject({
      kind: 'compare', operator: 'equals', other_field: { field_id: 3 }, other_type: 'monetary',
    })
  })

  it('waits for the values a rule needs', () => {
    const range = newRule(total, 'range', FIELDS)
    expect(isRuleReady(range)).toBe(false)
    expect(isRuleReady({ ...range, minimum: '10.00' } as SchemaRule)).toBe(true)
    expect(isRuleReady(newRule(correspondent, 'equals', FIELDS))).toBe(false)
    expect(isRuleReady(newRule(number, 'equals', FIELDS))).toBe(true)
  })

  it('describes rules with names instead of identifiers', () => {
    expect(describeRule(newRule(category, 'equals', FIELDS), options)).toBe('“Category” is equal to Approved')
    expect(describeRule({ ...newRule(correspondent, 'equals', FIELDS), value: 5 } as SchemaRule, options))
      .toBe('“Correspondent” is equal to Bank')
    expect(describeRule(newRule(number, 'pattern', FIELDS), options)).toBe('“Invoice number” matches Digits only')
    expect(describeRule(newRule(number, 'required_when', FIELDS), options))
      .toBe('“Invoice number” is required when “Created date” is filled in')
  })
})
