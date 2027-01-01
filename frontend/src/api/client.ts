/**
 * Typed API client.
 *
 * Single-origin by design (ADR-0001): all requests are relative, so no base
 * URL or CORS. Tokens/passwords are sent only during authentication or explicit
 * credential replacement. They are never persisted in browser storage.
 *
 * Every backend error uses the same envelope, so parsing happens in exactly
 * one place.
 */

import type {
  BackupFile,
  NotificationChoices,
  NotificationState,
  StorageView,
  CorrespondentDefinition,
  CustomFieldDefinition,
  DatasetPageRequest,
  DocumentPage,
  DocumentDetail,
  EditRequest,
  EditResponse,
  DocumentTypeDefinition,
  FilterCapabilities,
  FilterCountResponse,
  FilterSet,
  FilterValidationResponse,
  HealthResponse,
  InfoResponse,
  PaperlessStatusResponse,
  SearchSpec,
  StoragePathDefinition,
  TagDefinition,
  Transformation,
  EvaluationResult,
  TransformationValidationResult,
  CreatedPreview,
  PreviewSummary,
  PreviewPage,
  DocumentSchema,
  SchemaDefinition,
  ExplicitIdsPage,
  CollectionDefinition,
  CollectionView,
  CollectionMemberPage,
  AuthOptions,
  AuthSession,
  SavedExplorerView,
  SavedExplorerViewDefinition,
  SavedRule,
  SavedRuleDefinition,
  SavedRuleRevision,
  RuleCreatedPreview,
  DashboardRange,
  DashboardSnapshot,
  DatasetQuery,
  SourceFields,
  ChartDefinition,
  ChartResult,
  ChartSelection,
  CountedDocument,
  SavedAnalysis,
  SavedAnalysisInput,
  StatementDefinition,
  StatementResult,
  WatchResult,
  WatchSettings,
  CorrectionPlan,
  CsvDateFormat,
  CsvExportRequest,
  CsvExportView,
  CsvImportReport,
  CoverageDocuments,
  CoveragePage,
  DuplicateDecision,
  DuplicateGroupDetail,
  DuplicateGroupPage,
  DuplicatePlan,
  DuplicateReview,
  DuplicateSearch,
  Expectation,
  PeriodFields,
  ExpectationInput,
  GroupValue,
  Scan,
  ScanFindingPage,
  ScanKind,
} from './types'

export const API_PREFIX = '/api/v1'
let csrfToken: string | null = null

function rememberSession(session: AuthSession): AuthSession {
  csrfToken = session.csrf_token
  return session
}

export function clearBrowserSession(): void {
  csrfToken = null
}

export interface ApiErrorDetail {
  code: string
  /** Diagnostic server text. UI code must translate `code` instead. */
  message?: string
  params?: Record<string, unknown> | null
  details?: Record<string, unknown> | null
}

export class ApiError extends Error {
  readonly code: string
  readonly status: number
  readonly params: Record<string, unknown> | null
  readonly details: Record<string, unknown> | null
  readonly diagnosticMessage: string | null

  constructor(status: number, detail: ApiErrorDetail) {
    // Keep Error.message machine-readable so accidentally rendering it can
    // never reintroduce a dependency on backend English.
    super(detail.code)
    this.name = 'ApiError'
    this.status = status
    this.code = detail.code
    this.params = detail.params ?? detail.details ?? null
    this.details = detail.details ?? null
    this.diagnosticMessage = detail.message ?? null
  }
}

/** Thrown when the backend cannot be reached at all (server down, DNS, offline). */
export class NetworkError extends Error {
  constructor(cause: unknown) {
    super('Could not reach the PaperWrench backend.')
    this.name = 'NetworkError'
    this.cause = cause
  }
}

async function parseError(response: Response): Promise<ApiError> {
  let detail: ApiErrorDetail = {
    code: 'INTERNAL_ERROR',
    message: `${response.status} ${response.statusText}`,
  }
  try {
    const body: unknown = await response.json()
    if (
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      typeof (body as { error: unknown }).error === 'object' &&
      typeof (body as { error: { code?: unknown } }).error?.code === 'string'
    ) {
      detail = (body as { error: ApiErrorDetail }).error
    }
  } catch {
    // Non-JSON error body (proxy, gateway): keep the status-based fallback.
  }
  return new ApiError(response.status, detail)
}

async function apiRequest(path: string, init?: RequestInit): Promise<Response> {
  let response: Response
  try {
    response = await fetch(`${API_PREFIX}${path}`, {
      ...init,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(csrfToken && init?.method && !['GET', 'HEAD', 'OPTIONS'].includes(init.method)
          ? { 'X-CSRF-Token': csrfToken }
          : {}),
        ...init?.headers,
      },
    })
  } catch (cause) {
    throw new NetworkError(cause)
  }

  if (!response.ok) {
    if (response.status === 401 && !['/auth/login', '/auth/register'].includes(path)) {
      clearBrowserSession()
      window.dispatchEvent(new Event('paperwrench:unauthorized'))
    }
    throw await parseError(response)
  }
  return response
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await apiRequest(path, init)
  if (response.status === 204) {
    return undefined as T
  }
  return (await response.json()) as T
}

