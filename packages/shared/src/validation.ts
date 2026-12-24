import { z } from 'zod';

const httpUrlSchema = z
  .string()
  .trim()
  .min(1, 'URL is required')
  .refine((val) => {
    try {
      const parsed = new URL(val);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'URL must start with http:// or https://');

export const chartTypeSchema = z.enum([
  'bar',
  'horizontal_bar',
  'stacked_bar',
  'line',
  'area',
  'stacked_area',
  'pie',
  'donut',
  'scatter',
  'histogram',
  'heatmap',
  'funnel',
  'cohort',
  'kpi',
  'table',
]);

export const aggregationTypeSchema = z.enum([
  'sum',
  'avg',
  'count',
  'count_distinct',
  'min',
  'max',
  'median',
  'p90',
  'p95',
  'p99',
  'stddev',
]);

export const windowTransformSchema = z.enum([
  'none',
  'running_total',
  'moving_avg',
  'pct_of_total',
  'period_change',
  'period_pct_change',
]);

export const kpiComparisonPeriodSchema = z.enum(['none', 'previous_period', 'previous_year']);

export const dateGranularitySchema = z.enum(['day', 'week', 'month', 'quarter', 'year']);

export const colorPaletteSchema = z.enum([
  'indigo',
  'ocean',
  'sunset',
  'forest',
  'vivid',
  'colorblind_safe',
  'okabe_ito',
]);

export const filterOperatorSchema = z.enum([
  'in',
  'not_in',
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'between',
  'contains',
]);

export const filterConditionSchema = z.object({
  column: z.string().min(1),
  operator: filterOperatorSchema,
  value: z.unknown(),
});

export const chartConfigSchema = z.object({
  chartType: chartTypeSchema,
  title: z.string().trim().min(1).max(200),
  subtitle: z.string().trim().max(300).optional(),
  xColumn: z.string().min(1).optional(),
  yColumn: z.string().min(1).optional(),
  yColumns: z.array(z.string().min(1)).optional(),
  seriesColumn: z.string().min(1).optional(),
  sizeColumn: z.string().min(1).optional(),
  aggregation: aggregationTypeSchema.default('sum'),
  dateGranularity: dateGranularitySchema.optional(),
  binCount: z.number().int().min(3).max(50).optional(),
  sortBy: z.enum(['x_asc', 'x_desc', 'y_asc', 'y_desc']).optional(),
  limit: z.number().int().min(1).max(500).optional(),
  colorPalette: colorPaletteSchema.optional(),
  showLabels: z.boolean().optional(),
  showLegend: z.boolean().optional(),
  smoothLine: z.boolean().optional(),
  filters: z.array(filterConditionSchema).optional(),
  kpiSparklineDateColumn: z.string().min(1).optional(),
  windowTransform: windowTransformSchema.optional(),
  movingAvgWindow: z.coerce.number().int().min(2).max(30).optional(),
  comparisonPeriod: kpiComparisonPeriodSchema.optional(),
  funnelStages: z.array(z.string().min(1)).max(30).optional(),
  cohortEntityColumn: z.string().min(1).optional(),
  cohortMaxPeriods: z.coerce.number().int().min(2).max(24).optional(),
  showTrendline: z.boolean().optional(),
  showAnomalies: z.boolean().optional(),
  forecastHorizon: z.coerce.number().int().min(0).max(60).optional(),
});

export const chartQueryRequestSchema = z.object({
  config: chartConfigSchema,
  filters: z.array(filterConditionSchema).optional(),
  parameters: z.record(z.string().min(1), z.coerce.number().finite()).optional(),
  page: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(1).max(200).optional(),
  tableSortBy: z.string().optional(),
  tableSortDir: z.enum(['asc', 'desc']).optional(),
});

const dataSourceUrlSchema = z
  .string()
  .trim()
  .min(1, 'URL is required')
  .refine((val) => {
    try {
      const parsed = new URL(val);
      return (
        parsed.protocol === 'http:' ||
        parsed.protocol === 'https:' ||
        parsed.protocol === 's3:' ||
        parsed.protocol === 'gs:' ||
        parsed.protocol === 'r2:'
      );
    } catch {
      return false;
    }
  }, 'URL must start with http://, https://, s3://, gs://, or r2://');

export const urlPaginationSchema = z.object({
  mode: z.enum(['none', 'offset', 'page', 'cursor']).default('none'),
  pageParam: z.string().trim().min(1).max(60).optional(),
  limitParam: z.string().trim().min(1).max(60).optional(),
  pageSize: z.coerce.number().int().min(1).max(10_000).optional(),
  cursorPath: z.string().trim().max(200).optional(),
  maxPages: z.coerce.number().int().min(1).max(100).default(10),
});

export const urlPreviewRequestSchema = z.object({
  url: dataSourceUrlSchema,
  format: z.enum(['auto', 'json', 'csv', 'parquet']).default('auto'),
  jsonPath: z.string().trim().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  connectionId: z.string().trim().min(1).optional(),
  pagination: urlPaginationSchema.optional(),
});

export const urlConnectRequestSchema = urlPreviewRequestSchema.extend({
  name: z.string().trim().min(1, 'Dataset name is required').max(150),
  description: z.string().trim().max(500).optional(),
  maxRows: z.number().int().min(1).max(200000).default(50000),
});

export const sqlEngineSchema = z.enum(['postgres', 'mysql', 'sqlite']);

export const sqlConnectionBaseSchema = z.object({
  engine: sqlEngineSchema,
  connectionId: z.string().trim().min(1).optional(),
  connectionString: z.string().trim().optional(),
  host: z.string().trim().optional(),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  database: z.string().trim().optional(),
  user: z.string().trim().optional(),
  password: z.string().optional(),
  ssl: z.boolean().optional(),
  sslRejectUnauthorized: z.boolean().optional(),
  queryTimeoutMs: z.coerce.number().int().min(1000).max(120000).optional(),
  sqlitePath: z.string().trim().optional(),
  uploadedSqliteFile: z.string().trim().optional(),
});

export const sqlPreviewRequestSchema = sqlConnectionBaseSchema.extend({
  mode: z.enum(['table', 'query']),
  schemaName: z.string().trim().optional(),
  tableName: z.string().trim().optional(),
  sqlQuery: z.string().trim().optional(),
});

export const sqlConnectRequestSchema = sqlPreviewRequestSchema.extend({
  name: z.string().trim().min(1, 'Dataset name is required').max(150),
  description: z.string().trim().max(500).optional(),
  maxRows: z.number().int().min(1).max(200000).default(50000),
});

export const updateDatasetSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  description: z.string().trim().max(500).nullable().optional(),
});

