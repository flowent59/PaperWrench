/**
 * Backend response types.
 *
 * Hand-written contracts maintained alongside backend response models.
 * `npm run generate:api` optionally writes src/api/schema.d.ts for comparison;
 * that file is not imported by this client. There is no automated OpenAPI
 * drift guarantee. Update these types and API/component tests together.
 */

export interface HealthResponse {
  status: 'ok' | 'degraded'
  version: string
  database: 'ok' | 'error'
  /** `recovering` retries by itself; `stopped` needs a restart. */
  jobs: 'ok' | 'recovering' | 'stopped'
  scheduler: 'ok' | 'error' | 'stopped'
}

export interface InfoResponse {
  version: string
  paperless_configured: boolean
  paperless_api_version: number
  supported_paperless_api_version: number
  default_page_size: number
  max_concurrency: number
}

export interface BackupFile {
  name: string
  kind: 'auto' | 'manual'
  created_at: string
  bytes: number
}

export interface StorageView {
  database_bytes: number
  reusable_bytes: number
  jobs: number
  retention_days: number | null
  backups: {
    available: boolean
    interval_hours: number
    keep: number
    last_error: string | null
    items: BackupFile[]
  }
}

export interface AuthOptions {
  /** False without a master key on the server: nobody can sign in. */
  accounts_available: boolean
  registration_open: boolean
}

export interface AuthSession {
  user_id: number
  username: string
  display_name: string
  expires_at: string
  csrf_token: string
  locale: 'en' | 'fr' | null
}

/**
 * Result of a live probe against Paperless-ngx (`GET /system/paperless`).
 *
 * Contains no credential: `url` is operator configuration, the token is never
 * serialised in any form, not even redacted.
 *
 * `api_version` is the *highest* API version the server supports, not the one
 * that was negotiated. Paperless sets `X-Api-Version` unconditionally from
 * `ALLOWED_VERSIONS[-1]`, so it must never be compared for equality with the
 * version PaperWrench requested (see ADR-0008). `compatible` already carries
 * the verdict; the UI displays `api_version` as information only.
 */
export interface PaperlessStatusResponse {
  configured: boolean
  connected: boolean
  compatible: boolean
  url: string | null
  public_url?: string | null
  api_version: string | null
  paperless_version: string | null
  requested_api_version: number | null
  document_count: number | null
  error_code: string | null
  error_message: string | null
}

/**
 * The Explorer's normalized documents API (M3).
 *
 * Deliberately NOT Paperless's own `DocumentSerializer` or its
 * `{count, next, previous, results}` envelope - see
 * `backend/src/paperwrench/api/v1/documents.py`. Every reference field is
 * already resolved to a display name, or explicitly unresolved (see
 * `MetadataRef`), and custom fields keep the ABSENT/NULL/PRESENT
 * distinction and Decimal-safe monetary amounts intact.
 */

/**
 * A resolved reference to a tag/correspondent/document type.
 *
 * `name === null` means the id could not be resolved against the Metadata
 * Registry (e.g. the object was deleted upstream after this document last
 * referenced it). Render this as `Unknown (#id)` - never drop the
 * reference and never treat it as "no reference set", which is a real,
 * distinct state (the whole field being `null`).
 */
export interface MetadataRef {
  id: number
  name: string | null
}

/** A monetary custom field value. `amount` is a decimal string, never a JS float. */
export interface MonetaryValueDto {
  currency: string
  amount: string
}

export type CustomFieldValueKind = 'absent' | 'null' | 'present'

/**
 * The typed value of one custom field on one document row.
 *
 * Mirrors the backend's `TypedCustomFieldValue` on purpose: `kind`
 * distinguishes ABSENT / NULL / PRESENT (a present value can still be
 * `""`, `0` or `false` - those are real values, never collapsed into
 * "empty"), `raw` is the untouched source value, and `monetary`/
 * `select_*` are derived conveniences layered on top of it.
 */
export interface CustomFieldColumnValue {
  field_id: number
  kind: CustomFieldValueKind
  raw: unknown
  monetary: MonetaryValueDto | null
  select_option_id: string | null
  select_label: string | null
}

/** One row of the Explorer grid. */
export interface DocumentListItem {
  id: number
  title: string
  correspondent: MetadataRef | null
  document_type: MetadataRef | null
  tags: MetadataRef[]
  created: string | null
  modified: string | null
  added: string | null
  archive_serial_number: number | null
  custom_fields: CustomFieldColumnValue[]
  /** Preserved for later milestones (Inspector edit-affordance); no special
   *  UI treatment in M3 itself. */
  user_can_change: boolean | null
}

/**
 * The paginated envelope the Explorer actually consumes.
 *
 * Deliberately not Paperless's `{count, next, previous, results}`: a
 * page-number UI needs a page count, not an "is there a next" flag, and
 * `next`/`previous` would be absolute URLs built from Paperless's own idea
 * of its hostname (unusable behind a reverse proxy).
 */
export interface DocumentPage {
  items: DocumentListItem[]
  page: number
  page_size: number
  total: number
  page_count: number
}

export interface ExplicitIdsPage extends DocumentPage { unavailable_count: number }