async function apiDownload(path: string, init: RequestInit): Promise<Blob> {
  let response: Response
  try {
    response = await fetch(`${API_PREFIX}${path}`, {
      ...init,
      credentials: 'include',
      headers: {
        Accept: 'text/csv',
        'Content-Type': 'application/json',
        ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
        ...init.headers,
      },
    })
  } catch (cause) {
    throw new NetworkError(cause)
  }
  if (!response.ok) throw await parseError(response)
  return response.blob()
}

export const authApi = {
  options: () => apiFetch<AuthOptions>('/auth/options'),
  me: async () => rememberSession(await apiFetch<AuthSession>('/auth/me')),
  register: async (token: string, password: string, locale: 'en' | 'fr') => rememberSession(await apiFetch<AuthSession>('/auth/register', {
    method: 'POST', body: JSON.stringify({ token, password, locale }),
  })),
  login: async (username: string, password: string) => rememberSession(await apiFetch<AuthSession>('/auth/login', {
    method: 'POST', body: JSON.stringify({ username, password }),
  })),
  replaceCredentials: async (token: string, password: string) => rememberSession(await apiFetch<AuthSession>('/auth/credentials', {
    method: 'PUT', body: JSON.stringify({ token, password }),
  })),
  deleteCredentials: async () => {
    await apiFetch<void>('/auth/credentials', { method: 'DELETE' })
    clearBrowserSession()
    window.dispatchEvent(new Event('paperwrench:unauthorized'))
  },
  updateLocale: (locale: 'en' | 'fr') => apiFetch<{ locale: 'en' | 'fr' }>('/auth/preferences', {
    method: 'PATCH', body: JSON.stringify({ locale }),
  }),
  logout: async () => {
    await apiFetch<void>('/auth/logout', { method: 'POST' })
    clearBrowserSession()
  },
}

export const systemApi = {
  health: () => apiFetch<HealthResponse>('/system/health'),
  info: () => apiFetch<InfoResponse>('/system/info'),
  // Always answers 200, even when Paperless is down or unconfigured: the
  // failure is described in the payload rather than thrown, so the UI can
  // render *why* it is not connected instead of a bare network error.
  paperless: () => apiFetch<PaperlessStatusResponse>('/system/paperless'),
}

export const maintenanceApi = {
  storage: () => apiFetch<StorageView>('/maintenance'),
  backup: () => apiFetch<BackupFile>('/maintenance/backups', { method: 'POST' }),
  previewRetention: (days: number) =>
    apiFetch<{ days: number; jobs: number }>(`/maintenance/retention/preview?days=${days}`),
  setRetention: (days: number | null, expectedJobs: number) =>
    apiFetch<unknown>('/maintenance/retention', {
      method: 'PUT', body: JSON.stringify({ days, expected_jobs: expectedJobs }),
    }),
}

export const notificationsApi = {
  read: () => apiFetch<NotificationState>('/notifications'),
  /** Without an address, the one already saved is kept. */
  save: (choices: NotificationChoices, url: string | null) => apiFetch<NotificationState>('/notifications', {
    method: 'PUT', body: JSON.stringify({ ...choices, url }),
  }),
  remove: () => apiFetch<unknown>('/notifications', { method: 'DELETE' }),
  test: () => apiFetch<{ error_code: string | null }>('/notifications/test', { method: 'POST' }),
}

