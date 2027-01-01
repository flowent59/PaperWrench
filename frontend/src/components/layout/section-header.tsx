import { ArrowLeft } from 'lucide-react'
import { Link, NavLink, useLocation } from 'react-router'

import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { cn } from '@/lib/utils'

import { getSections, isWithin } from './sections'

/** Where this screen belongs: the tabs of its section, or the way back to it. */
export function SectionHeader() {
  const { pathname } = useLocation()
  const section = getSections().find(item => isWithin(item, pathname))
  if (!section) return null
  if (section.tabs?.some(tab => tab.to === pathname)) {
    return <nav aria-label={messages.nav.sectionLabel} className="mx-auto mb-6 flex max-w-6xl flex-wrap gap-2">
      {section.tabs.map(tab => <NavLink key={tab.to} to={tab.to} end className={({ isActive }) =>
        cn('flex min-h-11 items-center rounded-lg border px-4 text-sm focus-ring',
          isActive ? 'border-primary bg-primary/10 font-semibold ring-1 ring-primary' : 'border-input hover:border-primary')}>
        {tab.label}</NavLink>)}
    </nav>
  }
  // A screen opened from a tab goes back to it, the closest one first.
  const opener = section.tabs?.filter(tab => pathname.startsWith(`${tab.to}/`))
    .sort((left, right) => right.to.length - left.to.length)[0]
  if (!opener && !section.inside?.includes(pathname)) return null
  const parent = opener ?? section.tabs?.[0] ?? section
  return <p className="mx-auto mb-4 max-w-6xl"><Link to={parent.to}
    className="inline-flex min-h-9 items-center gap-1.5 text-sm text-primary underline focus-ring">
    <ArrowLeft className="h-4 w-4" aria-hidden="true" />{fillIn(messages.nav.back, { name: parent.label })}</Link></p>
}
