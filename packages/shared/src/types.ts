export type SemanticColumnType = 'number' | 'date' | 'boolean' | 'category' | 'text';

export type DateGranularity = 'day' | 'week' | 'month' | 'quarter' | 'year';

export type NumberFormatHint = 'plain' | 'currency' | 'percent';

export interface ColumnProfile {
  name: string;
  storageName: string;
  type: SemanticColumnType;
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

export type SourceType = 'file' | 'url' | 'sql';

export type SourceSubtype =
  | 'csv'
  | 'xlsx'
  | 'json'
  | 'google_sheets'
  | 'rest_json'
  | 'csv_url'
  | 'postgres'
  | 'mysql'
  | 'sqlite';

export interface FileSourceConfig {
  originalFileName: string;
  fileType: 'csv' | 'xlsx' | 'json';
  sheetName?: string;
  jsonPath?: string;
  delimiter?: string;
}

export interface UrlSourceConfig {
  url: string;
  resolvedUrl?: string;
  format: 'auto' | 'json' | 'csv';
  isGoogleSheet?: boolean;
  jsonPath?: string;
  headers?: Record<string, string>;
  maxRows?: number;
}

export type SqlEngine = 'postgres' | 'mysql' | 'sqlite';

export interface SqlSourceConfig {
  engine: SqlEngine;
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  ssl?: boolean;
  sqlitePath?: string;
  uploadedSqliteFile?: string;
  mode: 'table' | 'query';
  schemaName?: string;
  tableName?: string;
  sqlQuery?: string;
  maxRows?: number;
}

export type AnySourceConfig = FileSourceConfig | UrlSourceConfig | SqlSourceConfig;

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
  | 'kpi'
  | 'table';

export type AggregationType = 'sum' | 'avg' | 'count' | 'count_distinct' | 'min' | 'max';

export type ColorPaletteId = 'indigo' | 'ocean' | 'sunset' | 'forest' | 'vivid';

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
  rowCount: number;
  columnCount: number;
  lastSyncedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface DatasetDetail extends DatasetSummary {
  columns: ColumnProfile[];
  suggestions: ChartSuggestion[];
  sourceConfig: Record<string, unknown>;
}

export interface ChartQueryRequest {
  config: ChartConfig;
  filters?: FilterCondition[];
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

export interface KpiResult {
  value: number | null;
  rowCount: number;
  aggregation: AggregationType;
  columnName?: string;
  numberFormat?: NumberFormatHint;
  currencySymbol?: string;
  sparkline?: Array<{ x: string; y: number }>;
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
  kpi?: KpiResult;
  table?: TableQueryResult;
  yNumberFormat?: NumberFormatHint;
  yCurrencySymbol?: string;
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

export interface DashboardDetail {
  id: string;
  name: string;
  description: string | null;
  globalFilters: DashboardFilterDefinition[];
  widgets: DashboardWidget[];
  createdAt: string;
  updatedAt: string;
}
