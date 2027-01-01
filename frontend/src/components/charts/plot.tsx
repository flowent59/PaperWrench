/** Lines or bars, in the page's own colours. Everything drawn here is also in the table below it. */

import * as React from 'react'

import type { ChartSeries, ChartSlot, ChartSource, ChartTarget, ChartUnit } from '@/api/types'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'

import { colour, formatChange, formatTick, formatValue, monthName, seriesLabel, slotLabel } from './values'

const HEIGHT = 260
const TOP = 22
const BOTTOM = 26

/** Round steps around the values: 0, 500, 1 000… */
export function ticks(low: number, high: number, wanted = 4): number[] {
  if (low === high) { high = low === 0 ? 1 : Math.max(0, low); low = Math.min(0, low) }
  const rough = (high - low) / wanted
  const power = 10 ** Math.floor(Math.log10(rough))
  const step = ([1, 2, 2.5, 5, 10].find(item => item * power >= rough) ?? 10) * power
  const first = Math.floor(low / step + 1e-9)
  const last = Math.ceil(high / step - 1e-9)
  return Array.from({ length: last - first + 1 }, (_, index) => Number(((first + index) * step).toPrecision(12)))
}

/** Bars start at zero. A line may not, when its values are far from it. */
export function domain(values: number[], bars: boolean): [number, number] {
  const low = Math.min(...values), high = Math.max(...values)
  if (bars || low <= 0 || low < high * 0.5) return [Math.min(0, low), Math.max(0, high)]
  const margin = (high - low || high * 0.1) * 0.15
  return [Math.max(0, low - margin), high + margin]
}