export interface CollectionDefinition { name: string; description: string | null }
export interface StaticCollectionCreate extends CollectionDefinition {
  kind?: 'static'; document_ids: number[]
}
/** Dynamic: always up to date. Static: a fixed list of what matches today. */
export interface FilteredCollectionCreate extends CollectionDefinition {
  kind: 'static' | 'dynamic'; filters: FilterSet
}
export interface CollectionView extends CollectionDefinition {
  id: number; kind: 'static' | 'dynamic'; filters: FilterSet | null
  /** Null when its search can no longer run. */
  member_count: number | null; created_at: string; updated_at: string
}
export interface CollectionMember { document_id: number; document: DocumentListItem | null; available: boolean }
export interface CollectionMemberPage {
  items: CollectionMember[]; page: number; page_size: number; total: number; page_count: number
}

export interface DocumentDetail extends DocumentListItem {
  revision: string
  catalog_revision: string
  storage_path: MetadataRef | null
  original_file_name: string | null
  owner: number | null
  definitions: CustomFieldDefinition[]
  editable_core_fields: string[]
  editable_custom_types: string[]
}

export interface CustomChange {
  field_id: number
  kind: CustomFieldValueKind
  value?: unknown
}

export interface EditRequest {
  expected_revision: string
  catalog_revision: string
  core: Record<string, unknown>
  custom_changes: CustomChange[]
  acknowledge_external_race: boolean
}

export interface EditResponse {
  job_id: number
  before: DocumentDetail
  intended: Record<string, unknown>
  document: DocumentDetail
  external_atomicity: false
  durable_history: true
}

/** The page sizes the Explorer may request. Deliberately finite - no "ALL". */
export const DOCUMENT_PAGE_SIZES = [25, 50, 100, 250] as const
export type DocumentPageSize = (typeof DOCUMENT_PAGE_SIZES)[number]

/*
 * ---------------------------------------------------------------------------
 * The Filter Engine (M4)
 *
 * These types mirror `backend/src/paperwrench/filters/` exactly. They are
 * hand-written for now (like everything else in this file) but they are NOT
 * where the rules live: which operators a field allows, and which tree shapes
 * compile, come from `GET /api/v1/filters/capabilities` at runtime. The
 * frontend renders the backend's rules; it never reimplements them, because
 * two copies of a capability matrix drift apart at the first change.
 * ---------------------------------------------------------------------------
 */

/** A reference to a fixed field of the Paperless document schema. */
export interface CoreFieldRef {
  source: 'core'
  name: string
}

/**
 * A reference to a user-defined custom field, **by its stable Paperless id**.
 *
 * `display_name` is for rendering a stored filter without a metadata
 * round-trip. It is never the identity: renaming a custom field in Paperless
 * must not change what a saved filter means, so only `field_id` is ever
 * compared or sent.
 */
export interface CustomFieldRef {
  source: 'custom_field'
  field_id: number
  display_name?: string | null
}

export type FieldRef = CoreFieldRef | CustomFieldRef

export interface DatasetQuery {
  search?: SearchSpec | null
  filters?: FilterSet | null
  ordering?: string | null
}

export interface SavedExplorerViewDefinition {
  query: DatasetQuery
  page_size: DocumentPageSize
  column_visibility: Record<string, boolean>
}

export interface SavedExplorerView {
  id: number
  name: string
  definition: SavedExplorerViewDefinition
  is_default: boolean
  created_at: string
  updated_at: string
}

export type DashboardRange = '30d' | '90d' | '365d'

export interface DashboardPeriod {
  start: string
  end: string
  count: number
  query: DatasetQuery
}

export interface DashboardBreakdownItem {
  id: number | null
  label: string | null
  count: number
  query: DatasetQuery
}

export interface DashboardBreakdown {
  dimension: 'correspondent' | 'document_type' | 'tags'
  items: DashboardBreakdownItem[]
}

export interface CustomFieldCoverage {
  field_id: number
  label: string
  data_type: string
  present: number
  missing: number
  present_query: DatasetQuery
  missing_query: DatasetQuery
}

export interface DashboardSnapshot {
  range: DashboardRange
  start: string
  end: string
  generated_at: string
  cache_ttl_seconds: number
  total_visible: number
  documents_in_range: number
  trend: DashboardPeriod[]
  breakdowns: DashboardBreakdown[]
  custom_fields: CustomFieldCoverage[]
}

export type Calculation = 'sum' | 'average' | 'minimum' | 'maximum' | 'last' | 'count'
export type ChartDisplay = 'line' | 'bars' | 'number' | 'share'
export type ChartSplit = 'correspondent' | 'document_type'
export type ChartRangeKind = 'last_12_months' | 'this_year' | 'year' | 'between' | 'all'

export interface ChartRange {
  kind: ChartRangeKind
  year?: number | null
  start?: string | null
  end?: string | null
}

export interface ChartSource {
  applies_when: DatasetQuery
  field: CustomFieldRef | null
  divided_by: CustomFieldRef | null
  period_field: FieldRef
}

export interface ChartTarget { value: string; currency: string | null }

/** What a chart asks. Figures are worked out again each time it is opened. */
export interface ChartDefinition {
  version: 1
  sources: ChartSource[]
  calculation: Calculation
  display: ChartDisplay
  group_by: Frequency
  range: ChartRange
  split_by: ChartSplit | null
  compare_years: boolean
  cumulative: boolean
  target: ChartTarget | null
  day_first: boolean | null
}

