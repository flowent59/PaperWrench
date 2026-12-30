import { describe, expect, it } from 'vitest'

import type { SchemaRule } from '@/api/types'
import { listItem, PICKER_FIELDS } from '@/components/scans/test-utils'

import { checkOf, describeExample, exampleOf, patternLike, problemsIn, withCheck } from './checks'

const number = PICKER_FIELDS.find(field => field.key === 'custom_field:1')!
const base = { field: { source: 'custom_field' as const, field_id: 1 }, field_type: 'text' as const }
const range: SchemaRule = { kind: 'range', field: { source: 'custom_field', field_id: 2 }, field_type: 'monetary', minimum: '1', maximum: null }
const withNumber = (id: number, raw: string) => listItem(id, `Document ${id}`, { custom_fields: [
  { field_id: 1, kind: 'present', raw, monetary: null, select_option_id: null, select_label: null }] })

describe('an example instead of a pattern', () => {
  it.each(['FA-2026-0142', '12/2026', 'N°.42 (bis)', 'été 2026'])('accepts what looks like %s', example => {
    const pattern = patternLike(example)
    expect(new RegExp(`^(?:${pattern})$`, 'u').test(example)).toBe(true)
    expect(patternLike(exampleOf(pattern)!)).toBe(pattern)
  })

  it('explains what it understood, and leaves an expert pattern alone', () => {
    expect(describeExample('FA-1')).toBe('2 letters, « - », 1 digit')
    expect(exampleOf('[0-9]+|draft')).toBeNull()
  })
})

describe('checks of one field', () => {
  it('writes and reads back the same answer without touching other rules', () => {
    const check = { required: true, detail: 'like' as const, pattern: patternLike('FA-1') }
    const rules = withCheck([range], number, check)
    expect(rules).toHaveLength(3)
    expect(checkOf(rules, 'custom_field:1')).toEqual(check)
    expect(withCheck(rules, number, null)).toEqual([range])
  })

  it('finds empty, unusual and repeated values', () => {
    const rules: SchemaRule[] = [{ kind: 'required', ...base }, { kind: 'pattern', ...base, pattern: patternLike('A1'), ignore_case: false },
      { kind: 'unique', ...base, with_fields: [] }]
    const found = problemsIn([withNumber(1, 'A1'), withNumber(2, 'A1'), withNumber(3, 'A-1'), listItem(4, 'Empty'), withNumber(5, 'B2')], rules)
    expect(found.map(item => [item.document.id, item.reasons.map(reason => reason.reason)])).toEqual([
      [1, ['twice']], [2, ['twice']], [3, ['shape']], [4, ['empty']]])
  })
})