export const dashboardFilterDefinitionSchema = z.object({
  id: z.string().min(1),
  label: z.string().trim().min(1).max(100),
  columnName: z.string().min(1),
  filterType: z.enum(['multiselect', 'date_range', 'number_range', 'search']),
  targetDatasetIds: z.array(z.string().min(1)).optional(),
});

export const widgetLayoutSchema = z.object({
  x: z.number().int().min(0),
  y: z.number().int().min(0),
  w: z.number().int().min(1).max(12),
  h: z.number().int().min(1).max(30),
  minW: z.number().int().min(1).max(12).optional(),
  minH: z.number().int().min(1).max(20).optional(),
});

export const createDashboardSchema = z.object({
  name: z.string().trim().min(1, 'Dashboard name is required').max(150),
  description: z.string().trim().max(500).optional(),
  fromDatasetId: z.string().min(1).optional(),
});

export const dashboardParameterDefinitionSchema = z.object({
  id: z.string().min(1),
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, 'Parameter name must be a valid identifier (e.g. price_lift)'),
  label: z.string().trim().min(1).max(100),
  defaultValue: z.coerce.number().finite(),
  min: z.coerce.number().finite(),
  max: z.coerce.number().finite(),
  step: z.coerce.number().positive(),
  unit: z.enum(['plain', 'percent', 'currency']).optional(),
});

export const updateDashboardSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  globalFilters: z.array(dashboardFilterDefinitionSchema).optional(),
  parameters: z.array(dashboardParameterDefinitionSchema).optional(),
});

export const createWidgetSchema = z.object({
  datasetId: z.string().min(1),
  title: z.string().trim().min(1).max(200),
  subtitle: z.string().trim().max(300).nullable().optional(),
  chartConfig: chartConfigSchema,
  layout: widgetLayoutSchema.optional(),
});

export const updateWidgetSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  subtitle: z.string().trim().max(300).nullable().optional(),
  chartConfig: chartConfigSchema.optional(),
  layout: widgetLayoutSchema.optional(),
});

