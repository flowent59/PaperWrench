import {
  ChartLine, FileText, FolderTree, History, Home, PencilLine, Repeat, Settings, ShieldCheck, type LucideIcon,
} from 'lucide-react'

import { messages } from '@/i18n/messages'

export interface Section {
  to: string
  label: string
  icon: LucideIcon
  /** Screens reached from this section, without an entry of their own. */
  inside?: string[]
  /** The questions one section answers, side by side. */
  tabs?: { to: string; label: string }[]
}

/** The whole menu: one entry per thing people come to do. */
export function getSections(): Section[] {
  const m = messages.nav
  return [
    { to: '/', label: m.home, icon: Home },
    { to: '/documents', label: m.documents, icon: FileText },
    { to: '/collections', label: m.collections, icon: FolderTree },
    { to: '/modify', label: m.modify, icon: PencilLine,
      inside: ['/transformations', '/extraction', '/suggestions'] },
    { to: '/quality', label: m.check, icon: ShieldCheck, inside: ['/schemas', '/filing'], tabs: [
      { to: '/quality', label: m.tabs.quality },
      { to: '/duplicates', label: m.tabs.duplicates },
      { to: '/expectations', label: m.tabs.expectations },
      { to: '/cleanup', label: m.tabs.cleanup },
      { to: '/organization', label: m.tabs.organization },
    ] },
    { to: '/analytics', label: m.analytics, icon: ChartLine, tabs: [
      { to: '/analytics', label: m.tabs.charts },
      { to: '/analytics/watch', label: m.tabs.watch },
      { to: '/analytics/statements', label: m.tabs.statements },
    ] },
    { to: '/rules', label: m.automate, icon: Repeat },
    { to: '/jobs', label: m.history, icon: History },
    { to: '/settings', label: m.settings, icon: Settings },
  ]
}

export function isWithin(section: Section, pathname: string): boolean {
  const first = `/${pathname.split('/')[1] ?? ''}`
  return [section.to, ...(section.inside ?? []), ...(section.tabs ?? []).map(tab => tab.to)].includes(first)
}
