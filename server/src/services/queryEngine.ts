import type { SQLInputValue } from 'node:sqlite';
import type {
  AggregationType,
  CategoricalSeriesData,
  ChartConfig,
  ChartQueryRequest,
  ChartQueryResult,
  ColumnProfile,
  ColumnValuesResponse,
  DateGranularity,
  FilterCondition,
  HeatmapCell,
  HistogramBin,
  ScatterPoint,
  TableQueryResult,
} from '@prism/shared';
import type { AppDatabase } from '../db/database.js';
import {
  assertSafeStorageColumn,
  assertSafeTableName,
  type StoredDatasetRecord,
} from '../db/repository.js';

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

function buildAggregateExpr(agg: AggregationType, yCol: ColumnProfile | null): string {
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

  const mappedRows = rawRows.map((raw) => {
    const out: Record<string, unknown> = {};
    for (const c of dataset.columns) {
      out[c.name] = raw[c.storageName] ?? null;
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
    const yCol = resolveColumn(colMap, config.yColumn);
    const aggExpr = buildAggregateExpr(config.aggregation, yCol);
    const row = appDb.db
      .prepare(`SELECT ${aggExpr} AS val FROM "${safeTable}" ${where.clause}`)
      .get(...where.params) as { val: number | null };

    const rawVal = row?.val;
    const value = rawVal === null || rawVal === undefined ? null : roundNum(rawVal);

    let sparkline: Array<{ x: string; y: number }> | undefined;
    const sparkDateCol = resolveColumn(colMap, config.kpiSparklineDateColumn);
    if (sparkDateCol && sparkDateCol.type === 'date') {
      const gran = config.dateGranularity ?? sparkDateCol.dateGranularity ?? 'month';
      const xExpr = dateBucketExpr(sparkDateCol.storageName, gran);
      const sparkWhere = appendCondition(
        where,
        `"${assertSafeStorageColumn(sparkDateCol.storageName)}" IS NOT NULL`,
      );
      const sparkRows = appDb.db
        .prepare(
          `SELECT ${xExpr} AS x, ${aggExpr} AS y
           FROM "${safeTable}" ${sparkWhere}
           GROUP BY x
           ORDER BY x ASC
           LIMIT 40`,
        )
        .all(...where.params) as Array<{ x: string; y: number }>;
      sparkline = sparkRows.map((r) => ({ x: String(r.x), y: roundNum(r.y) }));
    }

    return {
      chartType: 'kpi',
      filteredRowCount,
      appliedFilterCount: where.appliedCount,
      kpi: {
        value,
        rowCount: filteredRowCount,
        aggregation: config.aggregation,
        columnName: yCol?.name,
        numberFormat: config.aggregation === 'count' || config.aggregation === 'count_distinct'
          ? 'plain'
          : yCol?.numberFormat,
        currencySymbol: config.aggregation === 'count' || config.aggregation === 'count_distinct'
          ? undefined
          : yCol?.currencySymbol,
        sparkline,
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
    const valCol = resolveColumn(colMap, config.sizeColumn);

    const xIdent =
      xCol.type === 'date'
        ? dateBucketExpr(xCol.storageName, config.dateGranularity ?? xCol.dateGranularity ?? 'month')
        : `CAST("${assertSafeStorageColumn(xCol.storageName)}" AS TEXT)`;
    const yIdent =
      yCol.type === 'date'
        ? dateBucketExpr(yCol.storageName, config.dateGranularity ?? yCol.dateGranularity ?? 'month')
        : `CAST("${assertSafeStorageColumn(yCol.storageName)}" AS TEXT)`;
    const valExpr = buildAggregateExpr(valCol ? config.aggregation : 'count', valCol);

    const heatWhere = appendCondition(
      where,
      `"${assertSafeStorageColumn(xCol.storageName)}" IS NOT NULL AND "${assertSafeStorageColumn(yCol.storageName)}" IS NOT NULL`,
    );

    const rows = appDb.db
      .prepare(
        `SELECT ${xIdent} AS x, ${yIdent} AS y, ${valExpr} AS val
         FROM "${safeTable}" ${heatWhere}
         GROUP BY x, y
         ORDER BY val DESC
         LIMIT 500`,
      )
      .all(...where.params) as Array<{ x: string; y: string; val: number }>;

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

    return {
      chartType: 'heatmap',
      filteredRowCount,
      appliedFilterCount: where.appliedCount,
      heatmapX: topX,
      heatmapY: topY,
      heatmapCells,
      yNumberFormat: valCol?.numberFormat,
      yCurrencySymbol: valCol?.currencySymbol,
    };
  }

  // 6. Grouped Categorical / Time-Series / Pie / Donut
  const xCol = resolveColumn(colMap, config.xColumn, 'X-axis / Category column')!;
  const yCol = resolveColumn(colMap, config.yColumn);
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
    const aggExpr = buildAggregateExpr(config.aggregation, yCol);
    const orderSql =
      sortBy === 'x_asc'
        ? 'ORDER BY x ASC'
        : sortBy === 'x_desc'
          ? 'ORDER BY x DESC'
          : sortBy === 'y_asc'
            ? 'ORDER BY y ASC'
            : 'ORDER BY y DESC';

    const rows = appDb.db
      .prepare(
        `SELECT ${xExpr} AS x, ${aggExpr} AS y
         FROM "${safeTable}" ${groupWhere}
         GROUP BY x
         ${orderSql}
         LIMIT ?`,
      )
      .all(...where.params, limit) as Array<{ x: string; y: number }>;

    return {
      chartType: config.chartType,
      filteredRowCount,
      appliedFilterCount: where.appliedCount,
      pieData: rows
        .map((r) => ({ name: String(r.x), value: roundNum(r.y) }))
        .filter((d) => d.value > 0),
      yNumberFormat: config.aggregation === 'count' ? 'plain' : yCol?.numberFormat,
      yCurrencySymbol: config.aggregation === 'count' ? undefined : yCol?.currencySymbol,
    };
  }

  // 6b. Split by Series Column (Multi-Series Line, Stacked Bar, Stacked Area, Grouped Bar)
  if (seriesCol && seriesCol.name !== xCol.name) {
    const aggExpr = buildAggregateExpr(config.aggregation, yCol);
    const sIdent = `CAST("${assertSafeStorageColumn(seriesCol.storageName)}" AS TEXT)`;
    const seriesWhere = appendCondition(
      where,
      `"${assertSafeStorageColumn(xCol.storageName)}" IS NOT NULL AND "${assertSafeStorageColumn(seriesCol.storageName)}" IS NOT NULL`,
    );

    const rows = appDb.db
      .prepare(
        `SELECT ${xExpr} AS x, ${sIdent} AS series, ${aggExpr} AS y
         FROM "${safeTable}" ${seriesWhere}
         GROUP BY x, series`,
      )
      .all(...where.params) as Array<{ x: string; series: string; y: number }>;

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

    return {
      chartType: config.chartType,
      filteredRowCount,
      appliedFilterCount: where.appliedCount,
      categories,
      series,
      yNumberFormat: config.aggregation === 'count' ? 'plain' : yCol?.numberFormat,
      yCurrencySymbol: config.aggregation === 'count' ? undefined : yCol?.currencySymbol,
    };
  }

  // 6c. Multi-Y columns (or Single Series)
  const resolvedYCols: Array<ColumnProfile | null> =
    config.yColumns && config.yColumns.length > 0
      ? config.yColumns.map((name) => resolveColumn(colMap, name, `Y-axis column "${name}"`))
      : [yCol];

  const selectYExprs = resolvedYCols.map(
    (col, idx) => `${buildAggregateExpr(config.aggregation, col)} AS y_${idx}`,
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

  const categories = rows.map((r) => String(r.x));
  const series: CategoricalSeriesData[] = resolvedYCols.map((col, idx) => ({
    name: col ? col.name : 'Count',
    values: rows.map((r) => {
      const val = r[`y_${idx}`];
      return val === null || val === undefined ? null : roundNum(val);
    }),
  }));

  const primaryY = resolvedYCols[0] ?? null;
  return {
    chartType: config.chartType,
    filteredRowCount,
    appliedFilterCount: where.appliedCount,
    categories,
    series,
    yNumberFormat: config.aggregation === 'count' ? 'plain' : primaryY?.numberFormat,
    yCurrencySymbol: config.aggregation === 'count' ? undefined : primaryY?.currencySymbol,
  };
}