export const updateDashboardLayoutSchema = z.object({
  layouts: z.array(
    z.object({
      widgetId: z.string().min(1),
      layout: widgetLayoutSchema,
    }),
  ),
});

// ---- AI Provider Settings & Curation Validation ----

const optionalHttpUrlSchema = z
  .string()
  .trim()
  .optional()
  .nullable()
  .transform((v) => (v && v.length > 0 ? v : null))
  .refine((val) => {
    if (val === null) return true;
    try {
      const parsed = new URL(val);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Base URL must start with http:// or https://');

export const aiModeSchema = z.enum(['cloud', 'local']);

export const aiProviderIdSchema = z.enum([
  'openai',
  'anthropic',
  'gemini',
  'ollama',
  'lmstudio',
  'custom_openai',
]);

export const aiSettingsUpdateSchema = z.object({
  mode: aiModeSchema,
  provider: aiProviderIdSchema,
  model: z.string().trim().min(1, 'Model ID is required').max(200),
  base_url: optionalHttpUrlSchema,
  api_key: z.string().max(500).optional().nullable(),
  clear_api_key: z.boolean().optional(),
  privacy_mode_schema_only: z.boolean().default(false),
  max_retries: z.coerce.number().int().min(1).max(5).default(3),
  max_row_drop_pct: z.coerce.number().min(0).max(100).default(20.0),
  fallback_enabled: z.boolean().optional(),
  fallback_mode: aiModeSchema.optional().nullable(),
  fallback_provider: aiProviderIdSchema.optional().nullable(),
  fallback_model: z.string().trim().max(200).optional().nullable(),
  fallback_base_url: optionalHttpUrlSchema,
  fallback_api_key: z.string().max(500).optional().nullable(),
  max_tokens_per_job: z.coerce.number().int().min(1000).max(2_000_000).optional().nullable(),
});

export const aiTestConnectionSchema = z.object({
  mode: aiModeSchema.optional(),
  provider: aiProviderIdSchema.optional(),
  model: z.string().trim().min(1).max(200).optional(),
  base_url: optionalHttpUrlSchema,
  api_key: z.string().max(500).optional().nullable(),
});

export const fetchLocalModelsSchema = z.object({
  provider: z.enum(['ollama', 'lmstudio', 'custom_openai']).default('ollama'),
  base_url: optionalHttpUrlSchema,
  api_key: z.string().max(500).optional().nullable(),
});

// ---- Phase 1: Workspace Settings, Storage & Saved Connections Vault ----

export const dateFormatPreferenceSchema = z.enum(['iso', 'us', 'eu']);

export const workspaceSettingsUpdateSchema = z.object({
  locale: z.string().trim().min(2).max(20).optional(),
  defaultCurrency: z.string().trim().min(1).max(8).optional(),
  compactNumbers: z.boolean().optional(),
  decimalPrecision: z.coerce.number().int().min(0).max(4).optional(),
  dateFormat: dateFormatPreferenceSchema.optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  fiscalYearStartMonth: z.coerce.number().int().min(1).max(12).optional(),
  defaultPalette: colorPaletteSchema.optional(),
  defaultTopNLimit: z.coerce.number().int().min(5).max(100).optional(),
  defaultShowLabels: z.boolean().optional(),
  defaultShowGridlines: z.boolean().optional(),
  defaultSmoothLine: z.boolean().optional(),
  globalCurationRules: z.string().max(4000).optional(),
  retentionDays: z.coerce.number().int().min(0).max(3650).optional(),
});

export const storageCleanupSchema = z.object({
  purgeOrphanedJobs: z.boolean().default(true),
  purgeOlderThanDays: z.coerce.number().int().min(1).max(3650).optional(),
  vacuum: z.boolean().default(true),
});

export const workspaceBackupBundleSchema = z.object({
  version: z.literal(1),
  exportedAt: z.string().optional(),
  workspaceSettings: workspaceSettingsUpdateSchema.optional(),
  dashboards: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(150),
        description: z.string().trim().max(500).nullable().optional(),
        globalFilters: z.array(dashboardFilterDefinitionSchema).default([]),
        widgets: z
          .array(
            z.object({
              datasetId: z.string().min(1),
              datasetName: z.string().optional(),
              title: z.string().trim().min(1).max(200),
              subtitle: z.string().trim().max(300).nullable().optional(),
              chartConfig: chartConfigSchema,
              layout: widgetLayoutSchema,
            }),
          )
          .default([]),
      }),
    )
    .default([]),
});

