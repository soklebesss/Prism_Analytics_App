export type SemanticColumnType = 'number' | 'date' | 'boolean' | 'category' | 'text';

export type DateGranularity = 'day' | 'week' | 'month' | 'quarter' | 'year';

export type NumberFormatHint = 'plain' | 'currency' | 'percent';

export type StorageFormat = 'sqlite' | 'parquet';

export type PiiType =
  | 'email'
  | 'phone'
  | 'ssn'
  | 'credit_card'
  | 'iban'
  | 'ip_address'
  | 'custom';

export interface ColumnProfile {
  name: string;
  storageName: string;
  type: SemanticColumnType;
  alias?: string;
  description?: string;
  isPii?: boolean;
  piiType?: PiiType;
  numberFormat?: NumberFormatHint;
  currencySymbol?: string;
  isLikelyId?: boolean;
  dateGranularity?: DateGranularity;
  nonNullCount: number;
  nullCount: number;
  distinctCount: number;
  min?: number | string | null;
  max?: number | string | null;
  mean?: number | null;
  median?: number | null;
  sum?: number | null;
  stdDev?: number | null;
  sampleValues: Array<string | number | boolean>;
  topValues?: Array<{ value: string; count: number }>;
}

export type SourceType = 'file' | 'url' | 'sql' | 'virtual';

export type SourceSubtype =
  | 'csv'
  | 'xlsx'
  | 'json'
  | 'parquet'
  | 'duckdb'
  | 'google_sheets'
  | 'rest_json'
  | 'csv_url'
  | 'parquet_url'
  | 'postgres'
  | 'mysql'
  | 'sqlite'
  | 'query_lab';

export interface FileSourceConfig {
  originalFileName: string;
  fileType: 'csv' | 'xlsx' | 'json' | 'parquet' | 'duckdb';
  sheetName?: string;
  tableName?: string;
  jsonPath?: string;
  delimiter?: string;
}

export type UrlPaginationMode = 'none' | 'offset' | 'page' | 'cursor';

export interface UrlPaginationConfig {
  mode: UrlPaginationMode;
  pageParam?: string;
  limitParam?: string;
  pageSize?: number;
  cursorPath?: string;
  maxPages?: number;
}

export interface UrlSourceConfig {
  url: string;
  resolvedUrl?: string;
  format: 'auto' | 'json' | 'csv' | 'parquet';
  isGoogleSheet?: boolean;
  jsonPath?: string;
  headers?: Record<string, string>;
  maxRows?: number;
  connectionId?: string;
  pagination?: UrlPaginationConfig;
}

export type SqlEngine = 'postgres' | 'mysql' | 'sqlite';

export interface SqlSourceConfig {
  engine: SqlEngine;
  connectionId?: string;
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  ssl?: boolean;
  sslRejectUnauthorized?: boolean;
  queryTimeoutMs?: number;
  sqlitePath?: string;
  uploadedSqliteFile?: string;
  mode: 'table' | 'query';
  schemaName?: string;
  tableName?: string;
  sqlQuery?: string;
  maxRows?: number;
}

export interface VirtualSqlSourceConfig {
  sql: string;
  savedQueryId?: string | null;
  maxRows?: number;
}

export type AnySourceConfig =
  | FileSourceConfig
  | UrlSourceConfig
  | SqlSourceConfig
  | VirtualSqlSourceConfig;

export interface SqlTableInfo {
  schema?: string;
  name: string;
  type: 'table' | 'view';
  estimatedRows?: number | null;
}

export interface DataPreviewResult {
  columns: string[];
  rows: Record<string, unknown>[];
  totalPreviewRows: number;
  detectedFormat?: string;
  resolvedUrl?: string;
  isGoogleSheet?: boolean;
  sheets?: string[];
  selectedSheet?: string;
  tables?: string[];
  selectedTable?: string;
  pagesFetched?: number;
}

export type ChartType =
  | 'bar'
  | 'horizontal_bar'
  | 'stacked_bar'
  | 'line'
  | 'area'
  | 'stacked_area'
  | 'pie'
  | 'donut'
  | 'scatter'
  | 'histogram'
  | 'heatmap'
  | 'funnel'
  | 'cohort'
  | 'kpi'
  | 'table';

export type AggregationType =
  | 'sum'
  | 'avg'
  | 'count'
  | 'count_distinct'
  | 'min'
  | 'max'
  | 'median'
  | 'p90'
  | 'p95'
  | 'p99'
  | 'stddev';

export type WindowTransformType =
  | 'none'
  | 'running_total'
  | 'moving_avg'
  | 'pct_of_total'
  | 'period_change'
  | 'period_pct_change';

export type KpiComparisonPeriod = 'none' | 'previous_period' | 'previous_year';

export type ColorPaletteId =
  | 'indigo'
  | 'ocean'
  | 'sunset'
  | 'forest'
  | 'vivid'
  | 'colorblind_safe'
  | 'okabe_ito';

export type FilterOperator =
  | 'in'
  | 'not_in'
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'between'
  | 'contains';

export interface FilterCondition {
  column: string;
  operator: FilterOperator;
  value: unknown;
}

