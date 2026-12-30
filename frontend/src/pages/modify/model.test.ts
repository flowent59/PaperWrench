import { describe, expect, it } from 'vitest'

import type { CustomFieldDefinition, TransformationOperation } from '@/api/types'
import { choiceOf } from '@/components/document-picker/model'
import { CUSTOM_FIELDS, PICKER_FIELDS } from '@/components/scans/test-utils'

import { describeOperations, draftFrom, emptyDraft, onlyComplete, operationsFor, PRESETS, type ActionDraft } from './model'

const fields: CustomFieldDefinition[] = [...CUSTOM_FIELDS, { id: 3, name: 'Paid on', data_type: 'date', extra_data: {} }]
const options = { fields: PICKER_FIELDS, grouping: undefined, error: null, references: {
  document_type: [{ id: 1, name: 'Invoice' }], tag: [{ id: 3, name: 'Paid' }] } }

const answers: [ActionDraft, string][] = [
  [{ ...emptyDraft('rename'), blocks: PRESETS[0]! }, 'rename to “Month - Type - Correspondent”'],
  [{ ...emptyDraft('rename'), separator: '_', blocks: [{ key: 'text', text: 'Bill' }, { key: 'custom_field:1' }] }, 'rename to “Bill_Invoice number”'],
  [{ ...emptyDraft('type'), reference: 1 }, 'set Type to “Invoice”'],
  [{ ...emptyDraft('add_tag'), tags: [3] }, 'add the tag Paid'],
  [{ ...emptyDraft('remove_tag'), tags: [3] }, 'remove the tag Paid'],
  [{ ...emptyDraft('fill'), way: 'same', fieldKey: 'custom_field:1', value: 'x' }, 'fill Invoice number with “x” if empty'],
  [{ ...emptyDraft('fill'), way: 'copy', fieldKey: 'custom_field:1', source: 'core:title' }, 'copy Title into Invoice number if empty'],
  [{ ...emptyDraft('clear'), fieldKey: 'custom_field:2' }, 'empty Total'],
  [{ ...emptyDraft('replace'), fieldKey: 'core:title', find: 'Scan', replacement: '' }, 'replace “Scan” with “” in Title'],
]

describe('from an action to its operations and back', () => {
  it.each(answers)('%o', (draft, text) => {
    const operations = operationsFor(draft, fields)
    expect(operations).toHaveLength(1)
    expect(describeOperations(operations!, options, fields)).toBe(text)
    expect(draftFrom(operations!, fields)).toEqual(draft)
  })

  it.each([
    emptyDraft(), emptyDraft('type'), emptyDraft('add_tag'), emptyDraft('replace'), emptyDraft('clear'),
    { ...emptyDraft('rename'), blocks: [{ key: 'text', text: 'Same for all' }] },
    { ...emptyDraft('fill'), way: 'same' as const, fieldKey: 'custom_field:2', value: 'ten' },
  ])('waits for the missing answer: %o', draft => { expect(operationsFor(draft, fields)).toBeNull() })

  it('reads an amount as people type it', () => {
    const amount = (value: string) => operationsFor({ ...emptyDraft('fill'), way: 'same', fieldKey: 'custom_field:2', value }, fields)?.[0]
    expect(amount('1 234,5')).toMatchObject({ value: '1234.50' })
    expect(amount('eur79.60')).toMatchObject({ value: 'EUR79.60' })
  })

  it('does not simplify what says more than the form can show', () => {
    const title = { source: 'core' as const, name: 'title' }
    const precise: TransformationOperation[][] = [
      [{ operation: 'set', field: title, value: 'New' }],
      [{ operation: 'normalize', field: title, mode: 'trim' }],
      [{ operation: 'tags_delta', field: { source: 'core', name: 'tags' }, add: [1], remove: [2] }],
      [{ operation: 'template', field: title, template: '{a} - {b}', options: { a: { fallback: 'none' } },
        bindings: { a: title, b: { source: 'core', name: 'created' } } }],
      [{ operation: 'clear', field: { source: 'custom_field', field_id: 1 }, state: 'null' }],
      [...operationsFor(answers[2]![0], fields)!, ...operationsFor(answers[3]![0], fields)!],
    ]
    for (const operations of precise) expect(draftFrom(operations, fields)).toBeNull()
  })
})

describe('documents an unattended change can handle', () => {
  it('asks for the fields it needs, once', () => {
    const operations = operationsFor({ ...emptyDraft('rename'), blocks: [{ key: 'core:correspondent' }, { key: 'custom_field:1' }] }, fields)!
    const once = onlyComplete({}, operations, PICKER_FIELDS)
    const keys = ['core:correspondent', 'custom_field:1']
    expect(keys.map(key => choiceOf(once.filters!, PICKER_FIELDS.find(field => field.key === key)!))).toEqual([{ kind: 'filled' }, { kind: 'filled' }])
    expect(onlyComplete(once, operations, PICKER_FIELDS)).toEqual(once)
  })
})