export interface ChartUnit { kind: 'money' | 'number' | 'ratio' | 'documents'; currency: string | null }
export interface ChartChange { value: string; percent: number | null }
/** `value` is null when nothing was counted, which is not zero. */
export interface ChartPoint { period: string; value: string | null; count: number; change: ChartChange | null }
export type ExcludedReason = 'no_period' | 'out_of_range' | 'no_value' | 'invalid_value' | 'no_divisor'

export interface ChartSeries {
  key: string
  source: number
  label: string | null
  others: boolean
  unit: ChartUnit
  points: ChartPoint[]
  total: string
  count: number
  share: number | null
  previous: string | null
  change: ChartChange | null
}

export interface ChartSlot { key: string; start: string; end: string; current: boolean }

export interface ChartResult {
  start: string | null
  end: string | null
  previous_start: string | null
  previous_end: string | null
  slots: ChartSlot[]
  series: ChartSeries[]
  gaps: { unit: ChartUnit; values: { value: string | null; only: number | null }[] }[]
  matched: number
  counted: number
  excluded: Record<ExcludedReason, number>
}

/** One figure of a chart, or one reason for leaving documents aside. */
export interface ChartSelection { series?: string; period?: string; excluded?: ExcludedReason }

export interface CountedDocument {
  document_id: number
  title: string
  correspondent: string | null
  dated: string | null
  series: string | null
  period: string | null
  value: string | null
  unit: ChartUnit | null
}

export interface SourceFields {
  documents: number
  fields: { field: CustomFieldRef; data_type: string; filled: number }[]
}

export interface StatementLine { name: string; source: ChartSource; calculation: Calculation }
export interface StatementDefinition { version: 1; lines: StatementLine[]; day_first: boolean | null }

export interface StatementRow {
  name: string
  totals: ChartSeries[]
  documents: CountedDocument[]
  to_check: Partial<Record<ExcludedReason, CountedDocument[]>>
  missing: { expectation: string; group: string | null; periods: string[] }[]
  incomplete: boolean
}

export interface StatementResult {
  year: number
  under_way: boolean
  previous_start: string
  previous_end: string
  rows: StatementRow[]
}

export type SavedAnalysisInput =
  | { kind: 'chart'; name: string; definition: ChartDefinition }
  | { kind: 'board'; name: string; definition: { version: 1; charts: number[] } }
  | { kind: 'statement'; name: string; definition: StatementDefinition }
export type SavedAnalysis = SavedAnalysisInput & { id: number }
export type SavedChart = Extract<SavedAnalysis, { kind: 'chart' }>
export type SavedBoard = Extract<SavedAnalysis, { kind: 'board' }>
export type SavedStatement = Extract<SavedAnalysis, { kind: 'statement' }>

interface WatchSignal {
  id: string
  dismissed: boolean
  field_name: string
  correspondent: string | null
  document_type: string | null
}

export interface WatchEvidence { document_id: number; day: string; value: string }

export interface UnusualAmount extends WatchSignal {
  document_id: number
  title: string
  day: string
  value: string
  unit: ChartUnit
  usual: string
  compared: WatchEvidence[]
}

export interface RegularAmount extends WatchSignal {
  rhythm: Frequency
  unit: ChartUnit
  latest: WatchEvidence
  yearly_total: string
  change: { before: string; after: string; percent: number; document_id: number; day: string } | null
  stopped: boolean
  document_ids: number[]
}

export interface ComingDate extends WatchSignal { document_id: number; title: string; day: string }

export interface WatchSettings { amount_fields: number[]; date_fields: number[] }

export interface WatchResult {
  settings: WatchSettings
  amount_choices: { field_id: number; name: string }[]
  date_choices: { field_id: number; name: string }[]
  today: string
  unusual: UnusualAmount[]
  regular: RegularAmount[]
  coming: ComingDate[]
}

export type SchemaRule =
  | { kind: 'required'; field: FieldRef; field_type: FieldType }
  | { kind: 'equals'; field: FieldRef; field_type: FieldType; value: unknown }
  | { kind: 'pattern'; field: FieldRef; field_type: FieldType; pattern: string; ignore_case: boolean }
  | { kind: 'range'; field: FieldRef; field_type: FieldType; minimum: unknown; maximum: unknown }
  | { kind: 'compare'; field: FieldRef; field_type: FieldType; operator: CompareOperator
      other_field: FieldRef; other_type: FieldType }
  | { kind: 'required_when'; field: FieldRef; field_type: FieldType; condition: RuleCondition }
  | { kind: 'unique'; field: FieldRef; field_type: FieldType; with_fields: KeyField[] }

export type CompareOperator =
  'equals' | 'not_equals' | 'less_than' | 'less_or_equal' | 'greater_than' | 'greater_or_equal'

export interface KeyField { field: FieldRef; field_type: FieldType }

export interface RuleCondition extends KeyField {
  operator: 'present' | 'equals'
  value?: unknown
}

export interface SchemaDefinition {
  name: string
  description: string | null
  applies_when: DatasetQuery
  rules: SchemaRule[]
}