export interface ChartConfig {
  chartType: ChartType;
  title: string;
  subtitle?: string;
  xColumn?: string;
  yColumn?: string;
  yColumns?: string[];
  seriesColumn?: string;
  sizeColumn?: string;
  aggregation: AggregationType;
  dateGranularity?: DateGranularity;
  binCount?: number;
  sortBy?: 'x_asc' | 'x_desc' | 'y_asc' | 'y_desc';
  limit?: number;
  colorPalette?: ColorPaletteId;
  showLabels?: boolean;
  showLegend?: boolean;
  smoothLine?: boolean;
  filters?: FilterCondition[];
  kpiSparklineDateColumn?: string;
  windowTransform?: WindowTransformType;
  movingAvgWindow?: number;
  comparisonPeriod?: KpiComparisonPeriod;
  funnelStages?: string[];
  cohortEntityColumn?: string;
  cohortMaxPeriods?: number;
  // Phase 8: Statistical Chart Overlays
  showTrendline?: boolean;
  showAnomalies?: boolean;
  forecastHorizon?: number;
}

export type SuggestionCategory =
  | 'kpi'
  | 'trend'
  | 'comparison'
  | 'composition'
  | 'distribution'
  | 'relationship';

export interface ChartSuggestion {
  id: string;
  score: number;
  category: SuggestionCategory;
  reason: string;
  config: ChartConfig;
}

