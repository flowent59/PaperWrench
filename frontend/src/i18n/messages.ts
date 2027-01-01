import { rawCatalogs, type Locale, type RawCatalog } from './catalogs'

export type { Locale } from './catalogs'

type Variables = Readonly<Record<string, string | number>>
type PluralMessage = { readonly _type: 'plural'; readonly one: string; readonly other: string }
type LookupMessage = { readonly _type: 'lookup'; readonly values: Readonly<Record<string, string>> }

function interpolate(template: string, variables: Variables): string {
  return template.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (placeholder, name: string) =>
    Object.hasOwn(variables, name) ? String(variables[name]) : placeholder)
}

function plural(message: unknown, count: number, locale: Locale, variables: Variables): string {
  const descriptor = message as PluralMessage
  const form = new Intl.PluralRules(locale).select(count) === 'one' ? descriptor.one : descriptor.other
  return interpolate(form, variables)
}

function lookup(message: unknown, key: string, fallback: string): string {
  const descriptor = message as LookupMessage
  return descriptor.values[key] ?? fallback
}

/** French keeps its punctuation on the line of the word it follows. */
function withFrenchSpaces<T>(value: T): T {
  if (typeof value === 'string') return value.replace(/« /g, '«\u00a0').replace(/ (?=[»:;?!%])/g, '\u00a0') as T
  if (typeof value !== 'object' || value === null) return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withFrenchSpaces(item)])) as T
}

