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
    <div className="flex h-screen overflow-hidden bg-background">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Header />
        <EngineBanner />
        <main className="flex-1 overflow-y-auto p-4 sm:p-6">
          <SectionHeader />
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