export const savedConnectionKindSchema = z.enum(['postgres', 'mysql', 'sqlite', 'rest_api']);
export const restAuthTypeSchema = z.enum(['none', 'bearer', 'api_key', 'basic']);

export const savedConnectionConfigSchema = z.object({
  connectionString: z.string().trim().max(2000).optional(),
  host: z.string().trim().max(255).optional(),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  database: z.string().trim().max(255).optional(),
  user: z.string().trim().max(255).optional(),
  password: z.string().max(500).optional(),
  ssl: z.boolean().optional(),
  sqlitePath: z.string().trim().max(1000).optional(),
  baseUrl: optionalHttpUrlSchema.transform((v) => v ?? undefined),
  authType: restAuthTypeSchema.optional(),
  bearerToken: z.string().max(2000).optional(),
  apiKeyHeader: z.string().trim().max(120).optional(),
  apiKeyValue: z.string().max(2000).optional(),
  basicUsername: z.string().trim().max(255).optional(),
  basicPassword: z.string().max(500).optional(),
  headers: z.record(z.string(), z.string()).optional(),
});

export const savedConnectionCreateSchema = z.object({
  name: z.string().trim().min(1, 'Connection name is required').max(120),
  kind: savedConnectionKindSchema,
  description: z.string().trim().max(400).nullable().optional(),
  config: savedConnectionConfigSchema,
});

export const savedConnectionUpdateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(400).nullable().optional(),
  config: savedConnectionConfigSchema.optional(),
});

// ---- Phase 2: Export & Dashboard Blueprint Validation ----

export const datasetExportFormatSchema = z.enum(['csv', 'parquet', 'xlsx', 'json']);

export const dashboardBlueprintWidgetSchema = z.object({
  sourceDatasetId: z.string().min(1),
  sourceDatasetName: z.string().optional(),
  requiredColumns: z.array(z.string()).default([]),
  title: z.string().trim().min(1).max(200),
  subtitle: z.string().trim().max(300).nullable().optional(),
  chartConfig: chartConfigSchema,
  layout: widgetLayoutSchema,
});

export const dashboardBlueprintSchema = z.object({
  version: z.literal(1),
  exportedAt: z.string().optional(),
  name: z.string().trim().min(1).max(150),
  description: z.string().trim().max(500).nullable().optional(),
  globalFilters: z.array(dashboardFilterDefinitionSchema).default([]),
  widgets: z.array(dashboardBlueprintWidgetSchema).default([]),
});

export const importBlueprintRequestSchema = z.object({
  blueprint: dashboardBlueprintSchema,
  name: z.string().trim().min(1).max(150).optional(),
  targetDatasetId: z.string().min(1).optional(),
  datasetIdMap: z.record(z.string(), z.string().min(1)).optional(),
});

// ---- Phase 3: Data Dictionary, Schema Overrides & PII Tagging ----

export const semanticColumnTypeSchema = z.enum([
  'number',
  'date',
  'boolean',
  'category',
  'text',
]);

export const numberFormatHintSchema = z.enum(['plain', 'currency', 'percent']);

export const piiTypeSchema = z.enum([
  'email',
  'phone',
  'ssn',
  'credit_card',
  'iban',
  'ip_address',
  'custom',
]);

export const columnMetadataOverrideSchema = z.object({
  alias: z.string().trim().max(120).nullable().optional(),
  description: z.string().trim().max(500).nullable().optional(),
  typeOverride: semanticColumnTypeSchema.nullable().optional(),
  numberFormatOverride: numberFormatHintSchema.nullable().optional(),
  currencySymbolOverride: z.string().trim().max(8).nullable().optional(),
  isPii: z.boolean().optional(),
  piiType: piiTypeSchema.nullable().optional(),
});

export const datasetColumnMetadataUpdateSchema = z.object({
  columns: z.record(z.string().min(1), columnMetadataOverrideSchema),
});

// ---- Phase 4: Calculated Metrics Validation ----

export const datasetMetricCreateSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Metric name is required')
    .max(80)
    .regex(/^[a-zA-Z_][a-zA-Z0-9_\s-]*$/, 'Metric name must start with a letter or underscore'),
  label: z.string().trim().min(1).max(120).optional(),
  expression: z.string().trim().min(1, 'Formula expression is required').max(600),
  description: z.string().trim().max(400).nullable().optional(),
  numberFormat: numberFormatHintSchema.default('plain'),
  currencySymbol: z.string().trim().max(8).nullable().optional(),
});

