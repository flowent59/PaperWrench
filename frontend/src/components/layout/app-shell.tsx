import { Outlet } from 'react-router'

import { EngineBanner } from './engine-banner'
import { Header } from './header'
import { Sidebar } from './sidebar'

export function AppShell() {
  return (
    <div className="flex h-screen overflow-hidden bg-background">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <Header />
        <EngineBanner />
        <main className="flex-1 overflow-y-auto p-6">
          <Outlet />
        </main>
      </div>
    </div>
  )
}