export const analyticsApi = {
  dashboard: (range: DashboardRange) =>
    apiFetch<DashboardSnapshot>(`/analytics/dashboard?range=${range}`),
  fields: (applies_when: DatasetQuery) => apiFetch<SourceFields>('/analytics/fields', {
    method: 'POST', body: JSON.stringify({ applies_when }),
  }),
  /** `fresh` reads the documents again instead of using those of the last minute. */
  compute: (definition: ChartDefinition, fresh = false) =>
    apiFetch<ChartResult>(`/analytics/charts/compute${fresh ? '?fresh=true' : ''}`, {
      method: 'POST', body: JSON.stringify(definition),
    }),
  documents: (definition: ChartDefinition, selection: ChartSelection) =>
    apiFetch<CountedDocument[]>('/analytics/charts/documents', {
      method: 'POST', body: JSON.stringify({ definition, ...selection }),
    }),
  saved: () => apiFetch<SavedAnalysis[]>('/analytics/saved'),
  create: <T extends SavedAnalysisInput>(data: T) =>
    apiFetch<T & { id: number }>('/analytics/saved', { method: 'POST', body: JSON.stringify(data) }),
  update: <T extends SavedAnalysisInput>(id: number, data: T) =>
    apiFetch<T & { id: number }>(`/analytics/saved/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  remove: (id: number) => apiFetch<void>(`/analytics/saved/${id}`, { method: 'DELETE' }),
  statement: (definition: StatementDefinition, year: number, fresh = false) =>
    apiFetch<StatementResult>(`/analytics/statements/compute${fresh ? '?fresh=true' : ''}`, {
      method: 'POST', body: JSON.stringify({ definition, year }),
    }),
  watch: (fresh = false) => apiFetch<WatchResult>(`/analytics/watch${fresh ? '?fresh=true' : ''}`),
  watchSettings: (settings: WatchSettings) => apiFetch<void>('/analytics/watch/settings', {
    method: 'PUT', body: JSON.stringify(settings),
  }),
  dismiss: (id: string, dismissed: boolean) => apiFetch<void>(`/analytics/watch/dismissed/${id}`, {
    method: dismissed ? 'PUT' : 'DELETE',
  }),
}

export const documentsApi = {
  byIds: (documentIds: number[]) => apiFetch<ExplicitIdsPage>('/documents/by-ids', {
    method: 'POST', body: JSON.stringify({ document_ids: documentIds }),
  }),
  detail: (id: number) => apiFetch<DocumentDetail>(`/documents/${id}`),
  text: (id: number) => apiFetch<{ document_id: number; title: string; text: string }>(`/documents/${id}/text`),
  fileUrl: (id: number, kind: 'thumb' | 'preview') => `${API_PREFIX}/documents/${id}/${kind}`,
  file: async (id: number, signal: AbortSignal) =>
    (await apiRequest(`/documents/${id}/preview`, { signal, headers: { Accept: '*/*' } })).blob(),
  edit: (id: number, request: EditRequest) =>
    apiFetch<EditResponse>(`/documents/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(request),
    }),
  history: (id: number, page: number) =>
    apiFetch<import('./types').HistoryPage<import('./types').DocumentHistoryEntry>>(
      `/documents/${id}/history?page=${page}&page_size=25`),
  // Server-side pagination only - this is the one and only list entry point the
  // Explorer uses to fetch documents. There is deliberately no "fetch all
  // pages" helper here: loading the whole library into the browser is
  // exactly what M3 exists to avoid, and M4 kept that guarantee while
  // replacing the ad-hoc filter parameters with a real FilterSet.
  //
  // A POST for a read is deliberate: the filter tree is a nested structure,
  // and encoding it into a query string would make it neither readable nor
  // reliably round-trippable. It writes nothing.
  query: (request: DatasetPageRequest, signal?: AbortSignal) =>
    apiFetch<DocumentPage>('/documents/query', {
      method: 'POST', signal: signal ?? null,
      body: JSON.stringify(request),
    }),
}

export const qualityApi = {
  startScan: (schemaId: number) =>
    apiFetch<Scan>(`/quality/schemas/${schemaId}/scans`, { method: 'POST' }),
  findings: (scanId: string, ruleIndex: number, page: number) => apiFetch<ScanFindingPage>(
    `/quality/scans/${scanId}/findings?rule_index=${ruleIndex}&page=${page}`),
  corrections: (scanId: string, ruleIndex: number) => apiFetch<CorrectionPlan>(
    `/quality/scans/${scanId}/corrections?rule_index=${ruleIndex}`),
}

export const scansApi = {
  latest: (kind: ScanKind, targetId: number) =>
    apiFetch<Scan | null>(`/scans/latest?kind=${kind}&target_id=${targetId}`),
  /** Reads a few seconds of pages, then returns the progress. */
  advance: (id: string) => apiFetch<Scan>(`/scans/${id}/advance`, { method: 'POST' }),
}

export const duplicatesApi = {
  start: (search: DuplicateSearch) => apiFetch<Scan>('/duplicates/scans', {
    method: 'POST', body: JSON.stringify(search),
  }),
  search: (scanId: string) => apiFetch<DuplicateSearch>(`/duplicates/scans/${scanId}/search`),
  groups: (scanId: string, state: string, page: number) =>
    apiFetch<DuplicateGroupPage>(`/duplicates/scans/${scanId}/groups?state=${state}&page=${page}`),
  group: (scanId: string, key: string) =>
    apiFetch<DuplicateGroupDetail>(`/duplicates/scans/${scanId}/groups/${key}`),
  review: (scanId: string, key: string, decision: DuplicateDecision, reference: number | null) =>
    apiFetch<DuplicateReview>(`/duplicates/scans/${scanId}/groups/${key}/review`, {
      method: 'PUT', body: JSON.stringify({ decision, reference_document_id: reference }),
    }),
  plan: (scanId: string, key: string, keep: number | null) =>
    apiFetch<DuplicatePlan>(`/duplicates/scans/${scanId}/groups/${key}/trash${keep === null ? '' : `?keep=${keep}`}`),
  trash: (scanId: string, key: string, request: import('./types').DuplicateTrashRequest) =>
    apiFetch<import('./types').JobView>(`/duplicates/scans/${scanId}/groups/${key}/trash`, {
      method: 'POST', body: JSON.stringify(request),
    }),
  reopen: (scanId: string, key: string) =>
    apiFetch<void>(`/duplicates/scans/${scanId}/groups/${key}/review`, { method: 'DELETE' }),
}