export const datasetMetricUpdateSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-zA-Z_][a-zA-Z0-9_\s-]*$/)
    .optional(),
  label: z.string().trim().min(1).max(120).optional(),
  expression: z.string().trim().min(1).max(600).optional(),
  description: z.string().trim().max(400).nullable().optional(),
  numberFormat: numberFormatHintSchema.optional(),
  currencySymbol: z.string().trim().max(8).nullable().optional(),
});

// ---- Phase 5: SQL / DuckDB Query Lab & Semantic Relationships ----

export const queryLabExecuteSchema = z.object({
  sql: z.string().trim().min(1, 'SQL query is required').max(30_000),
  limit: z.number().int().min(1).max(5000).optional(),
  timeoutMs: z.number().int().min(1000).max(60_000).optional(),
});

export const savedQueryCreateSchema = z.object({
  name: z.string().trim().min(1, 'Query name is required').max(140),
  description: z.string().trim().max(500).nullable().optional(),
  sql: z.string().trim().min(1, 'SQL query is required').max(30_000),
});

export const savedQueryUpdateSchema = z.object({
  name: z.string().trim().min(1).max(140).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  sql: z.string().trim().min(1).max(30_000).optional(),
});

export const queryLabMaterializeSchema = z.object({
  name: z.string().trim().min(1, 'Dataset name is required').max(150),
  description: z.string().trim().max(500).nullable().optional(),
  sql: z.string().trim().min(1, 'SQL query is required').max(30_000),
  savedQueryId: z.string().trim().min(1).nullable().optional(),
  maxRows: z.number().int().min(1).max(500_000).optional(),
});

export const queryLabPinSchema = z.object({
  name: z.string().trim().min(1, 'Virtual dataset name is required').max(150),
  sql: z.string().trim().min(1, 'SQL query is required').max(30_000),
  dashboardId: z.string().trim().min(1).optional(),
  newDashboardName: z.string().trim().min(1).max(150).optional(),
  widgetTitle: z.string().trim().min(1).max(160).optional(),
  chartConfig: chartConfigSchema.optional(),
});

export const relationshipCreateSchema = z.object({
  name: z.string().trim().max(140).nullable().optional(),
  leftDatasetId: z.string().trim().min(1, 'Left dataset is required'),
  leftColumn: z.string().trim().min(1, 'Left join column is required'),
  rightDatasetId: z.string().trim().min(1, 'Right dataset is required'),
  rightColumn: z.string().trim().min(1, 'Right join column is required'),
  joinType: z.enum(['inner', 'left']).default('left'),
});

export const generateJoinSqlSchema = z.object({
  relationshipIds: z.array(z.string().trim().min(1)).min(1).max(10),
});

// ---- Phase 6: Curation Recipes & Multi-Source Curation ----

export const recipePanderaRuleSchema = z.object({
  column: z.string().trim().min(1),
  nullable: z.boolean().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  unique: z.boolean().optional(),
});

export const recipeStepSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('rename'),
    mapping: z.record(z.string().min(1), z.string().min(1)),
  }),
  z.object({
    type: z.literal('trim_whitespace'),
    columns: z.array(z.string().min(1)).optional(),
  }),
  z.object({
    type: z.literal('cast'),
    column: z.string().trim().min(1),
    dtype: z.enum(['int', 'float', 'string', 'date', 'boolean']),
  }),
  z.object({
    type: z.literal('filter'),
    column: z.string().trim().min(1),
    operator: z.enum(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'not_null', 'contains']),
    value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
  }),
  z.object({
    type: z.literal('deduplicate'),
    subset: z.array(z.string().min(1)).optional(),
    keep: z.enum(['first', 'last']).optional(),
  }),
  z.object({
    type: z.literal('regex_replace'),
    column: z.string().trim().min(1),
    pattern: z.string().min(1),
    replacement: z.string(),
  }),
  z.object({
    type: z.literal('calculated_col'),
    name: z.string().trim().min(1).max(100),
    expression: z.string().trim().min(1).max(400),
  }),
  z.object({
    type: z.literal('join'),
    rightFileIndex: z.number().int().min(1).max(9),
    leftOn: z.string().trim().min(1),
    rightOn: z.string().trim().min(1),
    how: z.enum(['left', 'inner']).optional(),
  }),
  z.object({
    type: z.literal('pandera_rules'),
    rules: z.array(recipePanderaRuleSchema).min(1),
  }),
]);