export interface DocumentSchema extends SchemaDefinition {
  id: number
  created_at: string
  updated_at: string
}

export interface SchemaRuleResult {
  rule_index: number
  field: FieldRef
  kind: SchemaRule['kind']
  status: 'pass' | 'fail' | 'skipped'
  value_kind: CustomFieldValueKind
  actual: unknown
  expected: unknown
  code: string | null
}

export type FilterOperator =
  | 'equals'
  | 'not_equals'
  | 'in'
  | 'contains'
  | 'starts_with'
  | 'ends_with'
  | 'greater_than'
  | 'greater_or_equal'
  | 'less_than'
  | 'less_or_equal'
  | 'has_all_of'
  | 'has_any_of'
  | 'has_none_of'
  | 'is_missing'
  | 'is_present'
  | 'is_null'
  | 'has_value'
  | 'is_empty'
  | 'in_period'

/** Periods that follow today's date. */
export type Period = 'last_7_days' | 'last_30_days' | 'this_month' | 'last_month' | 'last_3_months'
  | 'this_year' | 'last_year'

export interface FilterCondition {
  kind: 'condition'
  field: FieldRef
  operator: FilterOperator
  value?: unknown
}

export interface FilterGroup {
  kind: 'group'
  operator: 'and' | 'or'
  children: FilterNode[]
}

/** Representable, but not compiled in this version - see the capabilities. */
export interface FilterNot {
  kind: 'not'
  child: FilterNode
}

export type FilterNode = FilterCondition | FilterGroup | FilterNot

export interface FilterSet {
  root: FilterGroup
}

/**
 * Full-text search, deliberately NOT a filter condition (ADR-0010).
 *
 * `title` searches titles only, `content` searches the extracted text, and
 * `advanced` is raw Paperless query syntax passed through untouched. M3's
 * single `search` parameter always meant `title` and said so nowhere.
 */
export type SearchMode = 'title' | 'content' | 'advanced'

export interface SearchSpec {
  mode: SearchMode
  text: string
}

/**
 * The body of `POST /api/v1/documents/query`.
 *
 * `search + filters + ordering` is the dataset's identity; `page`/`page_size`
 * only describe which window of it to render.
 */
export interface DatasetPageRequest {
  search?: SearchSpec | null
  filters?: FilterSet | null
  ordering?: string | null
  page?: number
  page_size?: DocumentPageSize
}

/** How a value must be collected for a given field/operator pair. */
export type ValueShape =
  | 'none'
  | 'text'
  | 'integer'
  | 'float'
  | 'decimal'
  | 'date'
  | 'period'
  | 'boolean'
  | 'select_option'
  | 'reference_id'

export type FieldType =
  | 'text'
  | 'long_text'
  | 'url'
  | 'monetary'
  | 'date'
  | 'datetime'
  | 'integer'
  | 'float'
  | 'boolean'
  | 'select'
  | 'document_link'
  | 'reference'
  | 'tag_set'

export interface OperatorCapability {
  operator: FilterOperator
  label: string
  value_shape: ValueShape
  multi: boolean
  /** A caveat about what this really does - e.g. that text equality is
   *  case-insensitive, or that monetary comparison ignores the currency. */
  note: string | null
}

export interface SelectOptionCapability {
  /** What the filter stores and compares. */
  id: string
  /** Display only. A rename must not change the filter's meaning. */
  label: string
}

export interface FieldCapability {
  /** Canonical subtree for the simple “not filled in” intent. */
  unfilled?: {
    states: ('absent' | 'null' | 'empty_text' | 'no_tags')[]
    expression: FilterCondition | FilterGroup | null
    unavailable_reason: 'NO_EXACT_OPERATOR' | null
  }
  key: string
  label: string
  field_type: FieldType
  source: 'core' | 'custom_field'
  custom_field_id: number | null
  reference_kind: string | null
  select_options: SelectOptionCapability[]
  operators: OperatorCapability[]
}

/** Which tree shapes the backend compiler can translate. */
export interface GroupingCapabilities {
  and_supported: boolean
  or_custom_fields_supported: boolean
  or_core_fields_supported: boolean
  or_mixed_supported: boolean
  not_supported: boolean
  max_conditions: number
  max_depth: number
  custom_field_max_depth: number
  custom_field_max_conditions: number
}

export interface SearchModeCapability {
  mode: SearchMode
  label: string
  description: string
}

export interface FilterCapabilities {
  fields: FieldCapability[]
  grouping: GroupingCapabilities
  search_modes: SearchModeCapability[]
  operator_semantics: Record<string, string>
}

export type FilterIssueStage = 'validation' | 'compilation'

export interface FilterIssue {
  stage: FilterIssueStage
  code: string
  /** Dotted path to the offending node, e.g. `root.children[1]`. */
  path: string
  message: string
  field: string | null
  operator: string | null
  details: Record<string, unknown> | null
}

export interface CompiledQuery {
  params: Record<string, string>
  custom_field_expression: unknown
}

/**
 * The two verdicts, deliberately separate.
 *
 * `valid: true, compilable: false` is a real and common answer: the filter is
 * well-formed, but Paperless has no way to express it (an OR across a core
 * field and a custom field, say). That is not the user having made a mistake,
 * and the UI says so differently.
 */
