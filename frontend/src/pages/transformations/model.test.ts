import { describe, expect, it } from 'vitest'

import type { CustomFieldDefinition } from '@/api/types'

import { dateExample, draftOf, emptyOperation, placeholders, serializeOperation, type OperationDraft } from './model'

const fields: CustomFieldDefinition[] = [
  { id: 7, name: 'Période concernée', data_type: 'string', extra_data: {} },
  { id: 8, name: 'Validé', data_type: 'boolean', extra_data: {} },
  { id: 9, name: 'Montant', data_type: 'monetary', extra_data: {} },
  { id: 10, name: 'Choice', data_type: 'select',
    extra_data: { select_options: [{ id: 'opaque', label: 'Été' }] } },
]

describe('M6 authoring serialization', () => {
  it('uses stable custom IDs for Unicode template bindings', () => {
    const draft = { ...emptyOperation(), operation: 'template' as const,
      template: 'Relevé de vacations – {Période concernée}',
      bindings: { 'Période concernée': 'custom_field:7' } }
    expect(placeholders(draft.template)).toEqual(['Période concernée'])
    expect(serializeOperation(draft, fields)).toEqual({
      operation: 'template', field: { source: 'core', name: 'title' },
      template: 'Relevé de vacations – {Période concernée}',
      bindings: { 'Période concernée': {
        source: 'custom_field', field_id: 7, display_name: 'Période concernée',
      } },
    })
  })

  it('writes only the options that differ from the default', () => {
    const draft = { ...emptyOperation(), operation: 'template' as const, template: '{d} {n}',
      bindings: { d: 'core:created', n: 'custom_field:7' },
      options: { d: { dateFormat: 'YYYY-MM' as const }, n: { dateFormat: 'YYYY' as const, fallback: '' } } }
    expect(serializeOperation(draft, fields)).toMatchObject({
      options: { d: { date_format: 'YYYY-MM' }, n: { fallback: '' } } })
    const plain = serializeOperation({ ...draft, options: { d: { dateFormat: 'YYYY-MM-DD' } } }, fields)
    expect(plain).not.toHaveProperty('options')
    expect(dateExample('DD/MM/YYYY')).toBe('29/12/2026')
  })

  it('keeps false, money strings and select IDs intact', () => {
    expect(serializeOperation({ ...emptyOperation('custom_field:8'), operation: 'set', value: 'false' }, fields))
      .toMatchObject({ value: false })
    expect(serializeOperation({ ...emptyOperation('custom_field:9'), operation: 'set', value: 'EUR0.00' }, fields))
      .toMatchObject({ value: 'EUR0.00' })
    expect(serializeOperation({ ...emptyOperation('custom_field:10'), operation: 'set', value: 'opaque' }, fields))
      .toMatchObject({ value: 'opaque' })
  })

  it('reopens every kind of change as it was written', () => {
    const drafts: OperationDraft[] = [
      { ...emptyOperation(), value: 'Invoice' },
      { ...emptyOperation('core:document_type'), value: '4' },
      { ...emptyOperation('core:tags'), value: '3,5' },
      { ...emptyOperation('custom_field:7'), operation: 'fill', value: 'x', when: ['absent'] },
      { ...emptyOperation('custom_field:7'), operation: 'clear', clearState: 'null' },
      { ...emptyOperation(), operation: 'replace', find: 'a', replacement: 'b' },
      { ...emptyOperation(), operation: 'normalize', normalize: 'upper' },
      { ...emptyOperation('custom_field:7'), operation: 'copy', copySource: 'core:title', when: ['absent'] },
      { ...emptyOperation('core:tags'), operation: 'tags_delta', addTags: [3], removeTags: [4] },
      { ...emptyOperation(), operation: 'template', template: '{day} {who}',
        bindings: { day: 'core:created', who: 'core:correspondent' },
        options: { day: { dateFormat: 'YYYY' }, who: { dateFormat: 'YYYY-MM-DD', fallback: 'nobody' } } },
    ]
    for (const draft of drafts) {
      const operation = serializeOperation(draft, fields)
      expect(serializeOperation(draftOf(operation as Parameters<typeof draftOf>[0]), fields)).toEqual(operation)
    }
  })

  it('rejects unknown bindings and invalid integer input before request', () => {
    expect(() => serializeOperation({ ...emptyOperation(), operation: 'template',
      template: '{Missing field}' }, fields)).toThrow()
    expect(() => serializeOperation({ ...emptyOperation('core:correspondent'), operation: 'set', value: 'abc' }, fields)).toThrow()
  })
})