export const curationRecipeCreateSchema = z.object({
  name: z.string().trim().min(1, 'Recipe name is required').max(140),
  description: z.string().trim().max(500).nullable().optional(),
  kind: z.enum(['script', 'steps']).optional(),
  scriptCode: z.string().max(100_000).optional(),
  steps: z.array(recipeStepSchema).max(50).optional(),
  fromJobId: z.string().trim().min(1).optional(),
  autoHealOnDrift: z.boolean().default(false),
});

export const curationRecipeUpdateSchema = z.object({
  name: z.string().trim().min(1).max(140).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  scriptCode: z.string().max(100_000).optional(),
  steps: z.array(recipeStepSchema).max(50).optional(),
  autoHealOnDrift: z.boolean().optional(),
});

export const curateFromDatasetSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  userInstructions: z.string().trim().max(2000).optional(),
  privacyMode: z.boolean().optional(),
  recipeId: z.string().trim().min(1).optional(),
  async: z.boolean().optional(),
});

// ---- Phase 7: Schedules & Alert Rules Validation ----

export const refreshScheduleCreateSchema = z.object({
  name: z.string().trim().min(1, 'Schedule name is required').max(140),
  datasetId: z.string().trim().min(1, 'Dataset ID is required'),
  cronExpression: z.string().trim().min(5, 'Cron expression is required').max(100),
  enabled: z.boolean().default(true),
  recipeId: z.string().trim().min(1).nullable().optional(),
});

export const refreshScheduleUpdateSchema = z.object({
  name: z.string().trim().min(1).max(140).optional(),
  cronExpression: z.string().trim().min(5).max(100).optional(),
  enabled: z.boolean().optional(),
  recipeId: z.string().trim().min(1).nullable().optional(),
});

export const alertChannelConfigSchema = z.object({
  type: z.enum(['webhook_json', 'webhook_slack', 'webhook_discord', 'smtp_email']),
  webhookUrl: z.string().trim().max(2000).nullable().optional(),
  smtpHost: z.string().trim().max(255).nullable().optional(),
  smtpPort: z.number().int().min(1).max(65535).nullable().optional(),
  smtpSecure: z.boolean().optional(),
  smtpUser: z.string().trim().max(255).nullable().optional(),
  smtpPassword: z.string().max(500).nullable().optional(),
  emailFrom: z.string().trim().max(255).nullable().optional(),
  emailTo: z.string().trim().max(500).nullable().optional(),
});

export const alertRuleCreateSchema = z.object({
  name: z.string().trim().min(1, 'Alert name is required').max(140),
  datasetId: z.string().trim().min(1, 'Dataset ID is required'),
  ruleType: z.enum(['kpi_threshold', 'rolling_pct_change', 'schema_drift']),
  enabled: z.boolean().default(true),
  metricColumn: z.string().trim().min(1).nullable().optional(),
  aggregation: aggregationTypeSchema.default('sum'),
  operator: z.enum(['gt', 'gte', 'lt', 'lte', 'eq', 'neq']).default('gt'),
  threshold: z.number().finite().default(0),
  dateColumn: z.string().trim().min(1).nullable().optional(),
  dateGranularity: dateGranularitySchema.default('day'),
  baselineWindow: z.number().int().min(1).max(30).default(3),
  cooldownMinutes: z.number().int().min(0).max(10_080).default(60),
  channel: alertChannelConfigSchema,
});

export const alertRuleUpdateSchema = z.object({
  name: z.string().trim().min(1).max(140).optional(),
  enabled: z.boolean().optional(),
  metricColumn: z.string().trim().min(1).nullable().optional(),
  aggregation: aggregationTypeSchema.optional(),
  operator: z.enum(['gt', 'gte', 'lt', 'lte', 'eq', 'neq']).optional(),
  threshold: z.number().finite().optional(),
  dateColumn: z.string().trim().min(1).nullable().optional(),
  dateGranularity: dateGranularitySchema.optional(),
  baselineWindow: z.number().int().min(1).max(30).optional(),
  cooldownMinutes: z.number().int().min(0).max(10_080).optional(),
  channel: alertChannelConfigSchema.optional(),
});

