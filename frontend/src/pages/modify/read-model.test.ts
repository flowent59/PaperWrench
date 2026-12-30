import { afterEach, describe, expect, it } from 'vitest'

import type { CustomFieldDefinition } from '@/api/types'
import { setLocale } from '@/i18n/messages'

import { findCandidates, readOperation } from './read-model'

const fields: CustomFieldDefinition[] = [
  { id: 1, name: 'Reference', data_type: 'string', extra_data: {} },
  { id: 2, name: 'Amount', data_type: 'monetary', extra_data: {} },
  { id: 3, name: 'Date', data_type: 'date', extra_data: {} },
]
const TEXT = `Facture n° FA-2026-0142
Date de facture : 3 mars 2026
Total HT : 1 066,17 €
Total à payer
1 279,40 €`

afterEach(() => setLocale('en'))

describe('pointing at a value instead of writing a pattern', () => {
  it('finds the values of the right kind with the words before them', () => {
    expect(findCandidates(TEXT, 'monetary')).toEqual([
      { label: 'Total HT', value: '1 066,17' }, { label: 'Total à payer', value: '1 279,40' }])
    expect(findCandidates(TEXT, 'date')).toEqual([{ label: 'Date de facture', value: '3 mars 2026' }])
    expect(findCandidates(TEXT, 'text')[0]).toEqual({ label: 'Facture n°', value: 'FA-2026-0142' })
    expect(findCandidates('12 34 56', 'monetary')).toEqual([])
  })

  it('reads the format on the chosen value', () => {
    setLocale('fr')
    const amount = readOperation({ label: 'Total HT', value: '1 066,17' }, 'custom_field:2', fields)
    expect(amount).toMatchObject({ operation: 'extract', field: { field_id: 2 }, overwrite: false,
      pattern: { conversion: { kind: 'monetary', decimal: 'comma', thousands: 'space' } } })
    expect(amount.pattern.pattern).toContain('Total')
    expect(readOperation({ label: 'Total', value: '1,066.17' }, 'custom_field:2', fields).pattern.conversion)
      .toMatchObject({ decimal: 'dot', thousands: 'comma' })
    expect(readOperation({ label: 'Le', value: '3 mars 2026' }, 'custom_field:3', fields).pattern.conversion)
      .toMatchObject({ kind: 'date', order: 'dmy', month_names: 'fr' })
    expect(readOperation({ label: 'On', value: '2026-03-03' }, 'custom_field:3', fields).pattern.conversion)
      .toMatchObject({ order: 'ymd' })
  })
})