function materialize(catalog: RawCatalog, locale: Locale) {
  return {
    ...catalog,
    ai: {
      ...catalog.ai,
      found: (count: number, shown: string) => plural(catalog.ai.found, count, locale, { shown }),
    },
    missing: {
      ...catalog.missing,
      seen: (count: number, shown: string) => plural(catalog.missing.seen, count, locale, { shown }),
      ask: (count: number, shown: string) => plural(catalog.missing.ask, count, locale, { shown }),
    },
    filing: {
      ...catalog.filing,
      waiting: (count: number, shown: string) => plural(catalog.filing.waiting, count, locale, { shown }),
      remaining: (count: number, shown: string) => plural(catalog.filing.remaining, count, locale, { shown }),
      preview: (count: number, shown: string) => plural(catalog.filing.preview, count, locale, { shown }),
    },
    organization: {
      ...catalog.organization,
      skipped: (count: number, shown: string) => plural(catalog.organization.skipped, count, locale, { shown }),
      send: (count: number, shown: string) => plural(catalog.organization.send, count, locale, { shown }),
      useRead: (count: number, shown: string) => plural(catalog.organization.useRead, count, locale, { shown }),
      seen: (count: number, shown: string) => plural(catalog.organization.seen, count, locale, { shown }),
      create: (count: number, shown: string) => plural(catalog.organization.create, count, locale, { shown }),
      createAsk: (count: number, shown: string) => plural(catalog.organization.createAsk, count, locale, { shown }),
      created: (count: number, shown: string) => plural(catalog.organization.created, count, locale, { shown }),
      existed: (count: number, shown: string) => plural(catalog.organization.existed, count, locale, { shown }),
      picked: (count: number, shown: string, total: string) => plural(catalog.organization.picked, count, locale, { shown, total }),
      basis: (count: number, shown: string, total: string) => plural(catalog.organization.basis, count, locale, { shown, total }),
    },
    analytics: {
      ...catalog.analytics,
      chartCount: (count: number, shown: string) => plural(catalog.analytics.chartCount, count, locale, { shown }),
      documents: (count: number, shown: string) => plural(catalog.analytics.documents, count, locale, { shown }),
      showMore: (count: number, shown: string) => plural(catalog.analytics.showMore, count, locale, { shown }),
      nothingWritten: (count: number, shown: string) => plural(catalog.analytics.nothingWritten, count, locale, { shown }),
    },
    watch: {
      ...catalog.watch,
      showDismissed: (count: number, shown: string) => plural(catalog.watch.showDismissed, count, locale, { shown }),
    },
    collections: {
      ...catalog.collections,
      count: (count: number, shown: string) => plural(catalog.collections.count, count, locale, { shown }),
      page: (page: number, total: number) => interpolate(catalog.collections.page, {
        page, total: Math.max(1, total),
      }),
    },
    explorer: {
      ...catalog.explorer,
      selectedCount: (count: number) => plural(catalog.explorer.selectedCount, count, locale, { count }),
      modifySelection: (count: number) => plural(catalog.explorer.modifySelection, count, locale, { count }),
    },
    change: {
      ...catalog.change,
      done: (count: number, shown: string) => plural(catalog.change.done, count, locale, { shown }),
      restored: (count: number, shown: string) => plural(catalog.change.restored, count, locale, { shown }),
      trashed: (count: number, shown: string) => plural(catalog.change.trashed, count, locale, { shown }),
      putBack: (count: number, shown: string) => plural(catalog.change.putBack, count, locale, { shown }),
      refused: (count: number, shown: string) => plural(catalog.change.refused, count, locale, { shown }),
      undoAsk: (count: number, shown: string) => plural(catalog.change.undoAsk, count, locale, { shown }),
      undoLeft: (count: number, shown: string) => plural(catalog.change.undoLeft, count, locale, { shown }),
      retryAsk: (count: number, shown: string) => plural(catalog.change.retryAsk, count, locale, { shown }),
      retryLeft: (count: number, shown: string) => plural(catalog.change.retryLeft, count, locale, { shown }),
    },
    dashboard: {
      ...catalog.dashboard,
      toComplete: (count: number, shown: string, name: string) => plural(catalog.dashboard.toComplete, count, locale, { shown, name }),
      alike: (count: number, shown: string) => plural(catalog.dashboard.alike, count, locale, { shown }),
      notArrived: (count: number, shown: string, name: string) => plural(catalog.dashboard.notArrived, count, locale, { shown, name }),
      unfiled: (count: number, shown: string) => plural(catalog.dashboard.unfiled, count, locale, { shown }),
    },
    automate: {
      ...catalog.automate,
      trial: (count: number, shown: string) => plural(catalog.automate.trial, count, locale, { shown }),
      blocked: (count: number, shown: string) => plural(catalog.automate.blocked, count, locale, { shown }),
    },
    modify: {
      ...catalog.modify,
      others: (count: number, shown: string) => plural(catalog.modify.others, count, locale, { shown }),
      left: (count: number, shown: string) => plural(catalog.modify.left, count, locale, { shown }),
      ask: (count: number, shown: string) => plural(catalog.modify.ask, count, locale, { shown }),
      tickedDocuments: (count: number, shown: string) => plural(catalog.modify.tickedDocuments, count, locale, { shown }),
      dateBlock: (key: string, fallback: string) => lookup(catalog.modify.dateBlock, key, fallback),
    },
    picker: {
      ...catalog.picker,
      count: (count: number, shown: string) => plural(catalog.picker.count, count, locale, { shown }),
      more: (count: number, shown: string) => plural(catalog.picker.more, count, locale, { shown }),
      period: (key: string, fallback: string) => lookup(catalog.picker.period, key, fallback),
      tagMode: (key: string, fallback: string) => lookup(catalog.picker.tagMode, key, fallback),
      withoutValue: (key: string, fallback: string) => lookup(catalog.picker.withoutValue, key, fallback),
    },
    cleanup: {
      ...catalog.cleanup,
      documents: (count: number) => plural(catalog.cleanup.documents, count, locale, { count }),
    },
    scans: {
      ...catalog.scans,
      complete: (count: number, shown: string, date: string) =>
        plural(catalog.scans.complete, count, locale, { count: shown, date }),
    },
    corrections: {
      ...catalog.corrections,
      issueCount: (count: number) =>
        plural(catalog.corrections.issueCount, count, locale, { count }),
    },
    duplicates: {
      ...catalog.duplicates,
      groupSize: (count: number) => plural(catalog.duplicates.groupSize, count, locale, { count }),
      otherFile: (count: number, numbers: string) => plural(catalog.duplicates.otherFile, count, locale, { numbers }),
      information: (count: number, shown: string) => plural(catalog.duplicates.information, count, locale, { shown }),
      trash: (count: number, shown: string) => plural(catalog.duplicates.trash, count, locale, { shown }),
      trashTitle: (count: number, shown: string) => plural(catalog.duplicates.trashTitle, count, locale, { shown }),
    },
    expectations: {
      ...catalog.expectations,
      count: (count: number) => plural(catalog.expectations.count, count, locale, { count }),
      verdict: (count: number, shown: string) => plural(catalog.expectations.verdict, count, locale, { shown }),
      verdictToCheck: (count: number, shown: string) => plural(catalog.expectations.verdictToCheck, count, locale, { shown }),
      nothingWritten: (count: number, shown: string) => plural(catalog.expectations.nothingWritten, count, locale, { shown }),
    },
    quality: {
      ...catalog.quality,
      withViolations: (count: number, shown: string) =>
        plural(catalog.quality.withViolations, count, locale, { shown }),
      found: (count: number, shown: string) => plural(catalog.quality.found, count, locale, { shown }),
      showAll: (count: number, shown: string) => plural(catalog.quality.showAll, count, locale, { shown }),
      sameValues: (count: number) => plural(catalog.quality.sameValues, count, locale, { count }),
      correctionCount: (count: number) =>
        plural(catalog.quality.correctionCount, count, locale, { count }),
      customField: (id: number) => interpolate(catalog.quality.customField, { id }),
      exactIdsSelection: (count: number) =>
        plural(catalog.quality.exactIdsSelection, count, locale, { count }),
      unavailable: (count: number) => plural(catalog.quality.unavailable, count, locale, { count }),
    },
    schemas: {
      ...catalog.schemas,
      verdict: (count: number, shown: string) => plural(catalog.schemas.verdict, count, locale, { shown }),
      complete: (count: number, shown: string, total: string) =>
        plural(catalog.schemas.complete, count, locale, { shown, total }),
      digitsRun: (count: number, shown: string) => plural(catalog.schemas.digitsRun, count, locale, { shown }),
      lettersRun: (count: number, shown: string) => plural(catalog.schemas.lettersRun, count, locale, { shown }),
      ruleField: (index: number) => interpolate(catalog.schemas.ruleField, { index }),
      ruleKind: (index: number) => interpolate(catalog.schemas.ruleKind, { index }),
    },
    transformations: {
      ...catalog.transformations,
    },
    filters: {
      ...catalog.filters,
      coreField: (key: string, fallback: string) => lookup(catalog.filters.coreField, key, fallback),
      operatorLabel: (operator: string, fallback: string) =>
        locale === 'en' ? fallback : lookup(catalog.filters.operatorLabel, operator, fallback),
      operatorNote: (fieldType: string, operator: string, fallback: string) =>
        locale === 'en' ? fallback : lookup(catalog.filters.operatorNote, `${fieldType}:${operator}`, fallback),
      searchModeLabel: (mode: string, fallback: string) =>
        locale === 'en' ? fallback : lookup(catalog.filters.searchModeLabel, mode, fallback),
      searchModeDescription: (mode: string, fallback: string) =>
        locale === 'en' ? fallback : lookup(catalog.filters.searchModeDescription, mode, fallback),
    },
    errors: {
      ...catalog.errors,
      unknownCode: (code: string) => interpolate(catalog.errors.unknownCode, { code }),
      withHttpStatus: (message: string, status: number) =>
        interpolate(catalog.errors.withHttpStatus, { message, status }),
    },
  }
}