// ---- Phase 8: Diagnostic & Predictive Analytics Validation ----

export const forecastRequestSchema = z.object({
  dateColumn: z.string().trim().min(1, 'Date column is required'),
  valueColumn: z.string().trim().min(1).optional(),
  aggregation: aggregationTypeSchema.default('sum'),
  dateGranularity: dateGranularitySchema.default('month'),
  horizon: z.coerce.number().int().min(1).max(60).default(6),
  seasonalPeriod: z.coerce.number().int().min(2).max(52).nullable().optional(),
  filters: z.array(filterConditionSchema).optional(),
});

export const keyDriversRequestSchema = z.object({
  metricColumn: z.string().trim().min(1).optional(),
  aggregation: z.enum(['sum', 'count', 'avg']).default('sum'),
  dateColumn: z.string().trim().min(1).optional(),
  baselinePeriod: z.string().trim().min(1).optional(),
  comparisonPeriod: z.string().trim().min(1).optional(),
  dateGranularity: dateGranularitySchema.default('month'),
  segmentColumn: z.string().trim().min(1).optional(),
  baselineSegment: z.string().trim().min(1).optional(),
  comparisonSegment: z.string().trim().min(1).optional(),
  dimensionColumns: z.array(z.string().trim().min(1)).max(15).optional(),
  topN: z.coerce.number().int().min(2).max(30).default(10),
  filters: z.array(filterConditionSchema).optional(),
});

export const correlationRequestSchema = z.object({
  columns: z.array(z.string().trim().min(1)).max(25).optional(),
  method: z.enum(['pearson', 'spearman']).default('pearson'),
  xColumn: z.string().trim().min(1).optional(),
  yColumn: z.string().trim().min(1).optional(),
  filters: z.array(filterConditionSchema).optional(),
});

export const anomalyDetectionRequestSchema = z.object({
  dateColumn: z.string().trim().min(1, 'Date column is required'),
  valueColumn: z.string().trim().min(1).optional(),
  aggregation: aggregationTypeSchema.default('sum'),
  dateGranularity: dateGranularitySchema.default('day'),
  windowSize: z.coerce.number().int().min(3).max(60).default(7),
  zThreshold: z.coerce.number().min(1.2).max(6.0).default(2.5),
  iqrMultiplier: z.coerce.number().min(0.8).max(4.5).default(1.5),
  filters: z.array(filterConditionSchema).optional(),
});

// ---- Phase 9: Ask Your Data Copilot & Executive Briefings Validation ----

export const askDataRequestSchema = z.object({
  question: z.string().trim().min(2, 'Please enter a question about your data').max(2000),
  datasetIds: z.array(z.string().trim().min(1)).max(25).optional(),
  maxRows: z.coerce.number().int().min(1).max(2000).default(500),
  privacyMode: z.boolean().optional(),
});

export const generateBriefingRequestSchema = z.object({
  focusPrompt: z.string().trim().max(1000).optional(),
  includeAnomalies: z.boolean().default(true),
  deliverToChannel: alertChannelConfigSchema.nullable().optional(),
});

export const briefingScheduleCreateSchema = z.object({
  name: z.string().trim().min(1, 'Schedule name is required').max(140),
  dashboardId: z.string().trim().min(1, 'Dashboard ID is required'),
  cronExpression: z.string().trim().min(5, 'Cron expression is required').max(100),
  enabled: z.boolean().default(true),
  focusPrompt: z.string().trim().max(1000).nullable().optional(),
  includeAnomalies: z.boolean().default(true),
  channel: alertChannelConfigSchema,
});

// ---- Phase 10: Personal API Tokens & Programmatic Push API v1 ----

export const apiTokenScopeSchema = z.enum(['read', 'write', 'curate', 'admin']);

export const createApiTokenSchema = z.object({
  name: z.string().trim().min(1, 'Token name is required').max(120),
  scopes: z.array(apiTokenScopeSchema).min(1, 'Select at least one scope').max(4),
  expiresInDays: z.coerce.number().int().min(1).max(3650).nullable().optional(),
});

export const datasetPushJsonSchema = z.object({
  mode: z.enum(['replace', 'append']).default('replace'),
  rows: z.array(z.record(z.string(), z.unknown())).min(1, 'Provide at least 1 row to push'),
});
