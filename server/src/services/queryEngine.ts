import type { SQLInputValue } from 'node:sqlite';
import type {
  AggregationType,
  CategoricalSeriesData,
  ChartConfig,
  ChartQueryRequest,
  ChartQueryResult,
  ColumnProfile,
  ColumnValuesResponse,
  DatasetMetric,
  DateGranularity,
  FilterCondition,
  HeatmapCell,
  HistogramBin,
  NumberFormatHint,
  ScatterPoint,
  TableQueryResult,
} from '@prism/shared';
import type { AppDatabase } from '../db/database.js';
import { MetricsRepository } from '../db/metricsRepository.js';
import {
  assertSafeStorageColumn,
  assertSafeTableName,
  type StoredDatasetRecord,
} from '../db/repository.js';
import { LruCache, type LruCacheStats } from '../utils/lruCache.js';
import { maskPiiValueTs } from '../utils/piiMask.js';
import {
  applyWindowTransform,
  computeCohortRetention,
  computeExtendedAgg,
  computeFunnelSteps,
  computeKpiComparison,
  isExtendedNumericAgg,
} from './biTransforms.js';
import { getSharedDuckDbWorker } from './duckdbBridge.js';
import { compileFormula, type CompiledFormula } from './formulaCompiler.js';

const chartQueryCache = new LruCache<string, ChartQueryResult>(250);

export function clearChartQueryCache(): void {
  chartQueryCache.clear();
}

export function getChartQueryCacheStats(): LruCacheStats {
  return chartQueryCache.stats();
}

export class QueryValidationError extends Error {
  public readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'QueryValidationError';
  }
}

function buildColumnMap(columns: ColumnProfile[]): Map<string, ColumnProfile> {
  return new Map(columns.map((c) => [c.name, c]));
}

function resolveColumn(
  colMap: Map<string, ColumnProfile>,
  name: string | undefined,
  requiredLabel?: string,
): ColumnProfile | null {
  if (!name) {
    if (requiredLabel) {
      throw new QueryValidationError(`Missing required column: ${requiredLabel}.`);
    }
    return null;
  }
  const found = colMap.get(name);
  if (!found) {
    if (requiredLabel) {
      throw new QueryValidationError(`Column "${name}" does not exist in this dataset.`);
    }
    return null;
  }
  return found;
}

function dateBucketExpr(storageCol: string, granularity: DateGranularity): string {
  const col = `"${assertSafeStorageColumn(storageCol)}"`;
  switch (granularity) {
    case 'day':
      return `substr(${col}, 1, 10)`;
    case 'week':
      return `strftime('%Y-W%W', ${col})`;
    case 'month':
      return `substr(${col}, 1, 7)`;
    case 'quarter':
      return `(strftime('%Y', ${col}) || '-Q' || ((CAST(strftime('%m', ${col}) AS INTEGER) + 2) / 3))`;
    case 'year':
      return `substr(${col}, 1, 4)`;
  }
}

interface CompiledMetricEntry {
  metric: DatasetMetric;
  compiled: CompiledFormula;
}

interface ResolvedMeasure {
  col: ColumnProfile | null;
  metric: CompiledMetricEntry | null;
  label: string;
  numberFormat?: NumberFormatHint;
  currencySymbol?: string;
}

function loadCompiledMetrics(
  appDb: AppDatabase,
  dataset: StoredDatasetRecord,
  parameters: Record<string, number> = {},
): {
  metricMap: Map<string, CompiledMetricEntry>;
  signature: string;
} {
  const metrics = new MetricsRepository(appDb).listByDataset(dataset.id);
  const metricMap = new Map<string, CompiledMetricEntry>();
  const sigParts: string[] = [];

  for (const m of metrics) {
    sigParts.push(`${m.id}:${m.name}:${m.updatedAt}:${m.expression}`);
    try {
      const compiled = compileFormula(m.expression, dataset.columns, parameters);
      metricMap.set(m.name, { metric: m, compiled });
    } catch {
      // Skip stale metric if schema changed after refresh
    }
  }
  return { metricMap, signature: sigParts.join('|') };
}

function resolveMeasure(
  colMap: Map<string, ColumnProfile>,
  metricMap: Map<string, CompiledMetricEntry>,
  name: string | undefined,
  requiredLabel?: string,
): ResolvedMeasure {
  if (!name) {
    if (requiredLabel) {
      throw new QueryValidationError(`Missing required column: ${requiredLabel}.`);
    }
    return { col: null, metric: null, label: 'Count', numberFormat: 'plain' };
  }
  const met = metricMap.get(name);
  if (met) {
    return {
      col: null,
      metric: met,
      label: met.metric.label || met.metric.name,
      numberFormat: met.metric.numberFormat,
      currencySymbol: met.metric.currencySymbol ?? undefined,
    };
  }
  const col = resolveColumn(colMap, name, requiredLabel);
  return {
    col,
    metric: null,
    label: col ? col.name : 'Count',
    numberFormat: col?.numberFormat,
    currencySymbol: col?.currencySymbol,
  };
}

function needsJsExtendedAgg(agg: AggregationType, measure: ResolvedMeasure): boolean {
  if (!isExtendedNumericAgg(agg)) return false;
  if (measure.metric) return !measure.metric.compiled.isAggregate;
  return Boolean(measure.col && measure.col.type === 'number');
}

function getRowNumericExpr(measure: ResolvedMeasure): string {
  if (measure.metric) return `(${measure.metric.compiled.sqliteSql})`;
  if (measure.col) return `CAST("${assertSafeStorageColumn(measure.col.storageName)}" AS REAL)`;
  return '1';
}

function measureFormatMeta(agg: AggregationType, measure: ResolvedMeasure): {
  numberFormat?: NumberFormatHint;
  currencySymbol?: string;
} {
  const isCountOnly = (agg === 'count' || agg === 'count_distinct') && !measure.metric;
  return {
    numberFormat: isCountOnly ? 'plain' : measure.numberFormat,
    currencySymbol: isCountOnly ? undefined : measure.currencySymbol,
  };
}

function buildMeasureAggregateExpr(agg: AggregationType, measure: ResolvedMeasure): string {
  if (measure.metric) {
    if (measure.metric.compiled.isAggregate) {
      return measure.metric.compiled.sqliteSql;
    }
    const expr = `(${measure.metric.compiled.sqliteSql})`;
    switch (agg) {
      case 'count':
        return `COUNT(${expr})`;
      case 'count_distinct':
        return `COUNT(DISTINCT ${expr})`;
      case 'sum':
        return `SUM(${expr})`;
      case 'avg':
        return `AVG(${expr})`;
      case 'min':
        return `MIN(${expr})`;
      case 'max':
        return `MAX(${expr})`;
      default:
        return `SUM(${expr})`;
    }
  }
  const yCol = measure.col;
  if (!yCol) {
    return 'COUNT(*)';
  }
  const quoted = `"${assertSafeStorageColumn(yCol.storageName)}"`;
  const isNumeric = yCol.type === 'number';

  switch (agg) {
    case 'count':
      return `COUNT(${quoted})`;
    case 'count_distinct':
      return `COUNT(DISTINCT ${quoted})`;
    case 'sum':
      return isNumeric ? `SUM(${quoted})` : `COUNT(${quoted})`;
    case 'avg':
      return isNumeric ? `AVG(${quoted})` : `COUNT(${quoted})`;
    case 'min':
      return `MIN(${quoted})`;
    case 'max':
      return `MAX(${quoted})`;
    default:
      // Non-numeric columns with extended numeric aggs fall back to COUNT
      return `COUNT(${quoted})`;
  }
}

