import { Suspense } from 'react'
import { Outlet, useLocation } from 'react-router'

import { EngineBanner } from './engine-banner'
import { Header } from './header'
import { PageBoundary } from './page-boundary'
import { SectionHeader } from './section-header'
import { Sidebar } from './sidebar'
import { messages } from '@/i18n/messages'

export function AppShell() {
  const { pathname } = useLocation()
  return (
    <div className="flex h-screen overflow-hidden bg-background print:block print:h-auto print:overflow-visible">
      <div className="contents print:hidden"><Sidebar /></div>
      <div className="flex min-w-0 flex-1 flex-col print:block">
        <div className="contents print:hidden"><Header /><EngineBanner /></div>
        <main className="flex-1 overflow-y-auto p-4 sm:p-6 print:overflow-visible print:p-0">
          <div className="contents print:hidden"><SectionHeader /></div>
          <PageBoundary key={pathname.split('/')[1]}>
            <Suspense fallback={<p role="status">{messages.app.loadingPage}</p>}>
              <Outlet />
            </Suspense>
          </PageBoundary>
        </main>
      </div>
    </div>
  )
}