export const expectationsApi = {
  list: () => apiFetch<Expectation[]>('/expectations'),
  create: (data: ExpectationInput) => apiFetch<Expectation>('/expectations', {
    method: 'POST', body: JSON.stringify(data),
  }),
  update: (id: number, data: ExpectationInput) => apiFetch<Expectation>(`/expectations/${id}`, {
    method: 'PUT', body: JSON.stringify(data),
  }),
  remove: (id: number) => apiFetch<void>(`/expectations/${id}`, { method: 'DELETE' }),
  periodFields: (data: Pick<ExpectationInput['definition'], 'applies_when' | 'frequency' | 'day_first'>) =>
    apiFetch<PeriodFields>('/expectations/period-fields', { method: 'POST', body: JSON.stringify(data) }),
  startScan: (id: number) => apiFetch<Scan>(`/expectations/${id}/scans`, { method: 'POST' }),
  coverage: (id: number, page: number) =>
    apiFetch<CoveragePage>(`/expectations/${id}/coverage?page=${page}`),
  documents: (id: number, group: number | null, period: string) => apiFetch<CoverageDocuments>(
    `/expectations/${id}/documents?period=${encodeURIComponent(period)}${group === null ? '' : `&group=${group}`}`),
  excuse: (id: number, group: GroupValue | null, period: string, reason: string) =>
    apiFetch<void>(`/expectations/${id}/exceptions`, {
      method: 'PUT', body: JSON.stringify({ group, period, reason }),
    }),
  cancelExcuse: (id: number, group: GroupValue | null, period: string) =>
    apiFetch<void>(`/expectations/${id}/exceptions/cancel`, {
      method: 'POST', body: JSON.stringify({ group, period }),
    }),
}

/**
 * The Filter Engine.
 *
 * `capabilities` is what keeps the Filter Builder honest: the operator lists
 * and grouping rules it renders come from the backend compiler's own tables,
 * so the UI cannot offer a filter that will be refused.
 *
 * `validate` reports rather than throws - it is called while the user is
 * still typing, and both of its verdicts are useful. `count` throws, because
 * a count is used to decide something and a misleading number is worse than
 * an error.
 */
export const filtersApi = {
  capabilities: () => apiFetch<FilterCapabilities>('/filters/capabilities'),
  validate: (filters: FilterSet, signal?: AbortSignal) =>
    apiFetch<FilterValidationResponse>('/filters/validate', {
      method: 'POST', signal: signal ?? null,
      body: JSON.stringify({ filters }),
    }),
  groupOptions: (filters: FilterSet, signal: AbortSignal) =>
    apiFetch<Record<'and' | 'or', FilterValidationResponse>>('/filters/group-options', {
      method: 'POST', signal, body: JSON.stringify({ filters }),
    }),
  count: (filters: FilterSet, search: SearchSpec | null, signal?: AbortSignal) =>
    apiFetch<FilterCountResponse>('/filters/count', {
      method: 'POST', signal: signal ?? null,
      body: JSON.stringify({ filters, search }),
    }),
}