export interface FilterValidationResponse {
  valid: boolean
  compilable: boolean
  issues: FilterIssue[]
  compiled: CompiledQuery | null
}

export interface FilterCountResponse {
  count: number
  compiled: CompiledQuery
}

/**
 * A custom field *definition* (`/api/v1/metadata/custom-fields`).
 *
 * Used by the Explorer to build dynamic columns - never hardcoded. The
 * three data types M3 exposes ordering for are `string`, `longtext`,
 * `monetary` and `date` (see the backend's `SORTABLE_CUSTOM_FIELD_DATA_TYPES`).
 */
export interface CustomFieldDefinition {
  id: number
  name: string
  data_type: string
  extra_data: Record<string, unknown>
}

export interface TagDefinition {
  id: number
  name: string
  document_count?: number | null
  slug: string
  color: string | null
}

export interface CorrespondentDefinition {
  id: number
  name: string
  document_count?: number | null
  slug: string
}

export interface DocumentTypeDefinition {
  id: number
  name: string
  document_count?: number | null
  slug: string
}

export interface StoragePathDefinition {
  id: number
  name: string
  document_count?: number | null
  slug: string
  path: string | null
}

/** M6 specifications are read-only descriptions of intended per-document changes. */
export type TransformationTarget =
  | { source: 'ids'; document_ids: number[] }
  | { source: 'dataset'; query: { search?: SearchSpec | null; filters?: FilterSet | null; ordering?: string | null } }

export type FillState = 'absent' | 'null' | 'empty_text' | 'no_tags'
export type Normalization = 'trim' | 'spaces' | 'lower' | 'upper' | 'casefold'

export type TemplateDateFormat = 'YYYY-MM-DD' | 'YYYY-MM' | 'YYYY' | 'YYYYMMDD'
  | 'DD/MM/YYYY' | 'MM/YYYY' | 'DD-MM-YYYY' | 'DD.MM.YYYY'

export interface TemplateSourceOptions {
  date_format?: TemplateDateFormat | null
  /** Written when the source is empty. Without it, the document is in error. */
  fallback?: string | null
}

export type TransformationOperation =
  | { operation: 'set'; field: FieldRef; value: unknown }
  | { operation: 'clear'; field: FieldRef; state?: 'absent' | 'null' | null }
  | { operation: 'replace'; field: FieldRef; find: string; replacement: string }
  | { operation: 'template'; field: FieldRef; template: string; bindings: Record<string, FieldRef>
      options?: Record<string, TemplateSourceOptions> }
  | { operation: 'fill'; field: FieldRef; value: unknown; when: FillState[] }
  | { operation: 'normalize'; field: FieldRef; mode: Normalization }
  | { operation: 'copy'; field: FieldRef; source_field: FieldRef; when?: FillState[] }
  | { operation: 'tags_delta'; field: FieldRef; add: number[]; remove: number[] }
  | ExtractOperation

export type ThousandsSeparator = 'none' | 'space' | 'dot' | 'comma' | 'apostrophe'
export type ExtractionConversion =
  | { kind: 'text' }
  | { kind: 'integer'; thousands: ThousandsSeparator }
  | { kind: 'monetary'; currency: string; decimal: 'comma' | 'dot'; thousands: ThousandsSeparator }
  | { kind: 'date'; order: 'dmy' | 'mdy' | 'ymd' | 'my' | 'ym'; month_names: 'fr' | 'en' | null }

export interface ExtractOperation {
  operation: 'extract'
  field: FieldRef
  source: 'title' | 'content'
  pattern: { pattern: string; group: number; ignore_case: boolean; accept_identical: boolean
    conversion: ExtractionConversion }
  overwrite: boolean
  origin?: { template_id: number; revision: number; name: string } | null
}

export interface ExtractionTemplateInput {
  name: string
  description: string
  operation: ExtractOperation
}
export interface ExtractionTemplate extends ExtractionTemplateInput {
  id: number
  revision: number
  updated_at: string
}

export interface ExtractionSampleDocument {
  document_id: number
  title: string | null
  status: 'none' | 'unique' | 'multiple' | 'error' | 'no_text' | 'unavailable'
  error: string | null
  matches: { before: string; text: string; after: string; value: string | number | null
    error: string | null }[]
  truncated: boolean
  change: ProposedChange | null
}
export interface ExtractionSample { total: number; items: ExtractionSampleDocument[] }

export interface Transformation {
  targets: TransformationTarget
  operations: TransformationOperation[]
}

export interface SavedRuleDefinition {
  target: { kind: 'filter'; query: Extract<TransformationTarget, { source: 'dataset' }>['query'] }
    | { kind: 'collection'; collection_id: number }
  operations: TransformationOperation[]
}

export interface SavedRule {
  id: number
  name: string
  description: string | null
  definition: SavedRuleDefinition
  revision: number
  created_at: string
  updated_at: string
}

export type SavedRuleRevision = Omit<SavedRule, 'id' | 'updated_at'>
export interface RuleCreatedPreview extends CreatedPreview { transformation: Transformation }

export interface TransformationValue {
  kind: CustomFieldValueKind
  raw: unknown
  field_id?: number
  monetary?: { currency: string; amount: string } | null
  select_option_id?: string | null
  select_label?: string | null
}