export interface DatasetSummary {
  id: string;
  name: string;
  description: string | null;
  sourceType: SourceType;
  sourceSubtype: SourceSubtype;
  sourceSummary: string;
  storageFormat?: StorageFormat;
  rowCount: number;
  columnCount: number;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface ColumnMetadataOverride {
  alias?: string | null;
  description?: string | null;
  typeOverride?: SemanticColumnType | null;
  numberFormatOverride?: NumberFormatHint | null;
  currencySymbolOverride?: string | null;
  isPii?: boolean;
  piiType?: PiiType | null;
}

export interface DatasetDetail extends DatasetSummary {
  columns: ColumnProfile[];
  suggestions: ChartSuggestion[];
  sourceConfig: Record<string, unknown>;
  columnMetadata?: Record<string, ColumnMetadataOverride>;
}

export interface ChartQueryRequest {
  config: ChartConfig;
  filters?: FilterCondition[];
  parameters?: Record<string, number>;
  page?: number;
  pageSize?: number;
  tableSortBy?: string;
  tableSortDir?: 'asc' | 'desc';
}

export interface CategoricalSeriesData {
  name: string;
  values: Array<number | null>;
}

export interface ScatterPoint {
  x: number;
  y: number;
  size?: number | null;
  series?: string;
  label?: string;
}

export interface HistogramBin {
  start: number;
  end: number;
  label: string;
  count: number;
}

export interface HeatmapCell {
  x: string;
  y: string;
  value: number;
}

export interface KpiComparisonResult {
  mode: Exclude<KpiComparisonPeriod, 'none'>;
  currentPeriod: string;
  previousPeriod: string;
  currentValue: number;
  previousValue: number;
  delta: number;
  deltaPct: number | null;
}

export interface KpiResult {
  value: number | null;
  rowCount: number;
  aggregation: AggregationType;
  columnName?: string;
  numberFormat?: NumberFormatHint;
  currencySymbol?: string;
  sparkline?: Array<{ x: string; y: number }>;
  comparison?: KpiComparisonResult;
}

export interface FunnelStep {
  stage: string;
  value: number;
  conversionFromPrevPct: number;
  conversionFromFirstPct: number;
  dropOffPct: number;
}

export interface CohortRow {
  cohort: string;
  size: number;
  retentionPct: Array<number | null>;
  retentionCounts: Array<number | null>;
}

export interface CohortResult {
  cohorts: CohortRow[];
  maxPeriod: number;
  periodUnit: 'day' | 'week' | 'month';
}

export interface TableQueryResult {
  columns: ColumnProfile[];
  rows: Record<string, unknown>[];
  totalRows: number;
  page: number;
  pageSize: number;
}

export interface ChartQueryResult {
  chartType: ChartType;
  filteredRowCount: number;
  appliedFilterCount: number;
  categories?: string[];
  series?: CategoricalSeriesData[];
  pieData?: Array<{ name: string; value: number }>;
  scatterPoints?: ScatterPoint[];
  scatterSeriesNames?: string[];
  scatterTruncated?: boolean;
  histogramBins?: HistogramBin[];
  heatmapX?: string[];
  heatmapY?: string[];
  heatmapCells?: HeatmapCell[];
  funnelSteps?: FunnelStep[];
  cohortData?: CohortResult;
  kpi?: KpiResult;
  table?: TableQueryResult;
  yNumberFormat?: NumberFormatHint;
  yCurrencySymbol?: string;
  // Phase 8: Deterministic Statistical Chart Overlays
  trendline?: ChartTrendlineOverlay;
  anomalies?: ChartAnomalyMarker[];
  forecastOverlay?: ChartForecastOverlay;
}

export interface ColumnValuesResponse {
  column: string;
  type: SemanticColumnType;
  values?: Array<{ value: string; count: number }>;
  min?: number | string | null;
  max?: number | string | null;
}

export type DashboardFilterType = 'multiselect' | 'date_range' | 'number_range' | 'search';

export interface DashboardFilterDefinition {
  id: string;
  label: string;
  columnName: string;
  filterType: DashboardFilterType;
  targetDatasetIds?: string[];
}

export interface WidgetLayout {
  x: number;
  y: number;
  w: number;
  h: number;
  minW?: number;
  minH?: number;
}

export interface DashboardWidget {
  id: string;
  dashboardId: string;
  datasetId: string;
  title: string;
  subtitle: string | null;
  chartConfig: ChartConfig;
  layout: WidgetLayout;
  createdAt: string;
  updatedAt: string;
}

export interface DashboardSummary {
  id: string;
  name: string;
  description: string | null;
  widgetCount: number;
  filterCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface DashboardParameterDefinition {
  id: string;
  name: string;
  label: string;
  defaultValue: number;
  min: number;
  max: number;
  step: number;
  unit?: 'plain' | 'percent' | 'currency';
}

export interface DashboardDetail {
  id: string;
  name: string;
  description: string | null;
  globalFilters: DashboardFilterDefinition[];
  parameters?: DashboardParameterDefinition[];
  widgets: DashboardWidget[];
  createdAt: string;
  updatedAt: string;
}

export interface DatasetMetric {
  id: string;
  datasetId: string;
  name: string;
  label: string;
  expression: string;
  description: string | null;
  numberFormat: NumberFormatHint;
  currencySymbol: string | null;
  isAggregate: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DatasetMetricInput {
  name: string;
  label?: string;
  expression: string;
  description?: string | null;
  numberFormat?: NumberFormatHint;
  currencySymbol?: string | null;
}

// ---- AI Provider Settings & Dataset Curation Pipeline ----

export type AiMode = 'cloud' | 'local';

export type AiProviderId =
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'ollama'
  | 'lmstudio'
  | 'custom_openai';

export type AuditProviderId =
  | 'anthropic'
  | 'gemini'
  | 'openai'
  | 'ollama'
  | 'lmstudio'
  | 'custom'
  | 'recipe';

export interface AiProviderPreset {
  id: AiProviderId;
  label: string;
  mode: AiMode;
  requiresApiKey: boolean;
  defaultBaseUrl: string | null;
  defaultModel: string;
  suggestedModels: string[];
  suggestedModelLabels?: Record<string, string>;
  description: string;
}

export interface AiSettingsPublic {
  mode: AiMode;
  provider: AiProviderId;
  model: string;
  base_url: string | null;
  has_api_key: boolean;
  api_key_masked: string | null;
  provider_keys_masked?: Partial<Record<AiProviderId, string>>;
  privacy_mode_schema_only: boolean;
  max_retries: number;
  max_row_drop_pct: number;
  fallback_enabled?: boolean;
  fallback_mode?: AiMode | null;
  fallback_provider?: AiProviderId | null;
  fallback_model?: string | null;
  fallback_base_url?: string | null;
  max_tokens_per_job?: number | null;
  updated_at: string;
}

export interface AiSettingsResponse {
  settings: AiSettingsPublic;
  presets: AiProviderPreset[];
}

export interface AiSettingsUpdateInput {
  mode: AiMode;
  provider: AiProviderId;
  model: string;
  base_url?: string | null;
  api_key?: string | null;
  clear_api_key?: boolean;
  privacy_mode_schema_only: boolean;
  max_retries: number;
  max_row_drop_pct: number;
  fallback_enabled?: boolean;
  fallback_mode?: AiMode | null;
  fallback_provider?: AiProviderId | null;
  fallback_model?: string | null;
  fallback_base_url?: string | null;
  fallback_api_key?: string | null;
  max_tokens_per_job?: number | null;
}

export interface AiTestConnectionInput {
  mode?: AiMode;
  provider?: AiProviderId;
  model?: string;
  base_url?: string | null;
  api_key?: string | null;
}

export interface AiTestConnectionResult {
  ok: boolean;
  provider: AiProviderId;
  model: string;
  latency_ms: number;
  reply_preview?: string;
  error?: string;
}

export interface LocalModelInfo {
  id: string;
  name: string;
  size_bytes?: number | null;
  modified_at?: string | null;
}

export interface LocalModelsResponse {
  provider: AiProviderId;
  base_url: string;
  models: LocalModelInfo[];
}

export type CurationJobStatus =
  | 'pending'
  | 'profiling'
  | 'mapping'
  | 'planning'
  | 'executing'
  | 'verifying'
  | 'ingesting'
  | 'success'
  | 'warning'
  | 'failed'
  | 'cancelled';

export interface CurationAuditMetrics {
  raw_rows: number;
  clean_rows: number;
  rows_removed: number;
  nulls_fixed: number;
  type_casts: number;
  duration_ms: number;
}

export interface CurationSchemaDiffEntry {
  column: string;
  raw_type: string | null;
  clean_type: string | null;
}

export interface CurationControlTotalEntry {
  column: string;
  raw_sum: number | null;
  clean_sum: number | null;
  delta_pct: number | null;
}

export interface CurationAuditReport {
  job_id: string;
  dataset_id?: string | null;
  status: 'success' | 'failed' | 'warning';
  provider_used: AuditProviderId;
  model_used: string;
  attempts: number;
  files_processed: string[];
  output_files: string[];
  metrics: CurationAuditMetrics;
  warnings: string[];
  generated_script_path: string;
  privacy_mode_schema_only?: boolean;
  error_summary?: string | null;
  schema_diff?: CurationSchemaDiffEntry[];
  control_totals?: CurationControlTotalEntry[];
  created_at?: string;
}

export interface CurationJobSummary {
  job_id: string;
  dataset_id: string | null;
  status: CurationJobStatus;
  provider_used: AuditProviderId;
  model_used: string;
  attempts: number;
  files_processed: string[];
  output_files: string[];
  created_at: string;
  updated_at: string;
}

// ---- Phase 1: Workspace Settings, AI Usage Telemetry & Saved Connections Vault ----

export type DateFormatPreference = 'iso' | 'us' | 'eu';

export interface WorkspaceSettings {
  locale: string;
  defaultCurrency: string;
  compactNumbers: boolean;
  decimalPrecision: number;
  dateFormat: DateFormatPreference;
  timezone: string;
  fiscalYearStartMonth: number;
  defaultPalette: ColorPaletteId;
  defaultTopNLimit: number;
  defaultShowLabels: boolean;
  defaultShowGridlines: boolean;
  defaultSmoothLine: boolean;
  globalCurationRules: string;
  retentionDays: number;
  updatedAt: string;
}

export type WorkspaceSettingsUpdateInput = Partial<Omit<WorkspaceSettings, 'updatedAt'>>;

export interface StorageUsageReport {
  dataDir: string;
  totalBytes: number;
  sqliteDbBytes: number;
  curationRawBytes: number;
  curationCuratedBytes: number;
  curationScriptsBytes: number;
  uploadsBytes: number;
  curationJobCount: number;
  orphanedJobCount: number;
  orphanedJobBytes: number;
}

export interface StorageCleanupResult {
  deletedJobs: number;
  freedBytes: number;
  vacuumed: boolean;
}

export interface WorkspaceBackupWidget {
  datasetId: string;
  datasetName?: string;
  title: string;
  subtitle: string | null;
  chartConfig: ChartConfig;
  layout: WidgetLayout;
}

export interface WorkspaceBackupDashboard {
  name: string;
  description: string | null;
  globalFilters: DashboardFilterDefinition[];
  widgets: WorkspaceBackupWidget[];
}

export interface WorkspaceBackupBundle {
  version: 1;
  exportedAt: string;
  workspaceSettings: WorkspaceSettings;
  dashboards: WorkspaceBackupDashboard[];
}

export interface WorkspaceRestoreResult {
  settingsRestored: boolean;
  dashboardsImported: number;
  widgetsImported: number;
  widgetsSkipped: number;
}

export interface AiUsageLogEntry {
  id: string;
  job_id: string | null;
  operation: string;
  provider: AiProviderId;
  model: string;
  used_fallback: boolean;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
  latency_ms: number;
  status: 'success' | 'failed';
  error_summary: string | null;
  created_at: string;
}

export interface AiUsageSummary {
  total_calls: number;
  success_calls: number;
  failed_calls: number;
  fallback_calls: number;
  total_prompt_tokens: number;
  total_completion_tokens: number;
  total_tokens: number;
  total_estimated_cost_usd: number;
  avg_latency_ms: number;
  by_provider: Array<{
    provider: AiProviderId;
    calls: number;
    total_tokens: number;
    estimated_cost_usd: number;
  }>;
  recent: AiUsageLogEntry[];
}

export type SavedConnectionKind = 'postgres' | 'mysql' | 'sqlite' | 'rest_api';

export type RestAuthType = 'none' | 'bearer' | 'api_key' | 'basic';

export interface SavedConnectionConfig {
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  ssl?: boolean;
  sslRejectUnauthorized?: boolean;
  queryTimeoutMs?: number;
  sqlitePath?: string;
  baseUrl?: string;
  authType?: RestAuthType;
  bearerToken?: string;
  apiKeyHeader?: string;
  apiKeyValue?: string;
  basicUsername?: string;
  basicPassword?: string;
  headers?: Record<string, string>;
}

export interface SavedConnectionPublic {
  id: string;
  name: string;
  kind: SavedConnectionKind;
  description: string | null;
  summary: string;
  configMasked: Record<string, unknown>;
  hasSecrets: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SavedConnectionCreateInput {
  name: string;
  kind: SavedConnectionKind;
  description?: string | null;
  config: SavedConnectionConfig;
}

export interface SavedConnectionUpdateInput {
  name?: string;
  description?: string | null;
  config?: SavedConnectionConfig;
}

export interface SavedConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  detail: string;
}

// ---- Phase 2: Universal Export & Dashboard Blueprints ----

export type DatasetExportFormat = 'csv' | 'parquet' | 'xlsx' | 'json';

export interface DashboardBlueprintWidget {
  sourceDatasetId: string;
  sourceDatasetName?: string;
  requiredColumns: string[];
  title: string;
  subtitle: string | null;
  chartConfig: ChartConfig;
  layout: WidgetLayout;
}

export interface DashboardBlueprint {
  version: 1;
  exportedAt: string;
  name: string;
  description: string | null;
  globalFilters: DashboardFilterDefinition[];
  widgets: DashboardBlueprintWidget[];
}

export interface ImportBlueprintResult {
  dashboard: DashboardDetail;
  widgetsImported: number;
  widgetsSkipped: number;
  warnings: string[];
}

// ---- Phase 3: Data Dictionary, PII Scanner & On-Demand Quality Report ----

export interface DataQualityColumnReport {
  column: string;
  type: string;
  nullCount: number;
  nullPct: number;
  distinctCount: number;
  outlierCount: number;
  casingVariantCount: number;
  whitespaceIssueCount: number;
  isPii: boolean;
  piiType: PiiType | null;
  issues: string[];
}

export interface DataQualityJoinCandidate {
  targetDatasetId: string;
  targetDatasetName: string;
  sourceColumn: string;
  targetColumn: string;
  overlapRatio: number;
}

export interface DataQualityReport {
  datasetId: string;
  datasetName: string;
  storageFormat: StorageFormat;
  scannedAt: string;
  rowCount: number;
  columnCount: number;
  overallScore: number;
  exactDuplicateRows: number;
  duplicatePct: number;
  allNullRows: number;
  piiColumns: Array<{ column: string; piiType: PiiType }>;
  columns: DataQualityColumnReport[];
  candidateJoinKeys: DataQualityJoinCandidate[];
}

// ---- Phase 5: SQL / DuckDB Query Lab & Semantic Relationships ----

export interface QueryLabTableInfo {
  datasetId: string;
  datasetName: string;
  sqlName: string;
  storageFormat: StorageFormat;
  rowCount: number;
  columns: Array<{ name: string; type: SemanticColumnType; isPii?: boolean }>;
}

export interface QueryLabExecuteRequest {
  sql: string;
  limit?: number;
  timeoutMs?: number;
}

export interface QueryLabExecuteResult {
  columns: Array<{ name: string; type: string }>;
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
  durationMs: number;
  executedSql: string;
}

export interface SavedQuery {
  id: string;
  name: string;
  description: string | null;
  sql: string;
  createdAt: string;
  updatedAt: string;
}

export interface SavedQueryInput {
  name: string;
  description?: string | null;
  sql: string;
}

export type JoinType = 'inner' | 'left';

export interface DatasetRelationship {
  id: string;
  name: string | null;
  leftDatasetId: string;
  leftDatasetName?: string;
  leftSqlName?: string;
  leftColumn: string;
  rightDatasetId: string;
  rightDatasetName?: string;
  rightSqlName?: string;
  rightColumn: string;
  joinType: JoinType;
  createdAt: string;
  updatedAt: string;
}

export interface DatasetRelationshipInput {
  name?: string | null;
  leftDatasetId: string;
  leftColumn: string;
  rightDatasetId: string;
  rightColumn: string;
  joinType?: JoinType;
}

export interface RelationshipSuggestion {
  leftDatasetId: string;
  leftDatasetName: string;
  leftSqlName: string;
  leftColumn: string;
  rightDatasetId: string;
  rightDatasetName: string;
  rightSqlName: string;
  rightColumn: string;
  overlapRatio: number;
}

export interface QueryLabMaterializeResult {
  dataset: DatasetDetail;
  durationMs: number;
}

export interface QueryLabPinResult {
  dataset: DatasetDetail;
  dashboard: DashboardDetail;
  widget: DashboardWidget;
}

// ---- Phase 6: Async Curation Queue (SSE), Reusable Recipes & Multi-Source Curation ----

export type CurationProgressStage =
  | 'queued'
  | 'profiling'
  | 'mapping'
  | 'planning'
  | 'executing'
  | 'verifying'
  | 'ingesting'
  | 'done'
  | 'failed'
  | 'cancelled';

export interface CurationJobEvent {
  job_id: string;
  stage: CurationProgressStage;
  message: string;
  attempt?: number;
  max_attempts?: number;
  timestamp: string;
  audit_report?: CurationAuditReport;
  dataset_id?: string | null;
  error?: string | null;
}

export interface AsyncCurationStartResponse {
  job_id: string;
  status: CurationJobStatus;
  events_url: string;
}

export type RecipeCastType = 'int' | 'float' | 'string' | 'date' | 'boolean';

export type RecipeFilterOperator =
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'not_null'
  | 'contains';

export interface RecipePanderaRule {
  column: string;
  nullable?: boolean;
  min?: number;
  max?: number;
  unique?: boolean;
}

export type RecipeStep =
  | { type: 'rename'; mapping: Record<string, string> }
  | { type: 'trim_whitespace'; columns?: string[] }
  | { type: 'cast'; column: string; dtype: RecipeCastType }
  | {
      type: 'filter';
      column: string;
      operator: RecipeFilterOperator;
      value?: string | number | boolean | null;
    }
  | { type: 'deduplicate'; subset?: string[]; keep?: 'first' | 'last' }
  | { type: 'regex_replace'; column: string; pattern: string; replacement: string }
  | { type: 'calculated_col'; name: string; expression: string }
  | {
      type: 'join';
      rightFileIndex: number;
      leftOn: string;
      rightOn: string;
      how?: 'left' | 'inner';
    }
  | { type: 'pandera_rules'; rules: RecipePanderaRule[] };

export type RecipeKind = 'script' | 'steps';

export interface CurationRecipe {
  id: string;
  name: string;
  description: string | null;
  kind: RecipeKind;
  scriptCode: string;
  steps: RecipeStep[];
  autoHealOnDrift: boolean;
  version: number;
  sourceJobId: string | null;
  lastRunAt: string | null;
  runCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CurationRecipeInput {
  name: string;
  description?: string | null;
  kind?: RecipeKind;
  scriptCode?: string;
  steps?: RecipeStep[];
  fromJobId?: string;
  autoHealOnDrift?: boolean;
}

export interface CurationRecipeRunResult {
  audit_report: CurationAuditReport;
  dataset?: DatasetDetail;
  recipe: CurationRecipe;
  usedLlmAutoHeal: boolean;
  llmTokensUsed: number;
}

// ---- Phase 7: Dataset Versioning, Diff Engine, Scheduled Auto-Refresh & Alerting ----

export type VersionTrigger = 'initial' | 'refresh' | 'replace' | 'curation' | 'rollback';

export interface DatasetVersion {
  id: string;
  datasetId: string;
  versionNumber: number;
  trigger: VersionTrigger;
  note: string | null;
  rowCount: number;
  columnCount: number;
  columns: Array<{ name: string; type: SemanticColumnType }>;
  sizeBytes: number;
  createdAt: string;
}

export interface DatasetVersionColumnDiff {
  column: string;
  status: 'added' | 'removed' | 'type_changed' | 'unchanged';
  fromType: string | null;
  toType: string | null;
}

export interface DatasetVersionControlTotalShift {
  column: string;
  fromSum: number | null;
  toSum: number | null;
  delta: number | null;
  deltaPct: number | null;
  fromMean: number | null;
  toMean: number | null;
}

export interface DatasetVersionDiff {
  datasetId: string;
  fromVersion: DatasetVersion;
  toVersion: DatasetVersion;
  rowDelta: number;
  rowDeltaPct: number | null;
  addedColumns: string[];
  removedColumns: string[];
  typeChangedColumns: DatasetVersionColumnDiff[];
  columnDiffs: DatasetVersionColumnDiff[];
  controlTotalShifts: DatasetVersionControlTotalShift[];
}

export interface RefreshSchedule {
  id: string;
  name: string;
  datasetId: string;
  datasetName?: string;
  cronExpression: string;
  enabled: boolean;
  recipeId: string | null;
  recipeName?: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: 'success' | 'failed' | 'running' | null;
  lastError: string | null;
  runCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface RefreshScheduleInput {
  name: string;
  datasetId: string;
  cronExpression: string;
  enabled?: boolean;
  recipeId?: string | null;
}

export interface ScheduleRunLog {
  id: string;
  scheduleId: string;
  status: 'success' | 'failed';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  rowsAfter: number | null;
  recipeDatasetId: string | null;
  errorMessage: string | null;
}

export type AlertRuleType = 'kpi_threshold' | 'rolling_pct_change' | 'schema_drift';
export type AlertConditionOp = 'gt' | 'gte' | 'lt' | 'lte' | 'eq' | 'neq';
export type AlertChannelType = 'webhook_json' | 'webhook_slack' | 'webhook_discord' | 'smtp_email';

export interface AlertChannelConfigPublic {
  type: AlertChannelType;
  webhookUrlMasked?: string | null;
  hasWebhookUrl?: boolean;
  smtpHost?: string | null;
  smtpPort?: number | null;
  smtpSecure?: boolean;
  smtpUser?: string | null;
  hasSmtpPassword?: boolean;
  emailFrom?: string | null;
  emailTo?: string | null;
}

export interface AlertChannelConfigInput {
  type: AlertChannelType;
  webhookUrl?: string | null;
  smtpHost?: string | null;
  smtpPort?: number | null;
  smtpSecure?: boolean;
  smtpUser?: string | null;
  smtpPassword?: string | null;
  emailFrom?: string | null;
  emailTo?: string | null;
}

export interface AlertRule {
  id: string;
  name: string;
  datasetId: string;
  datasetName?: string;
  ruleType: AlertRuleType;
  enabled: boolean;
  metricColumn: string | null;
  aggregation: AggregationType;
  operator: AlertConditionOp;
  threshold: number;
  dateColumn: string | null;
  dateGranularity: DateGranularity;
  baselineWindow: number;
  cooldownMinutes: number;
  channel: AlertChannelConfigPublic;
  lastEvaluatedAt: string | null;
  lastTriggeredAt: string | null;
  lastValue: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface AlertRuleInput {
  name: string;
  datasetId: string;
  ruleType: AlertRuleType;
  enabled?: boolean;
  metricColumn?: string | null;
  aggregation?: AggregationType;
  operator?: AlertConditionOp;
  threshold?: number;
  dateColumn?: string | null;
  dateGranularity?: DateGranularity;
  baselineWindow?: number;
  cooldownMinutes?: number;
  channel: AlertChannelConfigInput;
}

export interface AlertEvent {
  id: string;
  ruleId: string;
  ruleName?: string;
  datasetId: string;
  severity: 'warning' | 'critical';
  status: 'triggered' | 'delivered' | 'delivery_failed' | 'suppressed_cooldown';
  observedValue: number | null;
  thresholdValue: number | null;
  message: string;
  deliveryError: string | null;
  createdAt: string;
}

export interface AlertEvaluationResult {
  rule: AlertRule;
  triggered: boolean;
  observedValue: number | null;
  event?: AlertEvent | null;
}

// ---- Phase 8: Diagnostic & Predictive Analytics Suite ----

export type ForecastMethod =
  | 'holt_winters_additive'
  | 'holt_linear'
  | 'seasonal_naive'
  | 'naive';

export interface ChartTrendlineOverlay {
  kind: 'category' | 'scatter';
  slope: number;
  intercept: number;
  rSquared: number;
  equation: string;
  values?: Array<number | null>;
  scatterLine?: Array<[number, number]>;
}

export interface ChartAnomalyMarker {
  index: number;
  period: string;
  value: number;
  zScore: number | null;
  severity: 'moderate' | 'high';
  direction: 'spike' | 'drop';
  method: 'zscore' | 'iqr' | 'both';
}

export interface ChartForecastOverlay {
  method: ForecastMethod;
  periods: string[];
  values: number[];
  lower80: number[];
  upper80: number[];
  lower95: number[];
  upper95: number[];
}

export interface ForecastRequest {
  dateColumn: string;
  valueColumn?: string;
  aggregation?: AggregationType;
  dateGranularity?: DateGranularity;
  horizon?: number;
  seasonalPeriod?: number | null;
  filters?: FilterCondition[];
}

export interface ForecastHistoryPoint {
  period: string;
  value: number;
  fitted: number;
}

export interface ForecastFuturePoint {
  period: string;
  value: number;
  lower80: number;
  upper80: number;
  lower95: number;
  upper95: number;
}

export interface ForecastResult {
  datasetId: string;
  dateColumn: string;
  valueColumn: string;
  aggregation: AggregationType;
  dateGranularity: DateGranularity;
  method: ForecastMethod;
  seasonalPeriod: number | null;
  alpha: number;
  beta: number | null;
  gamma: number | null;
  mape: number | null;
  rmse: number;
  residualStd: number;
  historyCount: number;
  horizon: number;
  history: ForecastHistoryPoint[];
  forecast: ForecastFuturePoint[];
  summary: string;
}

export interface KeyDriversRequest {
  metricColumn?: string;
  aggregation?: 'sum' | 'count' | 'avg';
  dateColumn?: string;
  baselinePeriod?: string;
  comparisonPeriod?: string;
  dateGranularity?: DateGranularity;
  segmentColumn?: string;
  baselineSegment?: string;
  comparisonSegment?: string;
  dimensionColumns?: string[];
  topN?: number;
  filters?: FilterCondition[];
}

export interface DriverContributor {
  value: string;
  baselineValue: number;
  comparisonValue: number;
  delta: number;
  shareOfChangePct: number | null;
  baselineSharePct: number;
  comparisonSharePct: number;
  pctChange: number | null;
  direction: 'positive' | 'negative' | 'neutral';
}

export interface DimensionDriverBreakdown {
  dimension: string;
  totalExplainedDelta: number;
  contributors: DriverContributor[];
  otherDelta: number;
  topPositive: DriverContributor | null;
  topNegative: DriverContributor | null;
}

export interface KeyDriversResult {
  datasetId: string;
  metricColumn: string;
  aggregation: 'sum' | 'count' | 'avg';
  comparisonMode: 'period' | 'segment';
  splitColumn: string;
  baselineLabel: string;
  comparisonLabel: string;
  availableValues: string[];
  baselineTotal: number;
  comparisonTotal: number;
  totalDelta: number;
  totalDeltaPct: number | null;
  dimensions: DimensionDriverBreakdown[];
  summary: string;
}

export type CorrelationMethod = 'pearson' | 'spearman';

export interface CorrelationRequest {
  columns?: string[];
  method?: CorrelationMethod;
  xColumn?: string;
  yColumn?: string;
  filters?: FilterCondition[];
}

export interface LinearRegressionResult {
  xColumn: string;
  yColumn: string;
  n: number;
  slope: number;
  intercept: number;
  rSquared: number;
  pearsonR: number;
  spearmanRho: number | null;
  pValueApprox: number | null;
  equation: string;
  minX: number;
  maxX: number;
  linePoints: Array<[number, number]>;
  samplePoints: Array<[number, number]>;
}

export interface CorrelationPair {
  colA: string;
  colB: string;
  r: number;
  absR: number;
  strength: 'very_strong' | 'strong' | 'moderate' | 'weak';
  direction: 'positive' | 'negative' | 'none';
  n: number;
}

export interface CorrelationMatrixResult {
  datasetId: string;
  method: CorrelationMethod;
  columns: string[];
  matrix: Array<Array<number | null>>;
  sampleCounts: Array<Array<number>>;
  topPairs: CorrelationPair[];
  regression: LinearRegressionResult | null;
}

export interface AnomalyDetectionRequest {
  dateColumn: string;
  valueColumn?: string;
  aggregation?: AggregationType;
  dateGranularity?: DateGranularity;
  windowSize?: number;
  zThreshold?: number;
  iqrMultiplier?: number;
  filters?: FilterCondition[];
}

export interface AnomalySeriesPoint {
  index: number;
  period: string;
  value: number;
  rollingMean: number | null;
  rollingStd: number | null;
  zScore: number | null;
  iqrLower: number;
  iqrUpper: number;
  isAnomaly: boolean;
  method: 'none' | 'zscore' | 'iqr' | 'both';
  severity: 'normal' | 'moderate' | 'high';
  direction: 'normal' | 'spike' | 'drop';
  severityScore: number;
}

export interface AnomalyDetectionResult {
  datasetId: string;
  dateColumn: string;
  valueColumn: string;
  aggregation: AggregationType;
  dateGranularity: DateGranularity;
  windowSize: number;
  zThreshold: number;
  iqrMultiplier: number;
  totalPoints: number;
  anomalyCount: number;
  q1: number;
  q3: number;
  iqr: number;
  iqrLower: number;
  iqrUpper: number;
  points: AnomalySeriesPoint[];
  anomalies: AnomalySeriesPoint[];
  summary: string;
}

// ---- Phase 9: "Ask Your Data" Copilot & Automated Executive Briefings ----

export interface AskDataRequest {
  question: string;
  datasetIds?: string[];
  maxRows?: number;
  privacyMode?: boolean;
}

export interface AskDataResponse {
  question: string;
  sql: string;
  explanation: string;
  keyTakeaway: string;
  attempts: number;
  providerUsed: AiProviderId;
  modelUsed: string;
  usedFallback: boolean;
  privacyModeApplied: boolean;
  tablesUsed: string[];
  columns: Array<{ name: string; type: string }>;
  rows: Record<string, unknown>[];
  totalReturned: number;
  truncated: boolean;
  durationMs: number;
  chartConfig: ChartConfig;
  chartResult: ChartQueryResult | null;
}

export interface BriefingFactItem {
  widgetId: string;
  widgetTitle: string;
  datasetId: string;
  datasetName: string;
  chartType: ChartType;
  filteredRowCount: number;
  kpiValue?: number | null;
  comparisonDelta?: number | null;
  comparisonDeltaPct?: number | null;
  comparisonPeriodLabel?: string | null;
  topItems?: Array<{ label: string; value: number }>;
  trendStart?: { period: string; value: number } | null;
  trendEnd?: { period: string; value: number } | null;
  trendDeltaPct?: number | null;
  anomalyCount?: number;
  notableAnomalies?: Array<{
    period: string;
    value: number;
    direction: 'spike' | 'drop';
    zScore: number | null;
  }>;
}

export interface BriefingSection {
  heading: string;
  bullets: string[];
  citedWidgetIds: string[];
}

export interface DashboardBriefing {
  id: string;
  dashboardId: string;
  dashboardName?: string;
  title: string;
  executiveSummary: string;
  sections: BriefingSection[];
  markdown: string;
  factsPacket: BriefingFactItem[];
  providerUsed: AiProviderId;
  modelUsed: string;
  usedFallback: boolean;
  deliveryStatus: 'none' | 'delivered' | 'failed';
  deliveryError: string | null;
  createdAt: string;
}

export interface GenerateBriefingRequest {
  focusPrompt?: string;
  includeAnomalies?: boolean;
  deliverToChannel?: AlertChannelConfigInput | null;
}

export interface BriefingSchedule {
  id: string;
  name: string;
  dashboardId: string;
  dashboardName?: string;
  cronExpression: string;
  enabled: boolean;
  focusPrompt: string | null;
  includeAnomalies: boolean;
  channel: AlertChannelConfigPublic;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: 'success' | 'failed' | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BriefingScheduleInput {
  name: string;
  dashboardId: string;
  cronExpression: string;
  enabled?: boolean;
  focusPrompt?: string | null;
  includeAnomalies?: boolean;
  channel: AlertChannelConfigInput;
}

// ---- Phase 10: Programmatic Push API v1 & Personal API Tokens ----

export type ApiTokenScope = 'read' | 'write' | 'curate' | 'admin';

export interface ApiTokenPublic {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: ApiTokenScope[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface CreateApiTokenInput {
  name: string;
  scopes: ApiTokenScope[];
  expiresInDays?: number | null;
}

export interface CreateApiTokenResult {
  token: ApiTokenPublic;
  rawToken: string;
}

export type DatasetPushMode = 'replace' | 'append';

export interface DatasetPushResult {
  dataset: DatasetDetail;
  mode: DatasetPushMode;
  rowsPushed: number;
  totalRows: number;
}