export const collectionsApi = {
  list: () => apiFetch<CollectionView[]>('/collections'),
  create: (data: import('./types').StaticCollectionCreate | import('./types').FilteredCollectionCreate) =>
    apiFetch<CollectionView>('/collections', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: number, data: CollectionDefinition & { filters?: FilterSet }) =>
    apiFetch<CollectionView>(`/collections/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  preview: (filters: FilterSet, page = 1) =>
    apiFetch<CollectionMemberPage>('/collections/preview', {
      method: 'POST', body: JSON.stringify({ filters, page, page_size: 25 }),
    }),
  remove: (id: number) => apiFetch<void>(`/collections/${id}`, { method: 'DELETE' }),
  members: (id: number, page: number, pageSize = 25) =>
    apiFetch<CollectionMemberPage>(`/collections/${id}/documents?page=${page}&page_size=${pageSize}`),
  add: (id: number, document_ids: number[]) =>
    apiFetch<CollectionView>(`/collections/${id}/documents`, {
      method: 'POST', body: JSON.stringify({ document_ids }),
    }),
  removeMembers: (id: number, document_ids: number[]) =>
    apiFetch<CollectionView>(`/collections/${id}/documents`, {
      method: 'DELETE', body: JSON.stringify({ document_ids }),
    }),
}

export const savedViewsApi = {
  list: () => apiFetch<SavedExplorerView[]>('/views'),
  create: (data: { name: string; definition: SavedExplorerViewDefinition; is_default?: boolean }) =>
    apiFetch<SavedExplorerView>('/views', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: number, data: { name: string; definition: SavedExplorerViewDefinition; is_default?: boolean }) =>
    apiFetch<SavedExplorerView>(`/views/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  remove: (id: number) => apiFetch<void>(`/views/${id}`, { method: 'DELETE' }),
}

export const schemasApi = {
  list: () => apiFetch<DocumentSchema[]>('/schemas'),
  create: (schema: SchemaDefinition) => apiFetch<DocumentSchema>('/schemas', {
    method: 'POST', body: JSON.stringify(schema),
  }),
  update: (id: number, schema: SchemaDefinition) => apiFetch<DocumentSchema>(`/schemas/${id}`, {
    method: 'PUT', body: JSON.stringify(schema),
  }),
  remove: (id: number) => apiFetch<void>(`/schemas/${id}`, { method: 'DELETE' }),
}

// Reference metadata (tags/correspondents/document types/custom field
// definitions) is small, changes rarely and is only used to build the
// Explorer's column definitions and filter dropdowns - never a document
// list itself, so no pagination parameters here.
export const cleanupApi = {
  view: (kind: import('./types').CleanupKind) => apiFetch<import('./types').CleanupView>(`/cleanup/${kind}`),
  remove: (kind: import('./types').CleanupKind, id: number, name: string) =>
    apiFetch<void>(`/cleanup/${kind}/${id}/delete`, { method: 'POST', body: JSON.stringify({ name }) }),
}

export const metadataApi = {
  tags: () => apiFetch<TagDefinition[]>('/metadata/tags'),
  correspondents: () => apiFetch<CorrespondentDefinition[]>('/metadata/correspondents'),
  documentTypes: () => apiFetch<DocumentTypeDefinition[]>('/metadata/document-types'),
  storagePaths: () => apiFetch<StoragePathDefinition[]>('/metadata/storage-paths'),
  customFields: () => apiFetch<CustomFieldDefinition[]>('/metadata/custom-fields'),
}

export const transformationsApi = {
  validate: (transformation: Transformation) =>
    apiFetch<TransformationValidationResult>('/transformations/validate', {
      method: 'POST',
      body: JSON.stringify(transformation),
    }),
  evaluate: (documentId: number, transformation: Transformation) =>
    apiFetch<EvaluationResult>(`/transformations/documents/${documentId}/evaluate`, {
      method: 'POST',
      body: JSON.stringify(transformation),
    }),
}

export const previewsApi = {
  create: (transformation: Transformation) => apiFetch<CreatedPreview>('/previews', {
    method: 'POST', body: JSON.stringify(transformation),
  }),
  page: (id: string, page: number, status: string) => apiFetch<PreviewPage>(
    `/previews/${id}/documents?page=${page}&page_size=25${status ? `&status=${status}` : ''}`,
  ),
  confirm: (preview: CreatedPreview, transformation: Transformation) =>
    apiFetch<PreviewSummary>(`/previews/${preview.id}/confirm`, {
      method: 'POST', body: JSON.stringify({ preview_token: preview.preview_token,
        transformation, target_fingerprint: preview.target_fingerprint,
        result_fingerprint: preview.result_fingerprint, version: preview.version, acknowledge: true }),
    }),
  discard: (id: string) => apiFetch<void>(`/previews/${id}`, { method: 'DELETE' }),
}

export const rulesApi = {
  list: () => apiFetch<SavedRule[]>('/rules'),
  create: (data: { name: string; description?: string | null; definition: SavedRuleDefinition }) =>
    apiFetch<SavedRule>('/rules', { method: 'POST', body: JSON.stringify(data) }),
  update: (id: number, data: { name: string; description?: string | null;
    definition: SavedRuleDefinition; expected_revision: number }) =>
    apiFetch<SavedRule>(`/rules/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  remove: (id: number) => apiFetch<void>(`/rules/${id}`, { method: 'DELETE' }),
  revisions: (id: number) => apiFetch<SavedRuleRevision[]>(`/rules/${id}/revisions`),
  preview: (id: number) => apiFetch<RuleCreatedPreview>(`/rules/${id}/preview`, { method: 'POST' }),
  apply: (id: number, preview: CreatedPreview, transformation: Transformation,
    acknowledgeExternalRace: boolean, excludeErrors = false) => apiFetch<import('./types').JobView>(`/rules/${id}/apply`, {
    method: 'POST', body: JSON.stringify({
      preview_id: preview.id, preview_token: preview.preview_token, transformation,
      target_fingerprint: preview.target_fingerprint, result_fingerprint: preview.result_fingerprint,
      version: preview.version, acknowledge: true, acknowledge_external_race: acknowledgeExternalRace,
      exclude_errors: excludeErrors,
    }),
  }),
}

export const jobsApi = {
  rollbackPreview: (id: number, documentIds?: number[]) =>
    apiFetch<CreatedPreview>(`/jobs/${id}/rollback-preview`, {
      method: 'POST', ...(documentIds ? { body: JSON.stringify({ document_ids: documentIds }) } : {}),
    }),
  rollbackCandidates: (id: number, page: number, search: string, state: string) =>
    apiFetch<import('./types').HistoryPage<import('./types').RollbackCandidate>>(
      `/jobs/${id}/rollback-candidates?page=${page}&page_size=25&search=${encodeURIComponent(search)}&state=${state}`),
  rollbacks: (id: number, page: number) =>
    apiFetch<import('./types').HistoryPage<import('./types').JobView>>(
      `/jobs/${id}/rollbacks?page=${page}&page_size=25`),
  rollback: (id: number, preview: CreatedPreview, acknowledgeExternalRace: boolean) =>
    apiFetch<import('./types').JobView>(`/jobs/${id}/rollback`, { method: 'POST', body: JSON.stringify({
      preview_id: preview.id, preview_token: preview.preview_token,
      target_fingerprint: preview.target_fingerprint, result_fingerprint: preview.result_fingerprint,
      version: preview.version, acknowledge: true, acknowledge_external_race: acknowledgeExternalRace,
    }) }),
  retryPreview: (id: number) =>
    apiFetch<CreatedPreview>(`/jobs/${id}/retry-preview`, { method: 'POST' }),
  retry: (id: number, preview: CreatedPreview, acknowledgeExternalRace: boolean) =>
    apiFetch<import('./types').JobView>(`/jobs/${id}/retry`, { method: 'POST', body: JSON.stringify({
      preview_id: preview.id, preview_token: preview.preview_token,
      target_fingerprint: preview.target_fingerprint, result_fingerprint: preview.result_fingerprint,
      version: preview.version, acknowledge: true, acknowledge_external_race: acknowledgeExternalRace,
    }) }),
  create: (preview: CreatedPreview, transformation: Transformation, acknowledgeExternalRace: boolean, excludeErrors = false) =>
    apiFetch<import('./types').JobView>('/jobs', { method: 'POST', body: JSON.stringify({
      preview_id: preview.id, preview_token: preview.preview_token, transformation,
      target_fingerprint: preview.target_fingerprint, result_fingerprint: preview.result_fingerprint,
      version: preview.version, acknowledge: true, acknowledge_external_race: acknowledgeExternalRace,
      exclude_errors: excludeErrors,
    }) }),
  list: (page: number, scope: import('./types').JobScope = 'bulk',
    state: import('./types').JobState = 'all') =>
    apiFetch<import('./types').HistoryPage<import('./types').JobView>>(
      `/jobs?page=${page}&page_size=25&scope=${scope}&state=${state}`),
  detail: (id: number) => apiFetch<import('./types').JobView>(`/jobs/${id}`),
  targets: (id: number, page: number, status: string) =>
    apiFetch<import('./types').HistoryPage<import('./types').TargetView>>(
      `/jobs/${id}/targets?page=${page}&page_size=25${status ? `&status=${status}` : ''}`),
  operations: (id: number, document: number, page: number) =>
    apiFetch<import('./types').HistoryPage<import('./types').OperationView>>(
      `/jobs/${id}/operations?document_id=${document}&page=${page}&page_size=25`),
  restore: (id: number) => apiFetch<import('./types').JobView>(`/jobs/${id}/restore`, { method: 'POST' }),
  resume: (id: number) => apiFetch<import('./types').JobView>(`/jobs/${id}/resume`, { method: 'POST' }),
  pause: (id: number) => apiFetch<import('./types').JobView>(`/jobs/${id}/pause`, { method: 'POST' }),
  stop: (id: number) => apiFetch<import('./types').JobView>(`/jobs/${id}/stop`, { method: 'POST' }),
}

function applyStaged(path: string, preview: CreatedPreview, acknowledgeExternalRace: boolean, excludeErrors = false) {
  return apiFetch<import('./types').JobView>(path, { method: 'POST', body: JSON.stringify({
    preview_id: preview.id, preview_token: preview.preview_token,
    target_fingerprint: preview.target_fingerprint, result_fingerprint: preview.result_fingerprint,
    version: preview.version, acknowledge: true, acknowledge_external_race: acknowledgeExternalRace,
      exclude_errors: excludeErrors,
  }) })
}

export const correctionsApi = {
  exports: () => apiFetch<CsvExportView[]>('/corrections/exports'),
  export: (request: CsvExportRequest) => apiDownload('/corrections/exports', {
    method: 'POST', body: JSON.stringify(request),
  }),
  forget: (id: string) => apiFetch<void>(`/corrections/exports/${id}`, { method: 'DELETE' }),
  /** The file is checked in memory by the server and never stored. */
  import: (file: Blob, dateFormat: CsvDateFormat) => apiFetch<CsvImportReport>(
    `/corrections/imports?date_format=${dateFormat}`, {
      method: 'POST', body: file, headers: { 'Content-Type': 'text/csv' },
    }),
  apply: (preview: CreatedPreview, acknowledgeExternalRace: boolean, excludeErrors = false) =>
    applyStaged('/corrections/apply', preview, acknowledgeExternalRace, excludeErrors),
}

/** The AI provider of the whole instance. */
export const aiSettingsApi = {
  read: () => apiFetch<import('./types').AiSettingsView>('/ai-settings'),
  save: (data: import('./types').AiSettingsInput) => apiFetch<import('./types').AiSettingsView>('/ai-settings', {
    method: 'PUT', body: JSON.stringify(data),
  }),
  remove: () => apiFetch<import('./types').AiSettingsView>('/ai-settings', { method: 'DELETE' }),
  models: (url: string, key: string | null) => apiFetch<{ names: string[] }>('/ai-settings/models', {
    method: 'POST', body: JSON.stringify({ url, key }),
  }),
  test: () => apiFetch<{ seconds: number }>('/ai-settings/test', { method: 'POST' }),
}

/** What the user agreed to, and the language of the names. */
interface Agreed { host: string; model: string; language: 'en' | 'fr' }
/** Propose an organization. Only `readDocument` and `propose` contact the provider, only `create` writes. */
export const organizationApi = {
  overview: () => apiFetch<import('./types').OrganizationOverview>('/organization/overview'),
  sample: () => apiFetch<import('./types').OrganizationSample>('/organization/sample', { method: 'POST' }),
  readDocument: (id: number, agreed: Agreed) =>
    apiFetch<import('./types').OrganizationReading>(`/organization/documents/${id}`, {
      method: 'POST', body: JSON.stringify(agreed),
    }),
  propose: (readings: import('./types').OrganizationReading[], agreed: Agreed) =>
    apiFetch<{ items: import('./types').PlanItem[] }>('/organization/proposal', {
      method: 'POST', body: JSON.stringify({ ...agreed, readings }),
    }),
  create: (items: { kind: import('./types').OrganizationKind; name: string; data_type: string | null }[]) =>
    apiFetch<{ items: import('./types').OrganizationCreation[] }>('/organization/create', {
      method: 'POST', body: JSON.stringify({ items }),
    }),
  draft: () => apiFetch<import('./types').OrganizationDraft | null>('/organization/draft'),
  saveDraft: (draft: import('./types').OrganizationDraft) => apiFetch<unknown>('/organization/draft', {
    method: 'PUT', body: JSON.stringify(draft),
  }),
  deleteDraft: () => apiFetch<unknown>('/organization/draft', { method: 'DELETE' }),
}

/** Keys of the assistants this person connects through MCP. */
export const assistantsApi = {
  read: () => apiFetch<import('./types').AssistantsView>('/assistants'),
  create: (name: string, reads_text: boolean) => apiFetch<import('./types').NewAssistantKey>('/assistants/keys', {
    method: 'POST', body: JSON.stringify({ name, reads_text }),
  }),
  revoke: (id: number) => apiFetch<unknown>(`/assistants/keys/${id}`, { method: 'DELETE' }),
}

/** File documents with existing names. Only `read` contacts the provider, only `apply` writes. */
export const filingApi = {
  current: () => apiFetch<import('./types').FilingView | null>('/filing'),
  start: (request: import('./types').FilingRequest) =>
    apiFetch<{ filing: import('./types').FilingView; matched: number }>('/filing', {
      method: 'POST', body: JSON.stringify(request),
    }),
  discard: () => apiFetch<unknown>('/filing', { method: 'DELETE' }),
  sample: () => apiFetch<{ document_id: number; title: string | null; text: string }[]>('/filing/sample'),
  read: (host: string, model: string, language: 'en' | 'fr') => apiFetch<import('./types').FilingView | null>('/filing/read', {
    method: 'POST', body: JSON.stringify({ host, model, language }),
  }),
  missing: () => apiFetch<import('./types').MissingName[]>('/filing/missing'),
  acceptMissing: (items: { kind: string; proposed: string; name: string; data_type: string | null }[]) =>
    apiFetch<{ items: import('./types').OrganizationCreation[] }>('/filing/missing', {
      method: 'POST', body: JSON.stringify({ items }),
    }),
  readAgain: () => apiFetch<import('./types').FilingView | null>('/filing/read-again', { method: 'POST' }),
  documents: (status: import('./types').FilingStatus, page: number) =>
    apiFetch<import('./types').FilingPageView>(
      `/filing/documents?status=${status}&page=${page}`),
  choose: (id: number, choice: import('./types').FilingChoice) => apiFetch<unknown>(`/filing/documents/${id}`, {
    method: 'PUT', body: JSON.stringify(choice),
  }),
  preview: () => apiFetch<CreatedPreview>('/filing/previews', { method: 'POST' }),
  apply: (preview: CreatedPreview, acknowledgeExternalRace: boolean, excludeErrors = false) =>
    applyStaged('/filing/apply', preview, acknowledgeExternalRace, excludeErrors),
}

/** AI suggestions. Only `ask` makes the server contact the provider. */
export const suggestionsApi = {
  status: () => apiFetch<import('./types').SuggestionStatus>('/suggestions/status'),
  candidates: (query: import('./types').DatasetQuery, fieldIds: number[]) =>
    apiFetch<import('./types').SuggestionCandidates>('/suggestions/candidates', {
      method: 'POST',
      body: JSON.stringify({ targets: { source: 'dataset', query }, field_ids: fieldIds }),
    }),
  ask: (documentId: number, fieldIds: number[], host: string, model: string) =>
    apiFetch<import('./types').DocumentSuggestions>(`/suggestions/documents/${documentId}`, {
      method: 'POST', body: JSON.stringify({ field_ids: fieldIds, host, model }),
    }),
  preview: (documents: import('./types').AcceptedDocument[]) =>
    apiFetch<CreatedPreview>('/suggestions/previews', {
      method: 'POST', body: JSON.stringify({ documents }),
    }),
  apply: (preview: CreatedPreview, acknowledgeExternalRace: boolean, excludeErrors = false) =>
    applyStaged('/suggestions/apply', preview, acknowledgeExternalRace, excludeErrors),
}

export const schedulesApi = {
  options: () => apiFetch<{ autonomous_available: boolean; triggers_available: boolean }>('/schedules/options'),
  list: () => apiFetch<import('./types').RuleSchedule[]>('/schedules'),
  approve: (ruleId: number, recurrence: import('./types').ScheduleRecurrence,
    preview: CreatedPreview, transformation: Transformation, race: boolean, autonomous = false) =>
    apiFetch<import('./types').RuleSchedule>('/schedules', { method: 'POST', body: JSON.stringify({
      rule_id: ruleId, recurrence, autonomous, acknowledge_unattended: true,
      preview: { preview_id: preview.id, preview_token: preview.preview_token, transformation,
        target_fingerprint: preview.target_fingerprint, result_fingerprint: preview.result_fingerprint,
        version: preview.version, acknowledge: true, acknowledge_external_race: race },
    }) }),
  disable: (id: number) => apiFetch<import('./types').RuleSchedule>(`/schedules/${id}/disable`, { method: 'POST' }),
  createTrigger: (id: number) =>
    apiFetch<{ path: string }>(`/schedules/${id}/trigger`, { method: 'POST' }),
  revokeTrigger: (id: number) => apiFetch<unknown>(`/schedules/${id}/trigger`, { method: 'DELETE' }),
  acknowledge: (id: number) => apiFetch<import('./types').RuleSchedule>(`/schedules/${id}/acknowledge`, { method: 'POST' }),
  runs: (id: number, before?: number) => apiFetch<import('./types').ScheduleRun[]>(
    `/schedules/${id}/runs${before ? `?before=${before}` : ''}`),
}

export const extractionApi = {
  list: () => apiFetch<import('./types').ExtractionTemplate[]>('/extraction/templates'),
  create: (data: import('./types').ExtractionTemplateInput) =>
    apiFetch<import('./types').ExtractionTemplate>('/extraction/templates', {
      method: 'POST', body: JSON.stringify(data),
    }),
  update: (id: number, revision: number, data: import('./types').ExtractionTemplateInput) =>
    apiFetch<import('./types').ExtractionTemplate>(`/extraction/templates/${id}`, {
      method: 'PUT', body: JSON.stringify({ ...data, expected_revision: revision }),
    }),
  remove: (id: number) => apiFetch<void>(`/extraction/templates/${id}`, { method: 'DELETE' }),
  test: (targets: Transformation['targets'], operation: import('./types').ExtractOperation) =>
    apiFetch<import('./types').ExtractionSample>('/extraction/test', {
      method: 'POST', body: JSON.stringify({ targets, operation }),
    }),
}
