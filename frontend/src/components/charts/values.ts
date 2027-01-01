/** How figures, periods and series are written, on screen and in a spreadsheet. */

import type { ChartRange, ChartResult, ChartSeries, ChartSlot, ChartSource, ChartUnit, Frequency } from '@/api/types'
import { fillIn, formatDateValue, intlLocale } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { periodLabel } from '@/pages/expectations/model'

/** `precise` keeps the small decimals of a division: 0.2043 € per kWh. */
export function formatValue(value: string | number, unit: ChartUnit, precise = false): string {
  const number = Number(value)
  const digits = precise && Math.abs(number) < 10 ? 4 : 2
  if (unit.kind === 'ratio') {
    return new Intl.NumberFormat(intlLocale(), { style: 'percent', maximumFractionDigits: 1 }).format(number)
  }
  if (unit.kind === 'money' && unit.currency) {
    try {
      return new Intl.NumberFormat(intlLocale(), { style: 'currency', currency: unit.currency,
        currencyDisplay: 'narrowSymbol', maximumFractionDigits: digits }).format(number)
    } catch { return `${new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: digits }).format(number)} ${unit.currency}` }
  }
  return new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: unit.kind === 'documents' ? 0 : digits }).format(number)
}

/** Short enough for an axis: 1 200 then 12 k. */
export function formatTick(value: number, unit: ChartUnit): string {
  if (unit.kind === 'ratio') return formatValue(value, unit)
  const large = Math.abs(value) >= 10_000
  const options: Intl.NumberFormatOptions = { notation: large ? 'compact' : 'standard', maximumFractionDigits: large ? 1 : 4,
    minimumFractionDigits: 0 }
  if (unit.kind === 'money' && unit.currency) {
    try {
      return new Intl.NumberFormat(intlLocale(), { ...options, style: 'currency', currency: unit.currency,
        currencyDisplay: 'narrowSymbol' }).format(value)
    } catch { /* not a currency the browser knows */ }
  }
  return new Intl.NumberFormat(intlLocale(), options).format(value)
}

export function formatPercent(percent: number, signed = true): string {
  return new Intl.NumberFormat(intlLocale(), { style: 'percent', maximumFractionDigits: 1,
    signDisplay: signed ? 'exceptZero' : 'auto' }).format(percent / 100)
}

/** "+50 € (+4 %)" */
export function formatChange(change: { value: string; percent: number | null }, unit: ChartUnit, precise = false): string {
  const number = Number(change.value)
  const value = `${number > 0 ? '+' : ''}${formatValue(change.value, unit, precise)}`
  return change.percent === null ? value : fillIn(messages.analytics.changeBoth, { value, percent: formatPercent(change.percent) })
}

export function unitKey(unit: ChartUnit): string { return `${unit.kind}:${unit.currency ?? ''}` }

/** Figures with different units are never on the same axis. */
export function panels(series: ChartSeries[]): { key: string; unit: ChartUnit; series: ChartSeries[] }[] {
  const found = new Map<string, ChartSeries[]>()
  for (const item of series) {
    const key = unitKey(item.unit)
    found.set(key, [...(found.get(key) ?? []), item])
  }
  return [...found].map(([key, items]) => ({ key, unit: (items[0] as ChartSeries).unit, series: items }))
}

export const COLOURS = 8

/** A fixed order of validated colours. The latest year, or the first series, has the first one. */
export function colour(series: ChartSeries[], index: number, years: boolean): string {
  if (series[index]?.others) return 'hsl(var(--muted-foreground))'
  return `var(--series-${(years ? series.length - 1 - index : index) % COLOURS + 1})`
}

export function seriesLabel(item: ChartSeries, sources: ChartSource[]): string {
  const m = messages.analytics
  if (item.others) return m.others
  if (item.label === null) return item.unit.kind === 'documents' && /^\d+:documents:$/u.test(item.key) ? m.documentCount : m.unassigned
  const divisor = sources[item.source]?.divided_by?.display_name
  return divisor ? fillIn(m.dividedLabel, { field: item.label, divisor }) : item.label
}

/** A month of any year when years are side by side. */
export function slotLabel(slot: ChartSlot, years: boolean): string {
  if (!years) return periodLabel(slot.key)
  const quarter = /Q(\d)$/u.exec(slot.key)
  return quarter?.[1] ? fillIn(messages.analytics.quarterOnly, { quarter: quarter[1] }) : monthName(slot.start, 'long')
}

export function monthName(start: string, month: 'long' | 'short'): string {
  return new Intl.DateTimeFormat(intlLocale(), { month, timeZone: 'UTC' }).format(new Date(`${start}T00:00:00Z`))
}

/** A whole year is known by its number. */
function wholeYear(start: string | null, end: string | null): string | null {
  const year = start?.slice(0, 4) ?? null
  return start === `${year}-01-01` && end === `${year}-12-31` ? year : null
}

export function rangeLabel(result: Pick<ChartResult, 'start' | 'end'>): string {
  return wholeYear(result.start, result.end) ?? (result.start && result.end
    ? fillIn(messages.analytics.fromTo, { start: formatDateValue(result.start), end: formatDateValue(result.end) }) : '')
}

export function previousLabel(range: ChartRange, result: ChartResult): string {
  const m = messages.analytics
  if (!result.previous_start || !result.previous_end) return ''
  if (range.kind === 'last_12_months') return m.thanTwelveMonthsBefore
  const year = wholeYear(result.previous_start, result.previous_end)
  if (year) return fillIn(m.than, { change: '', period: year }).trim()
  return fillIn(m.thanRange, { range: rangeLabel({ start: result.previous_start, end: result.previous_end }) })
}

export const FREQUENCIES: Frequency[] = ['monthly', 'quarterly', 'yearly']
