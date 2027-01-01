import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { lazy, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router'

import { AppShell } from '@/components/layout/app-shell'
import { AuthGate } from '@/auth'
import { ThemeProvider } from '@/components/theme-provider'
import { reloadOnceOnMissingFile } from '@/lib/reload'
import { DashboardPage } from '@/pages/dashboard'

import './index.css'

// Every other screen is fetched the first time it is opened.
const ExplorerPage = lazy(async () => ({ default: (await import('@/pages/explorer')).ExplorerPage }))
const InspectorPage = lazy(async () => ({ default: (await import('@/pages/inspector')).InspectorPage }))
const JobsPage = lazy(async () => ({ default: (await import('@/pages/jobs')).JobsPage }))
const JobPage = lazy(async () => ({ default: (await import('@/pages/jobs')).JobPage }))
const TransformationsRoute = lazy(async () => ({ default: (await import('@/pages/transformations')).TransformationsRoute }))
const CleanupPage = lazy(async () => ({ default: (await import('@/pages/cleanup')).CleanupPage }))
const RulesPage = lazy(async () => ({ default: (await import('@/pages/rules')).RulesPage }))
const NotFoundPage = lazy(async () => ({ default: (await import('@/pages/not-found')).NotFoundPage }))
const SchemasPage = lazy(async () => ({ default: (await import('@/pages/schemas')).SchemasPage }))
const QualityPageView = lazy(async () => ({ default: (await import('@/pages/quality')).QualityPageView }))
const CollectionsPage = lazy(async () => ({ default: (await import('@/pages/collections')).CollectionsPage }))
const CollectionPage = lazy(async () => ({ default: (await import('@/pages/collections')).CollectionPage }))
const AnalyticsPage = lazy(async () => ({ default: (await import('@/pages/analytics')).AnalyticsPage }))
const ChartPage = lazy(async () => ({ default: (await import('@/pages/analytics/chart-page')).ChartPage }))
const BoardPage = lazy(async () => ({ default: (await import('@/pages/analytics/board-page')).BoardPage }))
const WatchPage = lazy(async () => ({ default: (await import('@/pages/analytics/watch')).WatchPage }))
const StatementsPage = lazy(async () => ({ default: (await import('@/pages/analytics/statements')).StatementsPage }))
const OrganizationPage = lazy(async () => ({ default: (await import('@/pages/organization')).OrganizationPage }))
const FilingPage = lazy(async () => ({ default: (await import('@/pages/filing')).FilingPage }))
const SuggestionsPage = lazy(async () => ({ default: (await import('@/pages/suggestions')).SuggestionsPage }))
const DuplicatesPage = lazy(async () => ({ default: (await import('@/pages/duplicates')).DuplicatesPage }))
const ExpectationsPage = lazy(async () => ({ default: (await import('@/pages/expectations')).ExpectationsPage }))
const ExtractionPage = lazy(async () => ({ default: (await import('@/pages/extraction')).ExtractionPage }))
const ModifyRoute = lazy(async () => ({ default: (await import('@/pages/modify')).ModifyRoute }))
const SettingsPage = lazy(async () => ({ default: (await import('@/pages/settings')).SettingsPage }))

reloadOnceOnMissingFile()

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // A self-hosted backend on the LAN: retrying forever hides real outages.
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
})

const container = document.getElementById('root')
if (!container) {
  throw new Error('Root container #root is missing from index.html')
}

createRoot(container).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <AuthGate>
          <BrowserRouter>
            <Routes>
            <Route element={<AppShell />}>
              <Route index element={<DashboardPage />} />
              <Route path="documents" element={<ExplorerPage />} />
              <Route path="documents/:documentId" element={<InspectorPage />} />
              <Route path="modify" element={<ModifyRoute />} />
              <Route path="transformations" element={<TransformationsRoute />} />
              <Route path="jobs" element={<JobsPage />} />
              <Route path="cleanup" element={<CleanupPage />} />
              <Route path="rules" element={<RulesPage />} />
              {/* Addresses of earlier versions. */}
              <Route path="history" element={<Navigate to="/jobs" replace />} />
              <Route path="schedules" element={<Navigate to="/rules" replace />} />
              <Route path="filters" element={<Navigate to="/collections" replace />} />
              <Route path="jobs/:jobId" element={<JobPage />} />
              <Route path="schemas" element={<SchemasPage />} />
              <Route path="quality" element={<QualityPageView />} />
              <Route path="duplicates" element={<DuplicatesPage />} />
              <Route path="expectations" element={<ExpectationsPage />} />
              <Route path="corrections" element={<Navigate to="/modify" state={{ action: 'sheet' }} replace />} />
              <Route path="organization" element={<OrganizationPage />} />
              <Route path="filing" element={<FilingPage />} />
              <Route path="suggestions" element={<SuggestionsPage />} />
              <Route path="collections" element={<CollectionsPage />} />
              <Route path="collections/:collectionId" element={<CollectionPage />} />
              <Route path="analytics" element={<AnalyticsPage />} />
              <Route path="analytics/charts/new" element={<ChartPage />} />
              <Route path="analytics/charts/:chartId" element={<ChartPage />} />
              <Route path="analytics/boards/:boardId" element={<BoardPage />} />
              <Route path="analytics/watch" element={<WatchPage />} />
              <Route path="analytics/statements" element={<StatementsPage />} />
              <Route path="analytics/statements/:statementId" element={<StatementsPage />} />
              <Route path="extraction" element={<ExtractionPage />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
            </Routes>
          </BrowserRouter>
        </AuthGate>
      </ThemeProvider>
    </QueryClientProvider>
  </StrictMode>,
)
