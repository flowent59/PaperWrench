import enAi from './locales/en/ai.json'
import enAssistants from './locales/en/assistants.json'
import enMissing from './locales/en/missing.json'
import enFiling from './locales/en/filing.json'
import enOrganization from './locales/en/organization.json'
import enAutomate from './locales/en/automate.json'
import enChange from './locales/en/change.json'
import enModify from './locales/en/modify.json'
import enPicker from './locales/en/picker.json'
import enScans from './locales/en/scans.json'
import enDuplicates from './locales/en/duplicates.json'
import enExpectations from './locales/en/expectations.json'
import enCorrections from './locales/en/corrections.json'
import enSuggestions from './locales/en/suggestions.json'
import enApp from './locales/en/app.json'
import enAnalytics from './locales/en/analytics.json'
import enWatch from './locales/en/watch.json'
import enStatements from './locales/en/statements.json'
import enAuth from './locales/en/auth.json'
import enCollections from './locales/en/collections.json'
import enDashboard from './locales/en/dashboard.json'
import enDocumentPreview from './locales/en/documentPreview.json'
import enCleanup from './locales/en/cleanup.json'
import enErrors from './locales/en/errors.json'
import enExplorer from './locales/en/explorer.json'
import enExtraction from './locales/en/extraction.json'
import enFilters from './locales/en/filters.json'
import enInspector from './locales/en/inspector.json'
import enJobs from './locales/en/jobs.json'
import enLocale from './locales/en/locale.json'
import enNav from './locales/en/nav.json'
import enPlaceholder from './locales/en/placeholder.json'
import enPreview from './locales/en/preview.json'
import enQuality from './locales/en/quality.json'
import enRollback from './locales/en/rollback.json'
import enSchedules from './locales/en/schedules.json'
import enSchemas from './locales/en/schemas.json'
import enStatus from './locales/en/status.json'
import enNotifications from './locales/en/notifications.json'
import enStorage from './locales/en/storage.json'
import enSystem from './locales/en/system.json'
import enTheme from './locales/en/theme.json'
import enTransformations from './locales/en/transformations.json'
import frAi from './locales/fr/ai.json'
import frAssistants from './locales/fr/assistants.json'
import frMissing from './locales/fr/missing.json'
import frFiling from './locales/fr/filing.json'
import frOrganization from './locales/fr/organization.json'
import frAutomate from './locales/fr/automate.json'
import frChange from './locales/fr/change.json'
import frModify from './locales/fr/modify.json'
import frPicker from './locales/fr/picker.json'
import frScans from './locales/fr/scans.json'
import frDuplicates from './locales/fr/duplicates.json'
import frExpectations from './locales/fr/expectations.json'
import frCorrections from './locales/fr/corrections.json'
import frSuggestions from './locales/fr/suggestions.json'
import frApp from './locales/fr/app.json'
import frAnalytics from './locales/fr/analytics.json'
import frWatch from './locales/fr/watch.json'
import frStatements from './locales/fr/statements.json'
import frAuth from './locales/fr/auth.json'
import frCollections from './locales/fr/collections.json'
import frDashboard from './locales/fr/dashboard.json'
import frDocumentPreview from './locales/fr/documentPreview.json'
import frCleanup from './locales/fr/cleanup.json'
import frErrors from './locales/fr/errors.json'
import frExplorer from './locales/fr/explorer.json'
import frExtraction from './locales/fr/extraction.json'
import frFilters from './locales/fr/filters.json'
import frInspector from './locales/fr/inspector.json'
import frJobs from './locales/fr/jobs.json'
import frLocale from './locales/fr/locale.json'
import frNav from './locales/fr/nav.json'
import frPlaceholder from './locales/fr/placeholder.json'
import frPreview from './locales/fr/preview.json'
import frQuality from './locales/fr/quality.json'
import frRollback from './locales/fr/rollback.json'
import frSchedules from './locales/fr/schedules.json'
import frSchemas from './locales/fr/schemas.json'
import frStatus from './locales/fr/status.json'
import frNotifications from './locales/fr/notifications.json'
import frStorage from './locales/fr/storage.json'
import frSystem from './locales/fr/system.json'
import frTheme from './locales/fr/theme.json'
import frTransformations from './locales/fr/transformations.json'

export const rawCatalogs = {
  en: {
    scans: enScans, duplicates: enDuplicates, expectations: enExpectations,
    ai: enAi, organization: enOrganization, filing: enFiling, missing: enMissing, assistants: enAssistants,
    automate: enAutomate,
  change: enChange, modify: enModify, picker: enPicker, corrections: enCorrections, suggestions: enSuggestions, schedules: enSchedules, extraction: enExtraction,
    auth: enAuth, analytics: enAnalytics, watch: enWatch, statements: enStatements, collections: enCollections, quality: enQuality, schemas: enSchemas,
    transformations: enTransformations, preview: enPreview, rollback: enRollback,    jobs: enJobs, inspector: enInspector, app: enApp, nav: enNav, status: enStatus,
    cleanup: enCleanup, documentPreview: enDocumentPreview,
    notifications: enNotifications, storage: enStorage, system: enSystem, dashboard: enDashboard, placeholder: enPlaceholder, filters: enFilters,
    explorer: enExplorer, locale: enLocale, theme: enTheme, errors: enErrors,
  },
  fr: {
    scans: frScans, duplicates: frDuplicates, expectations: frExpectations,
    ai: frAi, organization: frOrganization, filing: frFiling, missing: frMissing, assistants: frAssistants,
    automate: frAutomate,
  change: frChange, modify: frModify, picker: frPicker, corrections: frCorrections, suggestions: frSuggestions, schedules: frSchedules, extraction: frExtraction,
    auth: frAuth, analytics: frAnalytics, watch: frWatch, statements: frStatements, collections: frCollections, quality: frQuality, schemas: frSchemas,
    transformations: frTransformations, preview: frPreview, rollback: frRollback,    jobs: frJobs, inspector: frInspector, app: frApp, nav: frNav, status: frStatus,
    cleanup: frCleanup, documentPreview: frDocumentPreview,
    notifications: frNotifications, storage: frStorage, system: frSystem, dashboard: frDashboard, placeholder: frPlaceholder, filters: frFilters,
    explorer: frExplorer, locale: frLocale, theme: frTheme, errors: frErrors,
  },
} as const

export type Locale = keyof typeof rawCatalogs
export type RawCatalog = (typeof rawCatalogs)[Locale]
