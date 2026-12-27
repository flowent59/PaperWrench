import { describe, expect, it } from 'vitest'

import type { ExtractionTemplate } from '@/api/types'
import { messages } from '@/i18n/messages'

import { applyExample, buildPattern, emptyDraft, serialize, targetKeys, toDraft, withOrigin } from './model'

const fields = [
  { id: 1, name: 'Référence', data_type: 'string', extra_data: {} },
  { id: 2, name: 'Montant', data_type: 'monetary', extra_data: {} },
  { id: 3, name: 'Validé', data_type: 'boolean', extra_data: {} },
  { id: 4, name: 'Échéance', data_type: 'date', extra_data: {} },
]

function draft(patch = {}) {
  return { ...emptyDraft(), fieldKey: 'custom_field:2', pattern: '(x)', ...patch }
}

describe('extraction form model', () => {
  it('offers only fields an extraction can fill', () => {
    expect(targetKeys(fields)).toEqual(['custom_field:1', 'custom_field:2', 'custom_field:4',
      'core:title', 'core:created', 'core:archive_serial_number'])
  })

  it('derives the conversion from the field and round-trips a saved template', () => {
    const operation = serialize(draft({ currency: 'eur', overwrite: true }), fields)
    expect(operation.pattern.conversion).toEqual(
      { kind: 'monetary', currency: 'EUR', decimal: 'comma', thousands: 'space' })
    expect(serialize(toDraft(operation), fields)).toEqual(operation)
  })

  it('names what is missing', () => {
    expect(() => serialize(draft({ fieldKey: '' }), fields)).toThrow(messages.extraction.chooseField)
    expect(() => serialize(draft({ pattern: '' }), fields)).toThrow(messages.extraction.enterPattern)
    expect(() => serialize(draft({ currency: '€' }), fields)).toThrow(messages.extraction.enterCurrency)
    expect(() => serialize(draft({ thousands: 'comma' }), fields)).toThrow(messages.extraction.sameSeparators)
    expect(() => buildPattern(draft({ label: ' ' }), fields)).toThrow(messages.extraction.enterLabel)
  })

  it('escapes the label it writes into a pattern', () => {
    const pattern = buildPattern(draft({ fieldKey: 'custom_field:1', label: 'Réf. (client)' }), fields)
    expect(pattern).toBe('Réf\\.\\s+\\(client\\)\\s*:?\\s*([A-Za-z0-9][A-Za-z0-9/_-]*)')
  })

  it('starts an example on a field of the right type, or leaves the choice open', () => {
    expect(applyExample('amount', 'Total TTC', emptyDraft(), fields).fieldKey).toBe('custom_field:2')
    const period = applyExample('period', 'Période', emptyDraft(), fields)
    expect([period.fieldKey, period.order, period.monthNames]).toEqual(['custom_field:4', 'my', 'en'])
    expect(applyExample('amount', 'Total', emptyDraft(), fields.slice(0, 1))).toMatchObject({ fieldKey: '', pattern: '' })
  })

  it('credits a template only while the form is identical to it', () => {
    const template: ExtractionTemplate = { id: 9, revision: 3, name: 'Total', description: '',
      updated_at: '2026-12-27T00:00:00Z', operation: serialize(draft(), fields) }
    expect(withOrigin(draft(), fields, template).origin).toEqual({ template_id: 9, revision: 3, name: 'Total' })
    expect(withOrigin(draft({ pattern: '(y)' }), fields, template).origin).toBeUndefined()
    expect(withOrigin(draft(), fields, null).origin).toBeUndefined()
  })
})