export const englishMessages = materialize(rawCatalogs.en, 'en')
export const frenchMessages = materialize(withFrenchSpaces(rawCatalogs.fr), 'fr')

type Widen<T> = T extends (...args: infer Args) => string
  ? (...args: Args) => string
  : T extends string
    ? string
    : T extends object
      ? { readonly [Key in keyof T]: Widen<T[Key]> }
      : T

export type Messages = Widen<typeof englishMessages>

const catalogs: Record<Locale, Messages> = {
  en: englishMessages,
  fr: frenchMessages,
}

export function normalizeLocale(value: string | null | undefined): Locale {
  return value?.trim().toLowerCase().split(/[-_]/, 1)[0] === 'fr' ? 'fr' : 'en'
}

let activeLocale: Locale = normalizeLocale(
  typeof navigator === 'undefined' ? undefined : navigator.language,
)

export function getLocale(): Locale {
  return activeLocale
}

export function setLocale(locale: Locale): void {
  activeLocale = locale
  if (typeof document !== 'undefined') document.documentElement.lang = locale
}

setLocale(activeLocale)

const domains = new Map<PropertyKey, object>()

/**
 * Stable proxy used by existing components. Domain proxies resolve every key
 * against the active catalogue, so a locale change plus the keyed app remount
 * updates module-level aliases such as `const m = messages.jobs` safely.
 */
export const messages = new Proxy({} as Messages, {
  get(_target, domain: keyof Messages) {
    if (!domains.has(domain)) {
      domains.set(domain, new Proxy({}, {
        get(_domainTarget, key: PropertyKey) {
          return Reflect.get(catalogs[activeLocale][domain], key)
        },
      }))
    }
    return domains.get(domain)
  },
})

/** The single accessor components are allowed to use. */
export function t(): Messages {
  return messages
}
