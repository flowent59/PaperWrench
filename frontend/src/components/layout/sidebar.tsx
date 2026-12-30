import { Wrench } from 'lucide-react'
import { Link, useLocation } from 'react-router'

import { AppVersion } from '@/components/app-version'
import { messages } from '@/i18n/messages'
import { cn } from '@/lib/utils'

import { getSections, isWithin } from './sections'

export function Navigation({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname } = useLocation()
  return <nav className="min-h-0 flex-1 overflow-y-auto p-3" aria-label={messages.nav.menu}>
    <ul className="space-y-1">
      {getSections().map(section => {
        const active = isWithin(section, pathname)
        return <li key={section.to}>
          <Link to={section.to} onClick={() => onNavigate?.()} aria-current={active ? 'page' : undefined}
            className={cn('focus-ring flex min-h-11 items-center gap-3 rounded-md px-3 text-[15px] transition-colors',
              active ? 'bg-primary/10 font-semibold text-primary'
                : 'text-foreground/80 hover:bg-accent hover:text-accent-foreground')}>
            <section.icon className="h-5 w-5" aria-hidden="true" />
            {section.label}
          </Link>
        </li>
      })}
    </ul>
  </nav>
}

export function Sidebar() {
  return (
    <aside className="hidden w-56 shrink-0 flex-col border-r border-border bg-card md:flex">
      <div className="flex h-14 items-center gap-2 border-b border-border px-4">
        <Wrench className="h-5 w-5 text-primary" aria-hidden="true" />
        <div className="leading-tight">
          <div className="text-sm font-semibold">{messages.app.name}</div>
          <div className="text-[10px] text-muted-foreground">
            {messages.app.tagline}
          </div>
        </div>
      </div>

      <Navigation />

      <div className="space-y-1 border-t border-border p-3 text-[10px] leading-snug text-muted-foreground">
        <AppVersion className="text-xs" />
        <p>{messages.app.disclaimer}</p>
      </div>
    </aside>
  )
}