export interface ProposedChange {
  field: FieldRef
  operation: string
  status: 'change' | 'unchanged' | 'error'
  before: TransformationValue
  intended: TransformationValue | null
  issue: { code: string; message: string; field_key: string | null } | null
}

export interface EvaluationResult {
  document_id: number
  changes: ProposedChange[]
}

export interface TransformationValidationResult {
  valid: boolean
  issues: { code: string; message: string; field_key: string | null }[]
}

export interface PreviewSummary {
  requires_external_race_ack?: boolean
  id: string
  version: 1
  created_at: string
  expires_at: string
  matched: number
  evaluated: number
  changed: number
  unchanged: number
  errors: number
  selection_fingerprint: string
  spec_fingerprint: string
  target_fingerprint: string
  result_fingerprint: string
  confirmed: boolean
}

export interface CreatedPreview extends PreviewSummary { preview_token: string }
export interface PreviewRow extends EvaluationResult {
  excluded_operations?: Record<string, string>
  title: string | null
  status: 'change' | 'unchanged' | 'error'
  issue: { code: string; message: string } | null
}
export interface PreviewPage {
  items: PreviewRow[]
  page: number
  page_size: number
  total: number
  page_count: number
}

export type JobStatus = 'pending' | 'running' | 'completed' | 'partial' | 'failed' | 'interrupted' | 'cancelled'
  | 'pausing' | 'paused' | 'stopping'
export type TargetStatus = 'pending' | 'reading' | 'writing' | 'succeeded' | 'unchanged' | 'conflict' | 'permission' | 'missing' | 'failed' | 'ambiguous' | 'cancelled'
export type JobType = 'transform' | 'edit' | 'rollback' | 'trash' | 'restore'
export type CleanupKind = 'tags' | 'correspondents' | 'document-types'
export interface CleanupItem {
  id: number
  name: string
  document_count: number | null
  user_can_change: boolean | null
  is_inbox_tag: boolean
  has_children: boolean
  automatic: boolean
}
export interface CleanupView {
  counts_complete: boolean
  items: CleanupItem[]
  unused: number[]
  close: number[][]
}

export type JobScope = 'bulk' | 'edits' | 'all'
export type JobState = 'all' | 'active' | 'finished'
export interface JobView {
  id: number
  rule_id?: number | null
  rule_revision?: number | null
  rule_name?: string | null
  type: JobType
  rollback_of_job_id: number | null
  rollback_job_id: number | null
  rollback_counts?: { selected: number; restored: number; skipped: number; conflicted: number } | null
  title: string
  status: JobStatus
  total: number
  processed: number
  counts: Record<TargetStatus, number>
  source_kind: 'ids' | 'dataset' | 'rollback' | 'csv' | 'ai' | 'duplicates' | 'notes' | null
  dataset_query: Extract<Transformation['targets'], { source: 'dataset' }>['query'] | null
  operations: TransformationOperation[]
  preview: PreviewSummary | null
  created_at: string
  started_at: string | null
  finished_at: string | null
  /** Why the Job stopped by itself, when the connection or session was the cause. */
  interrupted_by?: string | null
  retry_of_job_id?: number | null
  retry_job_id?: number | null
  /** Failed or conflicting documents a retry would take. */
  retryable?: number
  /** Documents this Job moved to the trash and that are not back yet. */
  restorable?: number
  resumable: boolean
  pausable: boolean
  stoppable: boolean
  /** Schedule that started this Job. Stopping the Job leaves it enabled. */
  schedule_id: number | null
}

/** One change made to a document through PaperWrench, by this account. */
export interface DocumentHistoryEntry {
  id: number
  job_id: number
  job_type: JobType
  job_title: string
  field_key: string
  status: string
  before: TransformationValue | null
  intended: TransformationValue | null
  written: TransformationValue | null
  error: string | null
  http_status: number | null
  at: string
  restoration: 'available' | 'restored' | 'in_progress' | 'manual_review' | 'none'
}

export interface CsvExportRequest {
  targets: TransformationTarget
  columns: FieldRef[]
  delimiter: ',' | ';'
}
export interface CsvExportView {
  id: string
  created_at: string
  expires_at: string
  documents: number
  columns: { field: FieldRef; data_type: string | null }[]
}
export type CsvDateFormat = 'iso' | 'dmy' | 'mdy'
export interface CsvIssue {
  code: string
  row: number | null
  document_id: number | null
  column: string | null
}
/** Either every row is usable and there is a preview, or nothing is staged. */
export interface CsvImportReport {
  rows: number
  changed: number
  unchanged: number
  ignored_columns: string[]
  issues: CsvIssue[]
  issue_count: number
  preview: CreatedPreview | null
}
/** `url` and the form are for Paperless administrators only. */
export interface AiSettingsView {
  editable: boolean
  source: 'none' | 'server' | 'saved'
  url: string | null
  model: string | null
  has_key: boolean
  daily_documents: number
  timeout: number
}
export interface AiSettingsInput {
  url: string
  /** Null keeps the saved key, an empty text removes it. */
  key: string | null
  model: string
  daily_documents: number
  timeout: number
}