function toSqlValue(val: unknown, col: ColumnProfile): SQLInputValue {
  if (val === null || val === undefined) return null;
  if (col.type === 'number') {
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
  }
  if (col.type === 'boolean') {
    return String(val).toLowerCase() === 'true' ? 'true' : 'false';
  }
  return String(val);
}

interface BuiltWhere {
  clause: string;
  params: SQLInputValue[];
  appliedCount: number;
}

function buildWhereClause(
  colMap: Map<string, ColumnProfile>,
  widgetFilters: FilterCondition[] = [],
  externalFilters: FilterCondition[] = [],
): BuiltWhere {
  const clauses: string[] = [];
  const params: SQLInputValue[] = [];
  let appliedCount = 0;

  const processFilter = (filter: FilterCondition, strict: boolean) => {
    const col = colMap.get(filter.column);
    if (!col) {
      if (strict) {
        throw new QueryValidationError(`Filter column "${filter.column}" not found in dataset.`);
      }
      // External/global filter for a column not present in this dataset: skip gracefully
      return;
    }

    const colIdent = `"${assertSafeStorageColumn(col.storageName)}"`;
    const op = filter.operator;
    const raw = filter.value;

    if (op === 'in' || op === 'not_in') {
      if (!Array.isArray(raw) || raw.length === 0) return;
      const converted = raw.map((v) => toSqlValue(v, col)).filter((v) => v !== null);
      if (converted.length === 0) return;
      const placeholders = converted.map(() => '?').join(', ');
      clauses.push(`${colIdent} ${op === 'in' ? 'IN' : 'NOT IN'} (${placeholders})`);
      params.push(...converted);
      appliedCount++;
      return;
    }

    if (op === 'between') {
      if (!Array.isArray(raw) || raw.length !== 2) return;
      const [rawStart, rawEnd] = raw;
      const hasStart = rawStart !== null && rawStart !== undefined && rawStart !== '';
      const hasEnd = rawEnd !== null && rawEnd !== undefined && rawEnd !== '';
      if (!hasStart && !hasEnd) return;

      if (hasStart && hasEnd) {
        const startVal = toSqlValue(rawStart, col);
        let endVal = toSqlValue(rawEnd, col);
        // Make date end-bound inclusive for timestamps on that date
        if (col.type === 'date' && typeof endVal === 'string' && endVal.length === 10) {
          endVal = `${endVal}T23:59:59.999Z`;
        }
        clauses.push(`${colIdent} >= ? AND ${colIdent} <= ?`);
        params.push(startVal, endVal);
        appliedCount++;
      } else if (hasStart) {
        clauses.push(`${colIdent} >= ?`);
        params.push(toSqlValue(rawStart, col));
        appliedCount++;
      } else if (hasEnd) {
        let endVal = toSqlValue(rawEnd, col);
        if (col.type === 'date' && typeof endVal === 'string' && endVal.length === 10) {
          endVal = `${endVal}T23:59:59.999Z`;
        }
        clauses.push(`${colIdent} <= ?`);
        params.push(endVal);
        appliedCount++;
      }
      return;
    }

    if (op === 'contains') {
      const term = String(raw ?? '').trim();
      if (!term) return;
      clauses.push(`LOWER(CAST(${colIdent} AS TEXT)) LIKE ?`);
      params.push(`%${term.toLowerCase()}%`);
      appliedCount++;
      return;
    }

    if (raw === null || raw === undefined || raw === '') return;

    const sqlVal = toSqlValue(raw, col);
    if (sqlVal === null) return;

    const opMap: Record<'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte', string> = {
      eq: '=',
      neq: '!=',
      gt: '>',
      gte: '>=',
      lt: '<',
      lte: '<=',
    };
    const sqlOp = opMap[op];
    if (sqlOp) {
      let bound = sqlVal;
      if (op === 'lte' && col.type === 'date' && typeof bound === 'string' && bound.length === 10) {
        bound = `${bound}T23:59:59.999Z`;
      }
      clauses.push(`${colIdent} ${sqlOp} ?`);
      params.push(bound);
      appliedCount++;
    }
  };

  for (const f of widgetFilters) processFilter(f, true);
  for (const f of externalFilters) processFilter(f, false);

  return {
    clause: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '',
    params,
    appliedCount,
  };
}

function appendCondition(where: BuiltWhere, extra: string): string {
  return where.clause ? `${where.clause} AND (${extra})` : `WHERE ${extra}`;
}

function roundNum(v: unknown): number {
  const n = Number(v ?? 0);
  if (!Number.isFinite(n)) return 0;
  return Number(n.toFixed(4));
}

