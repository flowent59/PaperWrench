import { afterEach, describe, expect, it } from 'vitest'

import type { ChartSeries } from '@/api/types'
import { setLocale } from '@/i18n/messages'

import { fileName, spreadsheet } from './csv'
import { domain, ticks } from './plot'
import { colour, formatChange, panels, previousLabel, rangeLabel } from './values'

afterEach(() => setLocale('en'))

const series = (key: string, currency: string | null): ChartSeries => ({ key, source: 0, label: key, others: false,
  unit: { kind: currency ? 'money' : 'number', currency }, points: [], total: '0', count: 0, share: null, previous: null, change: null })

describe('figures', () => {
  it('draws round steps around every value, negative ones included', () => {
    expect(ticks(0, 950)).toEqual([0, 250, 500, 750, 1000])
    expect(ticks(-120, 300)).toEqual([-200, 0, 200, 400])
    expect(ticks(0, 0)[0]).toBe(0)
  })

  it('starts bars at zero, and a line near its values', () => {
    expect(domain([400, 500], true)).toEqual([0, 500])
    expect(domain([400, 500], false)[0]).toBeGreaterThan(300)
    expect(domain([10, 500], false)[0]).toBe(0)
  })

  it('never puts two currencies on the same axis', () => {
    expect(panels([series('a', 'EUR'), series('b', 'CHF'), series('c', 'EUR'), series('d', null)])
      .map(item => item.series.map(one => one.key))).toEqual([['a', 'c'], ['b'], ['d']])
  })

  it('gives the latest year the first colour', () => {
    const years = [series('2024', null), series('2025', null), series('2026', null)]
    expect(years.map((_, index) => colour(years, index, true))).toEqual(['var(--series-3)', 'var(--series-2)', 'var(--series-1)'])
  })

  it('writes changes and whole years plainly', () => {
    expect(formatChange({ value: '50.00', percent: 4 }, { kind: 'money', currency: 'EUR' })).toBe('+€50.00 (+4%)')
    expect(formatChange({ value: '-5', percent: null }, { kind: 'number', currency: null })).toBe('-5')
    expect(rangeLabel({ start: '2025-01-01', end: '2025-12-31' })).toBe('2025')
    expect(previousLabel({ kind: 'year', year: 2026 }, { previous_start: '2025-01-01', previous_end: '2025-12-31' } as never))
      .toBe('compared with 2025')
  })

  it('writes files a French spreadsheet opens, without running a title', async () => {
    setLocale('fr')
    const bytes = await new Promise<ArrayBuffer>(resolve => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as ArrayBuffer)
      reader.readAsArrayBuffer(spreadsheet([['Été; "1"', 12.5, null], ['=A1', -3, 'b']]))
    })
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(new Uint8Array(bytes))
    expect(text).toBe('\uFEFF"Été; ""1""";12,5;\r\n\'=A1;-3;b\r\n')
    expect(fileName('Salaires : 2026 / été')).toBe('Salaires-2026-été.csv')
  })
})