export type OrganizationKind = 'document_type' | 'tag' | 'custom_field'
export type NewFieldType = 'string' | 'monetary' | 'date'
export interface OrganizationOverview {
  documents: number
  without_type: number
  tags_used_once: number
  close_names: number
}
export interface OrganizationSample {
  total: number
  items: { document_id: number; title: string | null; text: string; shortened: boolean; masked: number }[]
}
export interface OrganizationReading {
  document_id: number
  kind: string | null
  subject: string | null
  details: { name: string; format: 'text' | 'amount' | 'date' }[]
}
export interface PlanItem {
  kind: OrganizationKind
  name: string
  data_type: string | null
  existing_id: number | null
  documents: number
  seen_as: string[]
  kept: boolean
}
export interface OrganizationDraft {
  source: 'ai' | 'starter' | 'assistant'
  total: number
  read: number
  items: PlanItem[]
}
export interface OrganizationCreation {
  kind: OrganizationKind
  name: string
  status: 'created' | 'exists' | 'forbidden' | 'refused' | 'unknown'
}

export interface AssistantKey {
  id: number
  name: string
  reads_text: boolean
  created_at: string
  last_used_at: string | null
}
/** The only answer that holds the secret. */
export interface NewAssistantKey extends AssistantKey { secret: string }
export interface AssistantsView {
  allowed: boolean
  keys: AssistantKey[]
  calls: { id: number; key_name: string; tool: string; documents: number; succeeded: boolean; called_at: string }[]
}

export interface MissingName {
  kind: OrganizationKind
  name: string
  data_type: string | null
  existing_id: number | null
  documents: number
  examples: { document_id: number; title: string | null }[]
}

export interface FilingRequest {
  targets: TransformationTarget
  types: boolean
  tags: boolean
  field_ids: number[]
  replace: boolean
}
export interface FilingView {
  source: 'ai' | 'assistant'
  types: boolean
  tags: boolean
  field_ids: number[]
  replace: boolean
  waiting: number
  proposed: number
  unsure: number
  failed: number
  kept: number
}
export type FilingStatus = 'proposed' | 'unsure' | 'failed'
export interface FilingChoice {
  kept: boolean
  document_type: number | null
  tag_ids: number[]
  values: { field_id: number; value: string | number | boolean }[]
}
export interface FilingItem {
  document_id: number
  title: string | null
  status: FilingStatus
  error_code: string | null
  current: { document_type: number | null; tag_ids: number[] } | null
  proposal: {
    document_type: { id: number; evidence: string } | null
    tags: { id: number; evidence: string }[]
    fields: { field_id: number; value: string | number | boolean; evidence: string; doubtful?: boolean }[]
  }
  choice: FilingChoice
}
export interface FilingPageView { items: FilingItem[]; total: number; page_count: number }

export interface SuggestionStatus {
  enabled: boolean
  host: string | null
  model: string | null
  masking: boolean
  max_characters: number
  remaining_today: number
}
export interface SuggestionCandidate {
  document_id: number
  title: string | null
  field_ids: number[]
  /** Exactly what would be sent about this document. */
  text: string
  shortened: boolean
  masked: number
}
export interface SuggestionCandidates {
  total: number
  examined: number
  items: SuggestionCandidate[]
}
export interface Suggestion {
  field_id: number
  value: string | number | boolean | null
  evidence: string | null
  literal: boolean
  rejection: 'not_found' | 'no_evidence' | 'invalid_value' | 'mismatch' | null
}
export interface DocumentSuggestions {
  document_id: number
  revision: string
  items: Suggestion[]
}
export interface AcceptedDocument {
  document_id: number
  revision: string
  values: { field_id: number; value: string | number | boolean }[]
}
export interface RollbackCandidate {
  document_id: number
  title: string | null
  status: 'available' | 'restored' | 'in_progress' | 'manual_review'
}
export interface TargetView {
  excluded_operations?: Record<string, string>
  document_id: number
  position: number
  title: string | null
  status: TargetStatus
  error: string | null
  http_status: number | null
  attempts: number
  started_at: string | null
  finished_at: string | null
}
export interface OperationView {
  id: number
  rollback_of_operation_id: number | null
  document_id: number
  field_kind: string
  field_key: string
  status: string
  before: TransformationValue | null
  intended: TransformationValue | null
  written: TransformationValue | null
  rollback_candidate: boolean
  error: string | null
  http_status: number | null
  attempts: number
  started_at: string | null
  finished_at: string | null
}
export interface HistoryPage<T> { items: T[]; page: number; page_size: number; total: number; page_count: number }
export interface ScheduleRecurrence {
  timezone: string
  /** `trigger`: no calendar, only documents received at the secret address. */
  frequency: 'hourly' | 'daily' | 'weekly' | 'monthly' | 'trigger'
  hour: number
  minute: number
  weekday: number
  monthday: number
}

export interface RuleSchedule {
  autonomous: boolean
  id: number
  rule_id: number
  rule_revision: number
  approved_at: string
  enabled: boolean
  next_run_at: string | null
  trigger_created_at: string | null
  status: string
  notification: string | null
  recurrence: ScheduleRecurrence
}