function useWidth(): [React.RefObject<HTMLDivElement>, number] {
  const ref = React.useRef<HTMLDivElement>(null)
  const [width, setWidth] = React.useState(640)
  React.useLayoutEffect(() => {
    const element = ref.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) setWidth(Math.round(entry.contentRect.width))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  return [ref, width]
}

/** A bar with a rounded end, and a straight foot on the zero line. */
function bar(x: number, width: number, zero: number, y: number): string {
  const size = Math.abs(zero - y)
  const radius = Math.min(4, width / 2, size)
  const towards = y <= zero ? 1 : -1
  return `M${x},${zero}V${y + towards * radius}Q${x},${y} ${x + radius},${y}H${x + width - radius}`
    + `Q${x + width},${y} ${x + width},${y + towards * radius}V${zero}Z`
}

function axisLabel(slot: ChartSlot, years: boolean, first: boolean): string {
  if (/^\d{4}$/u.test(slot.key)) return slot.key
  const year = slot.key.slice(2, 4)
  const quarter = /Q(\d)$/u.exec(slot.key)
  const short = quarter?.[1] ? fillIn(messages.analytics.quarterOnly, { quarter: quarter[1] }) : monthName(slot.start, 'short')
  return years || (!first && slot.start.slice(5, 7) !== '01') ? short : `${short} ${year}`
}

export function targetFits(target: ChartTarget | null, unit: ChartUnit): target is ChartTarget {
  return target !== null && (target.currency ?? null) === (unit.kind === 'money' ? unit.currency : null)
}

export function Plot({ slots, series, sources, unit, lines, years, target, onPick, label }: {
  slots: ChartSlot[]
  series: ChartSeries[]
  sources: ChartSource[]
  unit: ChartUnit
  lines: boolean
  /** One series per year. */
  years: boolean
  target: ChartTarget | null
  onPick: (slot: number) => void
  label: string
}) {
  const m = messages.analytics
  const [box, width] = useWidth()
  const [active, setActive] = React.useState<number | null>(null)
  const goal = targetFits(target, unit) ? Number(target.value) : null
  const numbers = series.map(item => item.points.map(point => point.value === null ? null : Number(point.value)))
  const known = numbers.flat().filter(value => value !== null)
  const precise = series.some(item => sources[item.source]?.divided_by)
  if (known.length === 0) return <p className="text-sm text-muted-foreground">{m.empty}</p>

  const steps = ticks(...domain(goal === null ? known : [...known, goal], !lines))
  const low = steps[0] as number, high = steps[steps.length - 1] as number
  const tickLabels = steps.map(step => formatTick(step, unit))
  const left = Math.min(90, Math.max(...tickLabels.map(text => text.length)) * 6.6 + 10)
  const inner = Math.max(40, width - left - 8)
  const band = inner / slots.length
  const y = (value: number) => TOP + (high - value) / (high - low) * (HEIGHT - TOP - BOTTOM)
  const centre = (index: number) => left + band * (index + 0.5)
  const zero = y(Math.max(low, Math.min(high, 0)))
  const thickness = Math.max(1, Math.min(24, (band * 0.8 - 2 * (series.length - 1)) / series.length))
  const group = thickness * series.length + 2 * (series.length - 1)
  const names = slots.map((slot, index) => axisLabel(slot, years, index === 0))
  const every = Math.max(1, Math.ceil((Math.max(...names.map(text => text.length)) * 6.2 + 8) / band))
  // One number per bar, only when each one fits over its own bar.
  const written = (value: number) => formatValue(value, unit, precise)
  const caps = !lines && series.length === 1 && known.every(value => written(value).length * 6.4 < band)
  const only = series.length === 1 ? numbers[0] : undefined
  const end = lines && only ? only.reduce<number>((last, value, index) => value === null ? last : index, -1) : -1
  const shown = active === null ? undefined : slots[active]

  function at(event: React.PointerEvent | React.MouseEvent): number {
    const frame = event.currentTarget.getBoundingClientRect()
    return Math.max(0, Math.min(slots.length - 1, Math.floor((event.clientX - frame.left - left) / band)))
  }

  return <div ref={box} className="relative w-full min-w-0">
    <svg role="img" aria-label={label} width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`}
      className="block max-w-full cursor-pointer touch-pan-y text-[11px]"
      onPointerMove={event => setActive(at(event))} onPointerLeave={() => setActive(null)}
      onClick={event => onPick(at(event))}>
      {steps.map((step, index) => <g key={step}>
        <line x1={left} x2={width - 8} y1={y(step)} y2={y(step)} stroke="hsl(var(--border))" />
        <text x={left - 8} y={y(step) + 4} textAnchor="end" className="tabular fill-muted-foreground">{tickLabels[index]}</text>
      </g>)}
      {active !== null && <rect x={left + band * active} y={TOP} width={band} height={HEIGHT - TOP - BOTTOM}
        fill="hsl(var(--foreground))" opacity={0.06} />}
      {!lines && series.map((item, place) => numbers[place]?.map((value, index) => value === null || value === 0 ? null
        : <path key={`${item.key}-${index}`} fill={colour(series, place, years)} opacity={slots[index]?.current ? 0.6 : 1}
          d={bar(centre(index) - group / 2 + place * (thickness + 2), thickness, zero, y(value))} />))}
      <line x1={left} x2={width - 8} y1={zero} y2={zero} stroke="hsl(var(--muted-foreground))" opacity={0.6} />
      {lines && series.map((item, place) => {
        const points = numbers[place] ?? []
        const stroke = colour(series, place, years)
        // An empty period breaks the line: nothing is drawn where nothing is known.
        const path = points.map((value, index) => value === null ? '' : `${index > 0 && points[index - 1] !== null
          && points[index - 1] !== undefined ? 'L' : 'M'}${centre(index)},${y(value)}`).join('')
        return <g key={item.key}>
          <path d={path} fill="none" stroke={stroke} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {points.map((value, index) => {
            const alone = (points[index - 1] ?? null) === null && (points[index + 1] ?? null) === null
            return value === null || (!alone && band < 16 && index !== active) ? null
              : <circle key={index} cx={centre(index)} cy={y(value)} r={4} fill={stroke} stroke="hsl(var(--card))" strokeWidth={2} />
          })}
        </g>
      })}
      {goal !== null && <g>
        <line x1={left} x2={width - 8} y1={y(goal)} y2={y(goal)} stroke="hsl(var(--muted-foreground))" strokeWidth={1.5}
          strokeDasharray="6 4" />
        <text x={width - 8} y={y(goal) - 5} textAnchor="end" className="fill-foreground"
          stroke="hsl(var(--card))" strokeWidth={4} style={{ paintOrder: 'stroke' }}>
          {fillIn(m.targetShown, { value: formatValue(goal, unit, precise) })}</text>
      </g>}
      {caps && only?.map((value, index) => value === null ? null
        : <text key={index} x={centre(index)} y={y(value) + (value < 0 ? 14 : -6)} textAnchor="middle"
          className="fill-foreground">{written(value)}</text>)}
      {end >= 0 && <text x={Math.min(centre(end), width - 8 - written(only?.[end] as number).length * 3.2)}
        y={y(only?.[end] as number) - 9} textAnchor="middle" className="fill-foreground">{written(only?.[end] as number)}</text>}
      {names.map((text, index) => index % every === 0 && <text key={index} x={centre(index)} y={HEIGHT - 8}
        textAnchor="middle" className="fill-muted-foreground">{text}</text>)}
    </svg>
    {shown && active !== null && <div className="pointer-events-none absolute top-0 z-10 max-w-[75%] space-y-1 rounded-md border bg-card p-2 text-xs shadow-md"
      style={centre(active) < width / 2 ? { left: centre(active) + band / 2 + 4 } : { right: width - centre(active) + band / 2 + 4 }}>
      <p className="text-muted-foreground">{slotLabel(shown, years)}{shown.current && ` · ${m.underWay}`}</p>
      {series.map((item, place) => {
        const point = item.points[active]
        if (!point || (point.value === null && series.length > 4)) return null
        return <p key={item.key} className="flex items-center gap-2">
          <span aria-hidden="true" className="h-0.5 w-3 shrink-0" style={{ background: colour(series, place, years) }} />
          <strong className="tabular">{point.value === null ? m.noDocument : formatValue(point.value, unit, precise)}</strong>
          {series.length > 1 && <span className="min-w-0 truncate text-muted-foreground">{seriesLabel(item, sources)}</span>}
          {point.change && <span className="text-muted-foreground">{formatChange(point.change, unit, precise)}</span>}
        </p>
      })}
    </div>}
  </div>
}