function formatBinEdge(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${(v / 1_000).toFixed(1)}K`;
  if (Number.isInteger(v)) return String(v);
  return v.toFixed(abs < 10 ? 2 : 1);
}

export function getDatasetRows(
  appDb: AppDatabase,
  dataset: StoredDatasetRecord,
  options: {
    page?: number;
    pageSize?: number;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
    search?: string;
    filters?: FilterCondition[];
    maskPii?: boolean;
  } = {},
): TableQueryResult {
  const safeTable = assertSafeTableName(dataset.tableName);
  const colMap = buildColumnMap(dataset.columns);
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.min(200, Math.max(1, options.pageSize ?? 50));
  const offset = (page - 1) * pageSize;

  const where = buildWhereClause(colMap, [], options.filters ?? []);
  const params = [...where.params];
  let whereSql = where.clause;

  const searchTerm = options.search?.trim();
  if (searchTerm) {
    const searchClauses = dataset.columns.map(
      (c) => `LOWER(CAST("${assertSafeStorageColumn(c.storageName)}" AS TEXT)) LIKE ?`,
    );
    const searchCond = `(${searchClauses.join(' OR ')})`;
    whereSql = whereSql ? `${whereSql} AND ${searchCond}` : `WHERE ${searchCond}`;
    for (let i = 0; i < dataset.columns.length; i++) {
      params.push(`%${searchTerm.toLowerCase()}%`);
    }
  }

  const countRow = appDb.db
    .prepare(`SELECT COUNT(*) AS cnt FROM "${safeTable}" ${whereSql}`)
    .get(...params) as { cnt: number };
  const totalRows = Number(countRow?.cnt ?? 0);

  let orderSql = 'ORDER BY "_row_id" ASC';
  if (options.sortBy && colMap.has(options.sortBy)) {
    const sortCol = colMap.get(options.sortBy)!;
    const dir = options.sortDir === 'desc' ? 'DESC' : 'ASC';
    orderSql = `ORDER BY "${assertSafeStorageColumn(sortCol.storageName)}" ${dir} NULLS LAST`;
  }

  const selectCols = dataset.columns
    .map((c) => `"${assertSafeStorageColumn(c.storageName)}"`)
    .join(', ');

  const rawRows = appDb.db
    .prepare(`SELECT ${selectCols} FROM "${safeTable}" ${whereSql} ${orderSql} LIMIT ? OFFSET ?`)
    .all(...params, pageSize, offset) as Record<string, unknown>[];

  const shouldMaskPii = options.maskPii !== false;
  const mappedRows = rawRows.map((raw) => {
    const out: Record<string, unknown> = {};
    for (const c of dataset.columns) {
      const val = raw[c.storageName] ?? null;
      out[c.name] =
        shouldMaskPii && c.isPii && val !== null ? maskPiiValueTs(val, c.piiType) : val;
    }
    return out;
  });

  return {
    columns: dataset.columns,
    rows: mappedRows,
    totalRows,
    page,
    pageSize,
  };
}

export function getColumnValues(
  appDb: AppDatabase,
  dataset: StoredDatasetRecord,
  columnName: string,
  search?: string,
): ColumnValuesResponse {
  const safeTable = assertSafeTableName(dataset.tableName);
  const colMap = buildColumnMap(dataset.columns);
  const col = resolveColumn(colMap, columnName, 'column')!;
  const colIdent = `"${assertSafeStorageColumn(col.storageName)}"`;

  if (col.type === 'number' || col.type === 'date') {
    const bounds = appDb.db
      .prepare(
        `SELECT MIN(${colIdent}) AS min_v, MAX(${colIdent}) AS max_v
         FROM "${safeTable}" WHERE ${colIdent} IS NOT NULL`,
      )
      .get() as { min_v: number | string | null; max_v: number | string | null };

    return {
      column: col.name,
      type: col.type,
      min: bounds?.min_v ?? null,
      max: bounds?.max_v ?? null,
    };
  }

  const params: SQLInputValue[] = [];
  let whereSql = `WHERE ${colIdent} IS NOT NULL`;
  if (search?.trim()) {
    whereSql += ` AND LOWER(CAST(${colIdent} AS TEXT)) LIKE ?`;
    params.push(`%${search.trim().toLowerCase()}%`);
  }

  const rows = appDb.db
    .prepare(
      `SELECT CAST(${colIdent} AS TEXT) AS value, COUNT(*) AS count
       FROM "${safeTable}" ${whereSql}
       GROUP BY ${colIdent}
       ORDER BY count DESC, value ASC
       LIMIT 200`,
    )
    .all(...params) as Array<{ value: string; count: number }>;

  return {
    column: col.name,
    type: col.type,
    values: rows.map((r) => ({ value: String(r.value), count: Number(r.count) })),
  };
}

export function executeChartQuery(
  appDb: AppDatabase,
  dataset: StoredDatasetRecord,
  req: ChartQueryRequest,
): ChartQueryResult {
  const { metricMap, signature: metricsSignature } = loadCompiledMetrics(
    appDb,
    dataset,
    req.parameters ?? {},
  );
  const cacheKey = `${appDb.dbPath}:${dataset.id}:${dataset.tableName}:${dataset.rowCount}:${dataset.lastSyncedAt}:${dataset.updatedAt}:${metricsSignature}:${JSON.stringify(req)}`;
  const cached = chartQueryCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const result = executeChartQueryUncached(appDb, dataset, req, metricMap);
  chartQueryCache.set(cacheKey, result);
  return result;
}

async function attachStatisticalOverlays(
  result: ChartQueryResult,
  config: ChartConfig,
  columns: ColumnProfile[],
): Promise<ChartQueryResult> {
  const wantTrendline = Boolean(config.showTrendline);
  const wantAnomalies = Boolean(config.showAnomalies);
  const forecastHorizon = Math.max(0, Math.min(60, Number(config.forecastHorizon ?? 0) || 0));

  if (!wantTrendline && !wantAnomalies && forecastHorizon === 0) {
    return result;
  }

  const worker = getSharedDuckDbWorker();
  try {
    if (config.chartType === 'scatter') {
      if (!wantTrendline || !result.scatterPoints || result.scatterPoints.length < 2) {
        return result;
      }
      const overlays = await worker.computeChartOverlays({
        chartType: 'scatter',
        showTrendline: true,
        scatterPoints: result.scatterPoints,
      });
      return { ...result, ...overlays };
    }

    if (
      (config.chartType === 'line' ||
        config.chartType === 'area' ||
        config.chartType === 'bar') &&
      result.categories &&
      result.categories.length >= 2 &&
      result.series &&
      result.series.length > 0
    ) {
      const xCol = columns.find((c) => c.name === config.xColumn);
      const gran = config.dateGranularity ?? xCol?.dateGranularity ?? 'month';
      const overlays = await worker.computeChartOverlays({
        chartType: config.chartType,
        showTrendline: wantTrendline,
        showAnomalies: wantAnomalies,
        forecastHorizon: config.chartType === 'line' || config.chartType === 'area' ? forecastHorizon : 0,
        dateGranularity: gran,
        categories: result.categories,
        values: result.series[0]!.values,
      });
      return { ...result, ...overlays };
    }
  } catch {
    // Non-fatal: return base chart result if overlay stats cannot be computed (e.g. <3 points)
  }
  return result;
}

/**
 * Unified async query router: Parquet-backed datasets execute natively in the persistent
 * DuckDB worker (<15ms warm); SQLite datasets execute via the indexed in-process path.
 */
export async function executeChartQueryAsync(
  appDb: AppDatabase,
  dataset: StoredDatasetRecord,
  req: ChartQueryRequest,
): Promise<ChartQueryResult> {
  const hasOverlays = Boolean(
    req.config.showTrendline ||
      req.config.showAnomalies ||
      (req.config.forecastHorizon && req.config.forecastHorizon > 0),
  );

  if (dataset.storageFormat !== 'parquet' || !dataset.parquetPath) {
    if (!hasOverlays) {
      return executeChartQuery(appDb, dataset, req);
    }
    const { signature: metricsSignature } = loadCompiledMetrics(
      appDb,
      dataset,
      req.parameters ?? {},
    );
    const ovKey = `sqov:${appDb.dbPath}:${dataset.id}:${dataset.tableName}:${dataset.rowCount}:${dataset.lastSyncedAt}:${dataset.updatedAt}:${metricsSignature}:${JSON.stringify(req)}`;
    const cachedOv = chartQueryCache.get(ovKey);
    if (cachedOv) {
      return cachedOv;
    }
    const base = executeChartQuery(appDb, dataset, req);
    const enriched = await attachStatisticalOverlays(base, req.config, dataset.columns);
    chartQueryCache.set(ovKey, enriched);
    return enriched;
  }

  const { metricMap, signature: metricsSignature } = loadCompiledMetrics(
    appDb,
    dataset,
    req.parameters ?? {},
  );
  const cacheKey = `pq:${dataset.id}:${dataset.parquetPath}:${dataset.rowCount}:${dataset.lastSyncedAt}:${dataset.updatedAt}:${metricsSignature}:${JSON.stringify(req)}`;
  const cached = chartQueryCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const worker = getSharedDuckDbWorker();
  const config = req.config;
  try {
    // Cohort retention uses distinct (entity, period) pairs from DuckDB + deterministic matrix builder
    if (config.chartType === 'cohort') {
      const colMap = buildColumnMap(dataset.columns);
      const xCol = resolveColumn(colMap, config.xColumn, 'Cohort date column')!;
      const entityCol = resolveColumn(
        colMap,
        config.cohortEntityColumn ?? config.seriesColumn,
        'Cohort entity / user column',
      )!;
      const rawGran = config.dateGranularity ?? xCol.dateGranularity ?? 'month';
      const periodUnit: 'day' | 'week' | 'month' =
        rawGran === 'day' || rawGran === 'week' ? rawGran : 'month';
      const cohortPairs = await worker.getCohortPairs(dataset.parquetPath, dataset.columns, {
        dateColumn: xCol.name,
        entityColumn: entityCol.name,
        granularity: periodUnit,
        widgetFilters: config.filters,
        externalFilters: req.filters,
      });
      const maxPeriods = Math.max(1, Math.min(24, config.cohortMaxPeriods ?? 12));
      const cohortResult: ChartQueryResult = {
        chartType: 'cohort',
        filteredRowCount: cohortPairs.filteredRowCount,
        appliedFilterCount: cohortPairs.appliedFilterCount,
        cohortData: computeCohortRetention(cohortPairs.pairs, periodUnit, maxPeriods),
      };
      chartQueryCache.set(cacheKey, cohortResult);
      return cohortResult;
    }

    const compiledMetricsPayload: Record<
      string,
      {
        duckdbSql: string;
        isAggregate: boolean;
        numberFormat?: string;
        currencySymbol?: string | null;
        label?: string;
      }
    > = {};
    for (const [name, entry] of metricMap.entries()) {
      compiledMetricsPayload[name] = {
        duckdbSql: entry.compiled.duckdbSql,
        isAggregate: entry.compiled.isAggregate,
        numberFormat: entry.metric.numberFormat,
        currencySymbol: entry.metric.currencySymbol,
        label: entry.metric.label,
      };
    }

    const rawResult = (await worker.queryChart(
      dataset.parquetPath,
      dataset.columns,
      req,
      compiledMetricsPayload,
    )) as ChartQueryResult & {
      rawFunnelStages?: Array<{ stage: string; value: number }>;
    };

    let processed: ChartQueryResult = rawResult;

    if (config.chartType === 'funnel') {
      const { rawFunnelStages, ...rest } = rawResult;
      processed = {
        ...rest,
        funnelSteps: computeFunnelSteps(rawFunnelStages ?? [], config.funnelStages),
      };
    }

    if (
      config.chartType === 'kpi' &&
      processed.kpi &&
      config.comparisonPeriod &&
      config.comparisonPeriod !== 'none'
    ) {
      processed = {
        ...processed,
        kpi: {
          ...processed.kpi,
          comparison: computeKpiComparison(processed.kpi.sparkline, config.comparisonPeriod),
        },
      };
    }

    const transformed = applyWindowTransform(processed, config);
    const finalResult = hasOverlays
      ? await attachStatisticalOverlays(transformed, config, dataset.columns)
      : transformed;
    chartQueryCache.set(cacheKey, finalResult);
    return finalResult;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (
      msg.includes('does not exist in this dataset') ||
      msg.includes('Missing required column') ||
      msg.includes('requires numeric') ||
      msg.includes('requires a numeric') ||
      msg.includes('not found in dataset')
    ) {
      throw new QueryValidationError(msg);
    }
    throw err;
  }
}

export async function getDatasetRowsAsync(
  appDb: AppDatabase,
  dataset: StoredDatasetRecord,
  options: {
    page?: number;
    pageSize?: number;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
    search?: string;
    filters?: FilterCondition[];
    maskPii?: boolean;
  } = {},
): Promise<TableQueryResult> {
  if (dataset.storageFormat === 'parquet' && dataset.parquetPath) {
    const worker = getSharedDuckDbWorker();
    return worker.getRows(dataset.parquetPath, dataset.columns, {
      ...options,
      maskPii: options.maskPii !== false,
    });
  }
  return getDatasetRows(appDb, dataset, options);
}

export async function getColumnValuesAsync(
  appDb: AppDatabase,
  dataset: StoredDatasetRecord,
  columnName: string,
  search?: string,
): Promise<ColumnValuesResponse> {
  if (dataset.storageFormat === 'parquet' && dataset.parquetPath) {
    const worker = getSharedDuckDbWorker();
    try {
      return await worker.getColumnValues(dataset.parquetPath, dataset.columns, columnName, search);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('does not exist in this dataset')) {
        throw new QueryValidationError(msg);
      }
      throw err;
    }
  }
  return getColumnValues(appDb, dataset, columnName, search);
}

function executeChartQueryUncached(
  appDb: AppDatabase,
  dataset: StoredDatasetRecord,
  req: ChartQueryRequest,
  metricMap: Map<string, CompiledMetricEntry>,
): ChartQueryResult {
  const config: ChartConfig = req.config;
  const safeTable = assertSafeTableName(dataset.tableName);
  const colMap = buildColumnMap(dataset.columns);
  const where = buildWhereClause(colMap, config.filters ?? [], req.filters ?? []);

  const countRow = appDb.db
    .prepare(`SELECT COUNT(*) AS cnt FROM "${safeTable}" ${where.clause}`)
    .get(...where.params) as { cnt: number };
  const filteredRowCount = Number(countRow?.cnt ?? 0);

  // 1. Table widget
  if (config.chartType === 'table') {
    const mergedFilters = [...(config.filters ?? []), ...(req.filters ?? [])];
    const table = getDatasetRows(appDb, dataset, {
      page: req.page ?? 1,
      pageSize: req.pageSize ?? 25,
      sortBy: req.tableSortBy,
      sortDir: req.tableSortDir,
      filters: mergedFilters,
    });
    return {
      chartType: 'table',
      filteredRowCount,
      appliedFilterCount: where.appliedCount,
      table,
    };
  }

  // 2. KPI Card
  if (config.chartType === 'kpi') {
    const yMeasure = resolveMeasure(colMap, metricMap, config.yColumn);
    const useJsExt = needsJsExtendedAgg(config.aggregation, yMeasure);
    let value: number | null = null;

    if (useJsExt && isExtendedNumericAgg(config.aggregation)) {
      const valExpr = getRowNumericExpr(yMeasure);
      const rawRows = appDb.db
        .prepare(`SELECT ${valExpr} AS v FROM "${safeTable}" ${where.clause}`)
        .all(...where.params) as Array<{ v: unknown }>;
      const nums = rawRows
        .map((r) => (r.v === null || r.v === undefined ? Number.NaN : Number(r.v)))
        .filter((n) => Number.isFinite(n));
      value = computeExtendedAgg(nums, config.aggregation);
    } else {
      const aggExpr = buildMeasureAggregateExpr(config.aggregation, yMeasure);
      const row = appDb.db
        .prepare(`SELECT ${aggExpr} AS val FROM "${safeTable}" ${where.clause}`)
        .get(...where.params) as { val: number | null };
      const rawVal = row?.val;
      value = rawVal === null || rawVal === undefined ? null : roundNum(rawVal);
    }

    let sparkline: Array<{ x: string; y: number }> | undefined;
    const compMode = config.comparisonPeriod ?? 'none';
    let sparkDateCol = resolveColumn(colMap, config.kpiSparklineDateColumn);
    if (!sparkDateCol && compMode !== 'none') {
      sparkDateCol = dataset.columns.find((c) => c.type === 'date') ?? null;
    }

    if (sparkDateCol && sparkDateCol.type === 'date') {
      const gran = config.dateGranularity ?? sparkDateCol.dateGranularity ?? 'month';
      const xExpr = dateBucketExpr(sparkDateCol.storageName, gran);
      const sparkWhere = appendCondition(
        where,
        `"${assertSafeStorageColumn(sparkDateCol.storageName)}" IS NOT NULL`,
      );
      if (useJsExt && isExtendedNumericAgg(config.aggregation)) {
        const valExpr = getRowNumericExpr(yMeasure);
        const rawRows = appDb.db
          .prepare(`SELECT ${xExpr} AS x, ${valExpr} AS v FROM "${safeTable}" ${sparkWhere}`)
          .all(...where.params) as Array<{ x: string; v: unknown }>;
        const grouped = new Map<string, number[]>();
        for (const r of rawRows) {
          const n = r.v === null || r.v === undefined ? Number.NaN : Number(r.v);
          if (!Number.isFinite(n)) continue;
          const k = String(r.x);
          let arr = grouped.get(k);
          if (!arr) {
            arr = [];
            grouped.set(k, arr);
          }
          arr.push(n);
        }
        sparkline = Array.from(grouped.entries())
          .sort((a, b) => a[0].localeCompare(b[0]))
          .slice(0, 60)
          .map(([x, vals]) => ({
            x,
            y: computeExtendedAgg(vals, config.aggregation as 'median' | 'p90' | 'p95' | 'p99' | 'stddev') ?? 0,
          }));
      } else {
        const aggExpr = buildMeasureAggregateExpr(config.aggregation, yMeasure);
        const sparkRows = appDb.db
          .prepare(
            `SELECT ${xExpr} AS x, ${aggExpr} AS y
             FROM "${safeTable}" ${sparkWhere}
             GROUP BY x
             ORDER BY x ASC
             LIMIT 60`,
          )
          .all(...where.params) as Array<{ x: string; y: number }>;
        sparkline = sparkRows.map((r) => ({ x: String(r.x), y: roundNum(r.y) }));
      }
    }

    const fmt = measureFormatMeta(config.aggregation, yMeasure);
    const comparison = computeKpiComparison(sparkline, compMode);

    return {
      chartType: 'kpi',
      filteredRowCount,
      appliedFilterCount: where.appliedCount,
      kpi: {
        value,
        rowCount: filteredRowCount,
        aggregation: config.aggregation,
        columnName: yMeasure.col || yMeasure.metric ? yMeasure.label : undefined,
        numberFormat: fmt.numberFormat,
        currencySymbol: fmt.currencySymbol,
        sparkline,
        comparison,
      },
    };
  }

  // 3. Histogram
  if (config.chartType === 'histogram') {
    const xCol = resolveColumn(colMap, config.xColumn, 'X-axis numeric column')!;
    if (xCol.type !== 'number') {
      throw new QueryValidationError(`Histogram requires a numeric column (got "${xCol.name}").`);
    }
    const colIdent = `"${assertSafeStorageColumn(xCol.storageName)}"`;
    const histWhere = appendCondition(where, `${colIdent} IS NOT NULL`);

    const stats = appDb.db
      .prepare(`SELECT MIN(${colIdent}) AS min_v, MAX(${colIdent}) AS max_v, COUNT(*) AS cnt FROM "${safeTable}" ${histWhere}`)
      .get(...where.params) as { min_v: number | null; max_v: number | null; cnt: number };

    const cnt = Number(stats?.cnt ?? 0);
    if (cnt === 0 || stats.min_v === null || stats.max_v === null) {
      return {
        chartType: 'histogram',
        filteredRowCount,
        appliedFilterCount: where.appliedCount,
        histogramBins: [],
      };
    }

    const minV = Number(stats.min_v);
    const maxV = Number(stats.max_v);
    const binCount = Math.max(3, Math.min(50, config.binCount ?? 12));

    if (minV === maxV) {
      return {
        chartType: 'histogram',
        filteredRowCount,
        appliedFilterCount: where.appliedCount,
        histogramBins: [
          {
            start: minV,
            end: maxV,
            label: formatBinEdge(minV),
            count: cnt,
          },
        ],
      };
    }

    const step = (maxV - minV) / binCount;
    const bucketRows = appDb.db
      .prepare(
        `SELECT
           CASE
             WHEN ${colIdent} >= ? THEN ?
             ELSE CAST((${colIdent} - ?) / ? AS INTEGER)
           END AS bucket,
           COUNT(*) AS cnt
         FROM "${safeTable}" ${histWhere}
         GROUP BY bucket`,
      )
      .all(maxV, binCount - 1, minV, step, ...where.params) as Array<{ bucket: number; cnt: number }>;

    const countsByBucket = new Map<number, number>();
    for (const r of bucketRows) {
      const idx = Math.max(0, Math.min(binCount - 1, Number(r.bucket)));
      countsByBucket.set(idx, (countsByBucket.get(idx) ?? 0) + Number(r.cnt));
    }

    const bins: HistogramBin[] = [];
    for (let i = 0; i < binCount; i++) {
      const start = minV + i * step;
      const end = i === binCount - 1 ? maxV : minV + (i + 1) * step;
      bins.push({
        start: Number(start.toFixed(4)),
        end: Number(end.toFixed(4)),
        label: `${formatBinEdge(start)}–${formatBinEdge(end)}`,
        count: countsByBucket.get(i) ?? 0,
      });
    }

    return {
      chartType: 'histogram',
      filteredRowCount,
      appliedFilterCount: where.appliedCount,
      histogramBins: bins,
    };
  }

  // 4. Scatter Plot
  if (config.chartType === 'scatter') {
    const xCol = resolveColumn(colMap, config.xColumn, 'X-axis numeric column')!;
    const yCol = resolveColumn(colMap, config.yColumn, 'Y-axis numeric column')!;
    if (xCol.type !== 'number' || yCol.type !== 'number') {
      throw new QueryValidationError('Scatter plot requires numeric X and Y columns.');
    }
    const seriesCol = resolveColumn(colMap, config.seriesColumn);
    const sizeCol = resolveColumn(colMap, config.sizeColumn);

    const xIdent = `"${assertSafeStorageColumn(xCol.storageName)}"`;
    const yIdent = `"${assertSafeStorageColumn(yCol.storageName)}"`;
    const selectParts = [`${xIdent} AS x`, `${yIdent} AS y`];
    if (seriesCol) {
      selectParts.push(`CAST("${assertSafeStorageColumn(seriesCol.storageName)}" AS TEXT) AS series`);
    }
    if (sizeCol && sizeCol.type === 'number') {
      selectParts.push(`"${assertSafeStorageColumn(sizeCol.storageName)}" AS size`);
    }

    const scatterWhere = appendCondition(where, `${xIdent} IS NOT NULL AND ${yIdent} IS NOT NULL`);
    const maxPoints = 2000;
    const rawPoints = appDb.db
      .prepare(`SELECT ${selectParts.join(', ')} FROM "${safeTable}" ${scatterWhere} LIMIT ?`)
      .all(...where.params, maxPoints + 1) as Array<{
      x: number;
      y: number;
      series?: string | null;
      size?: number | null;
    }>;

    const scatterTruncated = rawPoints.length > maxPoints;
    const slice = scatterTruncated ? rawPoints.slice(0, maxPoints) : rawPoints;
    const seriesSet = new Set<string>();
    const scatterPoints: ScatterPoint[] = slice.map((p) => {
      const s = seriesCol ? String(p.series ?? 'Other') : 'Points';
      seriesSet.add(s);
      return {
        x: roundNum(p.x),
        y: roundNum(p.y),
        series: s,
        size: p.size !== undefined && p.size !== null ? roundNum(p.size) : null,
      };
    });

    return {
      chartType: 'scatter',
      filteredRowCount,
      appliedFilterCount: where.appliedCount,
      scatterPoints,
      scatterSeriesNames: Array.from(seriesSet),
      scatterTruncated,
      yNumberFormat: yCol.numberFormat,
      yCurrencySymbol: yCol.currencySymbol,
    };
  }

  // 5. Heatmap (2D categorical matrix)
  if (config.chartType === 'heatmap') {
    const xCol = resolveColumn(colMap, config.xColumn, 'X-axis column')!;
    const yCol = resolveColumn(colMap, config.yColumn, 'Y-axis column')!;
    const valMeasure = config.sizeColumn
      ? resolveMeasure(colMap, metricMap, config.sizeColumn)
      : { col: null, metric: null, label: 'Count', numberFormat: 'plain' as const };
    const effectiveAgg: AggregationType =
      valMeasure.col || valMeasure.metric ? config.aggregation : 'count';

    const xIdent =
      xCol.type === 'date'
        ? dateBucketExpr(xCol.storageName, config.dateGranularity ?? xCol.dateGranularity ?? 'month')
        : `CAST("${assertSafeStorageColumn(xCol.storageName)}" AS TEXT)`;
    const yIdent =
      yCol.type === 'date'
        ? dateBucketExpr(yCol.storageName, config.dateGranularity ?? yCol.dateGranularity ?? 'month')
        : `CAST("${assertSafeStorageColumn(yCol.storageName)}" AS TEXT)`;

    const heatWhere = appendCondition(
      where,
      `"${assertSafeStorageColumn(xCol.storageName)}" IS NOT NULL AND "${assertSafeStorageColumn(yCol.storageName)}" IS NOT NULL`,
    );

    let rows: Array<{ x: string; y: string; val: number }>;
    if (needsJsExtendedAgg(effectiveAgg, valMeasure) && isExtendedNumericAgg(effectiveAgg)) {
      const valSql = getRowNumericExpr(valMeasure);
      const rawRows = appDb.db
        .prepare(`SELECT ${xIdent} AS x, ${yIdent} AS y, ${valSql} AS v FROM "${safeTable}" ${heatWhere}`)
        .all(...where.params) as Array<{ x: string; y: string; v: unknown }>;
      const grouped = new Map<string, { x: string; y: string; vals: number[] }>();
      for (const r of rawRows) {
        const n = r.v === null || r.v === undefined ? Number.NaN : Number(r.v);
        if (!Number.isFinite(n)) continue;
        const sx = String(r.x);
        const sy = String(r.y);
        const key = `${sx}\0${sy}`;
        let entry = grouped.get(key);
        if (!entry) {
          entry = { x: sx, y: sy, vals: [] };
          grouped.set(key, entry);
        }
        entry.vals.push(n);
      }
      rows = Array.from(grouped.values())
        .map((e) => ({ x: e.x, y: e.y, val: computeExtendedAgg(e.vals, effectiveAgg) ?? 0 }))
        .sort((a, b) => b.val - a.val)
        .slice(0, 500);
    } else {
      const valExpr = buildMeasureAggregateExpr(effectiveAgg, valMeasure);
      rows = appDb.db
        .prepare(
          `SELECT ${xIdent} AS x, ${yIdent} AS y, ${valExpr} AS val
           FROM "${safeTable}" ${heatWhere}
           GROUP BY x, y
           ORDER BY val DESC
           LIMIT 500`,
        )
        .all(...where.params) as Array<{ x: string; y: string; val: number }>;
    }

    const xTotals = new Map<string, number>();
    const yTotals = new Map<string, number>();
    for (const r of rows) {
      xTotals.set(r.x, (xTotals.get(r.x) ?? 0) + Number(r.val ?? 0));
      yTotals.set(r.y, (yTotals.get(r.y) ?? 0) + Number(r.val ?? 0));
    }

    const topX = Array.from(xTotals.entries())
      .sort((a, b) => (xCol.type === 'date' ? a[0].localeCompare(b[0]) : b[1] - a[1]))
      .slice(0, 20)
      .map(([k]) => k);
    const topY = Array.from(yTotals.entries())
      .sort((a, b) => (yCol.type === 'date' ? a[0].localeCompare(b[0]) : b[1] - a[1]))
      .slice(0, 20)
      .map(([k]) => k);

    const xAllowed = new Set(topX);
    const yAllowed = new Set(topY);
    const heatmapCells: HeatmapCell[] = rows
      .filter((r) => xAllowed.has(r.x) && yAllowed.has(r.y))
      .map((r) => ({ x: String(r.x), y: String(r.y), value: roundNum(r.val) }));

    const fmt = measureFormatMeta(effectiveAgg, valMeasure);
    return {
      chartType: 'heatmap',
      filteredRowCount,
      appliedFilterCount: where.appliedCount,
      heatmapX: topX,
      heatmapY: topY,
      heatmapCells,
      yNumberFormat: fmt.numberFormat,
      yCurrencySymbol: fmt.currencySymbol,
    };
  }

  // 5b. Funnel Chart
  if (config.chartType === 'funnel') {
    const xCol = resolveColumn(colMap, config.xColumn, 'Funnel stage column')!;
    const yMeasure = resolveMeasure(colMap, metricMap, config.yColumn);
    const xExpr = `CAST("${assertSafeStorageColumn(xCol.storageName)}" AS TEXT)`;
    const funnelWhere = appendCondition(where, `"${assertSafeStorageColumn(xCol.storageName)}" IS NOT NULL`);

    let rawStages: Array<{ stage: string; value: number }>;
    if (needsJsExtendedAgg(config.aggregation, yMeasure) && isExtendedNumericAgg(config.aggregation)) {
      const valSql = getRowNumericExpr(yMeasure);
      const rawRows = appDb.db
        .prepare(`SELECT ${xExpr} AS stage, ${valSql} AS v FROM "${safeTable}" ${funnelWhere}`)
        .all(...where.params) as Array<{ stage: string; v: unknown }>;
      const grouped = new Map<string, number[]>();
      for (const r of rawRows) {
        const n = r.v === null || r.v === undefined ? Number.NaN : Number(r.v);
        if (!Number.isFinite(n)) continue;
        const st = String(r.stage);
        let arr = grouped.get(st);
        if (!arr) {
          arr = [];
          grouped.set(st, arr);
        }
        arr.push(n);
      }
      rawStages = Array.from(grouped.entries())
        .map(([stage, vals]) => ({
          stage,
          value: computeExtendedAgg(vals, config.aggregation as 'median' | 'p90' | 'p95' | 'p99' | 'stddev') ?? 0,
        }))
        .sort((a, b) => b.value - a.value)
        .slice(0, 30);
    } else {
      const aggExpr = buildMeasureAggregateExpr(config.aggregation, yMeasure);
      const rows = appDb.db
        .prepare(
          `SELECT ${xExpr} AS stage, ${aggExpr} AS val
           FROM "${safeTable}" ${funnelWhere}
           GROUP BY stage
           ORDER BY val DESC
           LIMIT 30`,
        )
        .all(...where.params) as Array<{ stage: string; val: number }>;
      rawStages = rows.map((r) => ({ stage: String(r.stage), value: roundNum(r.val) }));
    }

    const fmt = measureFormatMeta(config.aggregation, yMeasure);
    return {
      chartType: 'funnel',
      filteredRowCount,
      appliedFilterCount: where.appliedCount,
      funnelSteps: computeFunnelSteps(rawStages, config.funnelStages),
      yNumberFormat: fmt.numberFormat,
      yCurrencySymbol: fmt.currencySymbol,
    };
  }

  // 5c. Cohort Retention Matrix
  if (config.chartType === 'cohort') {
    const xCol = resolveColumn(colMap, config.xColumn, 'Cohort date column')!;
    const entityCol = resolveColumn(
      colMap,
      config.cohortEntityColumn ?? config.seriesColumn,
      'Cohort entity / user column',
    )!;
    const rawGran = config.dateGranularity ?? xCol.dateGranularity ?? 'month';
    const periodUnit: 'day' | 'week' | 'month' =
      rawGran === 'day' || rawGran === 'week' ? rawGran : 'month';
    const dExpr = dateBucketExpr(xCol.storageName, periodUnit);
    const eExpr = `CAST("${assertSafeStorageColumn(entityCol.storageName)}" AS TEXT)`;
    const cohortWhere = appendCondition(
      where,
      `"${assertSafeStorageColumn(xCol.storageName)}" IS NOT NULL AND "${assertSafeStorageColumn(entityCol.storageName)}" IS NOT NULL`,
    );

    const pairRows = appDb.db
      .prepare(
        `SELECT DISTINCT ${eExpr} AS entity, ${dExpr} AS period
         FROM "${safeTable}" ${cohortWhere}
         LIMIT 250000`,
      )
      .all(...where.params) as Array<{ entity: string; period: string }>;

    const maxPeriods = Math.max(1, Math.min(24, config.cohortMaxPeriods ?? 12));
    return {
      chartType: 'cohort',
      filteredRowCount,
      appliedFilterCount: where.appliedCount,
      cohortData: computeCohortRetention(
        pairRows.map((r) => ({ entity: String(r.entity), period: String(r.period) })),
        periodUnit,
        maxPeriods,
      ),
    };
  }

  // 6. Grouped Categorical / Time-Series / Pie / Donut
  const xCol = resolveColumn(colMap, config.xColumn, 'X-axis / Category column')!;
  const yMeasure = resolveMeasure(colMap, metricMap, config.yColumn);
  const seriesCol = resolveColumn(colMap, config.seriesColumn);

  const isDateX = xCol.type === 'date';
  const xExpr = isDateX
    ? dateBucketExpr(xCol.storageName, config.dateGranularity ?? xCol.dateGranularity ?? 'month')
    : `CAST("${assertSafeStorageColumn(xCol.storageName)}" AS TEXT)`;

  const groupWhere = appendCondition(where, `"${assertSafeStorageColumn(xCol.storageName)}" IS NOT NULL`);
  const defaultLimit = isDateX ? 200 : config.chartType === 'pie' || config.chartType === 'donut' ? 10 : 25;
  const limit = Math.min(500, Math.max(1, config.limit ?? defaultLimit));
  const sortBy = config.sortBy ?? (isDateX ? 'x_asc' : 'y_desc');

  // 6a. Pie / Donut
  if (config.chartType === 'pie' || config.chartType === 'donut') {
    let rows: Array<{ x: string; y: number }>;
    if (needsJsExtendedAgg(config.aggregation, yMeasure) && isExtendedNumericAgg(config.aggregation)) {
      const valSql = getRowNumericExpr(yMeasure);
      const rawRows = appDb.db
        .prepare(`SELECT ${xExpr} AS x, ${valSql} AS v FROM "${safeTable}" ${groupWhere}`)
        .all(...where.params) as Array<{ x: string; v: unknown }>;
      const grouped = new Map<string, number[]>();
      for (const r of rawRows) {
        const n = r.v === null || r.v === undefined ? Number.NaN : Number(r.v);
        if (!Number.isFinite(n)) continue;
        const key = String(r.x);
        let arr = grouped.get(key);
        if (!arr) {
          arr = [];
          grouped.set(key, arr);
        }
        arr.push(n);
      }
      rows = Array.from(grouped.entries())
        .map(([x, vals]) => ({
          x,
          y: computeExtendedAgg(vals, config.aggregation as 'median' | 'p90' | 'p95' | 'p99' | 'stddev') ?? 0,
        }))
        .sort((a, b) => {
          if (sortBy === 'x_asc') return a.x.localeCompare(b.x);
          if (sortBy === 'x_desc') return b.x.localeCompare(a.x);
          if (sortBy === 'y_asc') return a.y - b.y;
          return b.y - a.y;
        })
        .slice(0, limit);
    } else {
      const aggExpr = buildMeasureAggregateExpr(config.aggregation, yMeasure);
      const orderSql =
        sortBy === 'x_asc'
          ? 'ORDER BY x ASC'
          : sortBy === 'x_desc'
            ? 'ORDER BY x DESC'
            : sortBy === 'y_asc'
              ? 'ORDER BY y ASC'
              : 'ORDER BY y DESC';

      rows = appDb.db
        .prepare(
          `SELECT ${xExpr} AS x, ${aggExpr} AS y
           FROM "${safeTable}" ${groupWhere}
           GROUP BY x
           ${orderSql}
           LIMIT ?`,
        )
        .all(...where.params, limit) as Array<{ x: string; y: number }>;
    }

    const fmt = measureFormatMeta(config.aggregation, yMeasure);
    return {
      chartType: config.chartType,
      filteredRowCount,
      appliedFilterCount: where.appliedCount,
      pieData: rows
        .map((r) => ({ name: String(r.x), value: roundNum(r.y) }))
        .filter((d) => d.value > 0),
      yNumberFormat: fmt.numberFormat,
      yCurrencySymbol: fmt.currencySymbol,
    };
  }

  // 6b. Split by Series Column (Multi-Series Line, Stacked Bar, Stacked Area, Grouped Bar)
  if (seriesCol && seriesCol.name !== xCol.name) {
    const sIdent = `CAST("${assertSafeStorageColumn(seriesCol.storageName)}" AS TEXT)`;
    const seriesWhere = appendCondition(
      where,
      `"${assertSafeStorageColumn(xCol.storageName)}" IS NOT NULL AND "${assertSafeStorageColumn(seriesCol.storageName)}" IS NOT NULL`,
    );

    let rows: Array<{ x: string; series: string; y: number }>;
    if (needsJsExtendedAgg(config.aggregation, yMeasure) && isExtendedNumericAgg(config.aggregation)) {
      const valSql = getRowNumericExpr(yMeasure);
      const rawRows = appDb.db
        .prepare(`SELECT ${xExpr} AS x, ${sIdent} AS series, ${valSql} AS v FROM "${safeTable}" ${seriesWhere}`)
        .all(...where.params) as Array<{ x: string; series: string; v: unknown }>;
      const grouped = new Map<string, { x: string; series: string; vals: number[] }>();
      for (const r of rawRows) {
        const n = r.v === null || r.v === undefined ? Number.NaN : Number(r.v);
        if (!Number.isFinite(n)) continue;
        const sx = String(r.x);
        const ss = String(r.series);
        const key = `${sx}\0${ss}`;
        let entry = grouped.get(key);
        if (!entry) {
          entry = { x: sx, series: ss, vals: [] };
          grouped.set(key, entry);
        }
        entry.vals.push(n);
      }
      rows = Array.from(grouped.values()).map((e) => ({
        x: e.x,
        series: e.series,
        y: computeExtendedAgg(e.vals, config.aggregation as 'median' | 'p90' | 'p95' | 'p99' | 'stddev') ?? 0,
      }));
    } else {
      const aggExpr = buildMeasureAggregateExpr(config.aggregation, yMeasure);
      rows = appDb.db
        .prepare(
          `SELECT ${xExpr} AS x, ${sIdent} AS series, ${aggExpr} AS y
           FROM "${safeTable}" ${seriesWhere}
           GROUP BY x, series`,
        )
        .all(...where.params) as Array<{ x: string; series: string; y: number }>;
    }

    const xTotals = new Map<string, number>();
    const sTotals = new Map<string, number>();
    const cellMap = new Map<string, number>();

    for (const r of rows) {
      const xKey = String(r.x);
      const sKey = String(r.series);
      const val = roundNum(r.y);
      xTotals.set(xKey, (xTotals.get(xKey) ?? 0) + val);
      sTotals.set(sKey, (sTotals.get(sKey) ?? 0) + val);
      cellMap.set(`${xKey}\0${sKey}`, val);
    }

    const categories = Array.from(xTotals.entries())
      .sort((a, b) => {
        if (sortBy === 'x_asc') return a[0].localeCompare(b[0]);
        if (sortBy === 'x_desc') return b[0].localeCompare(a[0]);
        if (sortBy === 'y_asc') return a[1] - b[1];
        return b[1] - a[1];
      })
      .slice(0, limit)
      .map(([k]) => k);

    const topSeriesNames = Array.from(sTotals.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([k]) => k);

    const series: CategoricalSeriesData[] = topSeriesNames.map((sName) => ({
      name: sName,
      values: categories.map((cat) => cellMap.get(`${cat}\0${sName}`) ?? 0),
    }));

    const fmt = measureFormatMeta(config.aggregation, yMeasure);
    return applyWindowTransform(
      {
        chartType: config.chartType,
        filteredRowCount,
        appliedFilterCount: where.appliedCount,
        categories,
        series,
        yNumberFormat: fmt.numberFormat,
        yCurrencySymbol: fmt.currencySymbol,
      },
      config,
    );
  }

  // 6c. Multi-Y columns (or Single Series)
  const resolvedYMeasures: ResolvedMeasure[] =
    config.yColumns && config.yColumns.length > 0
      ? config.yColumns.map((name) =>
          resolveMeasure(colMap, metricMap, name, `Y-axis column "${name}"`),
        )
      : [yMeasure];

  const anyJsExt = resolvedYMeasures.some((m) => needsJsExtendedAgg(config.aggregation, m));
  let categories: string[];
  let series: CategoricalSeriesData[];

  if (!anyJsExt) {
    const selectYExprs = resolvedYMeasures.map(
      (m, idx) => `${buildMeasureAggregateExpr(config.aggregation, m)} AS y_${idx}`,
    );
    const orderSql =
      sortBy === 'x_asc'
        ? 'ORDER BY x ASC'
        : sortBy === 'x_desc'
          ? 'ORDER BY x DESC'
          : sortBy === 'y_asc'
            ? 'ORDER BY y_0 ASC'
            : 'ORDER BY y_0 DESC';

    const rows = appDb.db
      .prepare(
        `SELECT ${xExpr} AS x, ${selectYExprs.join(', ')}
         FROM "${safeTable}" ${groupWhere}
         GROUP BY x
         ${orderSql}
         LIMIT ?`,
      )
      .all(...where.params, limit) as Array<Record<string, unknown>>;

    categories = rows.map((r) => String(r.x));
    series = resolvedYMeasures.map((m, idx) => ({
      name: m.label,
      values: rows.map((r) => {
        const val = r[`y_${idx}`];
        return val === null || val === undefined ? null : roundNum(val);
      }),
    }));
  } else {
    // At least one measure requires JS extended agg (median/p90/p95/p99/stddev)
    const perMeasureMaps: Array<Map<string, number | null>> = resolvedYMeasures.map(() => new Map());
    const allCats = new Set<string>();

    // Batch non-extended measures in a single SQL query if any exist
    const sqlMeasureIndices: number[] = [];
    const extMeasureIndices: number[] = [];
    resolvedYMeasures.forEach((m, idx) => {
      if (needsJsExtendedAgg(config.aggregation, m)) extMeasureIndices.push(idx);
      else sqlMeasureIndices.push(idx);
    });

    if (sqlMeasureIndices.length > 0) {
      const sel = sqlMeasureIndices.map(
        (idx) => `${buildMeasureAggregateExpr(config.aggregation, resolvedYMeasures[idx]!)} AS y_${idx}`,
      );
      const sqlRows = appDb.db
        .prepare(`SELECT ${xExpr} AS x, ${sel.join(', ')} FROM "${safeTable}" ${groupWhere} GROUP BY x`)
        .all(...where.params) as Array<Record<string, unknown>>;
      for (const r of sqlRows) {
        const k = String(r.x);
        allCats.add(k);
        for (const idx of sqlMeasureIndices) {
          const val = r[`y_${idx}`];
          perMeasureMaps[idx]!.set(k, val === null || val === undefined ? null : roundNum(val));
        }
      }
    }

    if (extMeasureIndices.length > 0 && isExtendedNumericAgg(config.aggregation)) {
      const sel = extMeasureIndices.map(
        (idx) => `${getRowNumericExpr(resolvedYMeasures[idx]!)} AS v_${idx}`,
      );
      const rawRows = appDb.db
        .prepare(`SELECT ${xExpr} AS x, ${sel.join(', ')} FROM "${safeTable}" ${groupWhere}`)
        .all(...where.params) as Array<Record<string, unknown>>;
      const buckets = new Map<string, number[][]>();
      for (const r of rawRows) {
        const k = String(r.x);
        allCats.add(k);
        let arrs = buckets.get(k);
        if (!arrs) {
          arrs = extMeasureIndices.map(() => []);
          buckets.set(k, arrs);
        }
        extMeasureIndices.forEach((mIdx, pos) => {
          const raw = r[`v_${mIdx}`];
          const n = raw === null || raw === undefined ? Number.NaN : Number(raw);
          if (Number.isFinite(n)) arrs![pos]!.push(n);
        });
      }
      for (const [k, arrs] of buckets.entries()) {
        extMeasureIndices.forEach((mIdx, pos) => {
          perMeasureMaps[mIdx]!.set(k, computeExtendedAgg(arrs[pos]!, config.aggregation as 'median' | 'p90' | 'p95' | 'p99' | 'stddev'));
        });
      }
    }

    const sortedCats = Array.from(allCats)
      .sort((a, b) => {
        if (sortBy === 'x_asc') return a.localeCompare(b);
        if (sortBy === 'x_desc') return b.localeCompare(a);
        const va = perMeasureMaps[0]!.get(a) ?? -Infinity;
        const vb = perMeasureMaps[0]!.get(b) ?? -Infinity;
        if (sortBy === 'y_asc') return va - vb;
        return vb - va;
      })
      .slice(0, limit);

    categories = sortedCats;
    series = resolvedYMeasures.map((m, idx) => ({
      name: m.label,
      values: sortedCats.map((cat) => perMeasureMaps[idx]!.get(cat) ?? null),
    }));
  }

  const primaryMeasure = resolvedYMeasures[0]!;
  const fmt = measureFormatMeta(config.aggregation, primaryMeasure);
  return applyWindowTransform(
    {
      chartType: config.chartType,
      filteredRowCount,
      appliedFilterCount: where.appliedCount,
      categories,
      series,
      yNumberFormat: fmt.numberFormat,
      yCurrencySymbol: fmt.currencySymbol,
    },
    config,
  );
}