export interface ScheduleRun {
  id: number
  scheduled_for: string
  started_at: string
  finished_at: string | null
  rule_revision: number
  status: string
  error_code: string | null
  document_id: number | null
  attempts: number
  retry_at: string | null
  job_id: number | null
}

export interface NotificationChoices {
  kind: 'json' | 'ntfy'
  on_finished: boolean
  on_failed: boolean
  on_approval: boolean
}

export interface NotificationState {
  available: boolean
  settings: (NotificationChoices & { host: string; last_sent_at: string | null; last_error: string | null }) | null
}

export type ScanKind = 'schema' | 'duplicates' | 'expectation'

/** Progress of a whole-scope read. `running` also means "paused, can be resumed". */
export interface Scan {
  id: string
  kind: ScanKind
  target_id: number
  status: 'running' | 'complete' | 'failed'
  matched: number | null
  evaluated: number
  error_code: string | null
  summary: { violations?: number[]; documents?: number; groups?: number }
  created_at: string
  updated_at: string
  expires_at: string
}

export interface ScanFinding {
  document_id: number
  title: string | null
  available: boolean
  rule: SchemaRuleResult
  related_document_ids: number[]
  related_count: number
}

export interface ScanFindingPage {
  rules: SchemaRule[]
  outdated: boolean
  items: ScanFinding[]
  page: number
  page_size: number
  total: number
  page_count: number
}

export interface CorrectionPlan {
  violations: number
  proposals: { operation: TransformationOperation; total: number; document_ids: number[] }[]
}

export type DuplicateCriterion = 'correspondent' | 'reference' | 'date' | 'amount' | 'title'
export type DuplicateDecision = 'duplicates' | 'not_duplicates'

export interface DuplicateSearch {
  query: DatasetQuery
  criteria: {
    combinations: DuplicateCriterion[][]
    reference_field: FieldRef | null
    amount_field: FieldRef | null
    date_field: FieldRef
  }
}

export interface DuplicateReview {
  state: 'open' | 'changed' | DuplicateDecision
  decision: DuplicateDecision | null
  reference_document_id: number | null
}

export interface DuplicateGroupPage {
  items: { key: string; size: number; oversized: boolean; titles: (string | null)[]
    review: DuplicateReview }[]
  page: number
  page_size: number
  total: number
  page_count: number
  counts: Partial<Record<DuplicateReview['state'], number>>
}

export interface DuplicateMember {
  document_id: number
  available: boolean
  title: string | null
  original_file_name: string | null
  correspondent: { id: number; name: string | null } | null
  document_type: { id: number; name: string | null } | null
  added: string | null
  values: Partial<Record<DuplicateCriterion, unknown>>
  identical_to: number[]
}

export interface DuplicateGroupDetail {
  key: string
  size: number
  members: DuplicateMember[]
  reasons: { combination: DuplicateCriterion[]; document_ids: number[] }[]
  review: DuplicateReview
  outdated: boolean
}

/** Something a copy has and the one to keep does not, or has otherwise. */
export interface DuplicateExtra {
  field_key: string
  value: TransformationValue
  kept: TransformationValue | null
  copyable: boolean
}

export interface DuplicatePlanMember {
  document_id: number
  title: string
  revision: string
  information: number
  /** Belongs to someone else. */
  shared: boolean
  extras: DuplicateExtra[]
}

export interface DuplicatePlan {
  keep: number
  reason: 'chosen' | 'most_complete' | 'most_recent'
  can_delete: boolean
  members: DuplicatePlanMember[]
}

interface ReviewedCopy { document_id: number; revision: string }
export interface DuplicateTrashRequest { keep: ReviewedCopy; trash: ReviewedCopy[]; copy_missing: boolean }

export type Frequency = 'monthly' | 'quarterly' | 'yearly'
export type GroupValue = string | number

export interface ExpectationInput {
  name: string
  definition: {
    applies_when: DatasetQuery
    frequency: Frequency
    start: string
    end: string | null
    period_field: FieldRef
    /** How a written "05/04/2026" is read. Null leaves it to check. */
    day_first: boolean | null
    grace_days: number
    timezone: string
    group_by: FieldRef | null
    expected_groups: GroupValue[]
  }
}

export interface PeriodReading { title: string; value: string; period: string | null }

/** How well one field gives the period of the latest documents. */
export interface PeriodField { field: FieldRef; read: number; unread: number; examples: PeriodReading[] }

export interface PeriodFields { sampled: number; fields: PeriodField[] }

export interface Expectation extends ExpectationInput { id: number }

export type CoverageState = 'covered' | 'missing' | 'upcoming' | 'excused' | 'undetermined'

export interface CoverageCell {
  period: string
  state: CoverageState
  count: number
  reason: string | null
}

export interface CoveragePage {
  scan: Scan
  outdated: boolean
  today: string
  periods: { key: string; start: string; end: string; due: string }[]
  rows: { index: number; value: GroupValue | null; label: string | null; undated: number
    cells: CoverageCell[] }[]
  totals: Record<CoverageState, number>
  ungrouped: number
  undated: number
  out_of_range: number
  other_groups: { value: GroupValue; label: string | null; count: number }[]
  page: number
  page_size: number
  page_count: number
}

export interface CoverageDocuments {
  items: { document_id: number; available: boolean; title: string | null; period_value: unknown }[]
  total: number
}
