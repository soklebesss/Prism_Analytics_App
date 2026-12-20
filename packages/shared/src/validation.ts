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
]);

export const dateGranularitySchema = z.enum(['day', 'week', 'month', 'quarter', 'year']);

export const colorPaletteSchema = z.enum(['indigo', 'ocean', 'sunset', 'forest', 'vivid']);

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
});

export const chartQueryRequestSchema = z.object({
  config: chartConfigSchema,
  filters: z.array(filterConditionSchema).optional(),
  page: z.number().int().min(1).optional(),
  pageSize: z.number().int().min(1).max(200).optional(),
  tableSortBy: z.string().optional(),
  tableSortDir: z.enum(['asc', 'desc']).optional(),
});

export const urlPreviewRequestSchema = z.object({
  url: httpUrlSchema,
  format: z.enum(['auto', 'json', 'csv']).default('auto'),
  jsonPath: z.string().trim().optional(),
  headers: z.record(z.string(), z.string()).optional(),
});

export const urlConnectRequestSchema = urlPreviewRequestSchema.extend({
  name: z.string().trim().min(1, 'Dataset name is required').max(150),
  description: z.string().trim().max(500).optional(),
  maxRows: z.number().int().min(1).max(200000).default(50000),
});

export const sqlEngineSchema = z.enum(['postgres', 'mysql', 'sqlite']);

export const sqlConnectionBaseSchema = z.object({
  engine: sqlEngineSchema,
  connectionString: z.string().trim().optional(),
  host: z.string().trim().optional(),
  port: z.coerce.number().int().min(1).max(65535).optional(),
  database: z.string().trim().optional(),
  user: z.string().trim().optional(),
  password: z.string().optional(),
  ssl: z.boolean().optional(),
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

export const updateDashboardSchema = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  globalFilters: z.array(dashboardFilterDefinitionSchema).optional(),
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
