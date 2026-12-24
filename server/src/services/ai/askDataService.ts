import crypto from 'node:crypto';
import type {
  AggregationType,
  AskDataRequest,
  AskDataResponse,
  ChartConfig,
  ChartQueryResult,
  ChartType,
  ColumnProfile,
  NumberFormatHint,
} from '@prism/shared';
import type { AiSettingsRepository } from '../../db/aiSettingsRepository.js';
import type { AiUsageRepository } from '../../db/aiUsageRepository.js';
import type { AppDatabase } from '../../db/database.js';
import { MetricsRepository } from '../../db/metricsRepository.js';
import type { QueryLabRepository } from '../../db/queryLabRepository.js';
import type { AnalyticsRepository } from '../../db/repository.js';
import {
  QueryLabService,
  QueryLabValidationError,
  validateDuckDbReadOnlySql,
} from '../queryLabService.js';
import type { LlmClient, LlmRuntimeConfig } from './llmClient.js';

interface LlmAskPlan {
  sql: string;
  explanation?: string;
  keyTakeaway?: string;
  chart?: {
    chartType?: string;
    title?: string;
    subtitle?: string;
    xColumn?: string;
    yColumn?: string;
    seriesColumn?: string;
    aggregation?: string;
  };
}

const ALLOWED_COPILOT_CHARTS = new Set<ChartType>([
  'bar',
  'horizontal_bar',
  'stacked_bar',
  'line',
  'area',
  'pie',
  'donut',
  'scatter',
  'kpi',
  'table',
]);

function extractJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  // Strip optional markdown code fences
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenceMatch?.[1] ?? trimmed).trim();

  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall back to first {...} block
  }

  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const slice = candidate.slice(firstBrace, lastBrace + 1);
    const parsed = JSON.parse(slice);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  }
  throw new Error('AI response did not contain a valid JSON plan object.');
}

function isNumericDuckDbType(dtype: string): boolean {
  const u = dtype.toUpperCase();
  return (
    u.includes('INT') ||
    u.includes('DOUBLE') ||
    u.includes('FLOAT') ||
    u.includes('DECIMAL') ||
    u.includes('NUMERIC') ||
    u.includes('REAL') ||
    u.includes('NUMBER') ||
    u.includes('BIGINT') ||
    u.includes('HUGEINT')
  );
}

function isDateDuckDbType(dtype: string): boolean {
  const u = dtype.toUpperCase();
  return u.includes('DATE') || u.includes('TIME');
}

function inferNumberFormatFromColName(name: string): {
  numberFormat?: NumberFormatHint;
  currencySymbol?: string;
} {
  const lower = name.toLowerCase();
  if (/(^|[_\s])(pct|percent|rate|ratio|margin|share|roi)($|[_\s])/.test(lower)) {
    return { numberFormat: 'percent' };
  }
  if (/(^|[_\s])(price|cost|rev|revenue|sales|amount|profit|spend|income|usd|total|arr|mrr)($|[_\s])/.test(lower)) {
    return { numberFormat: 'currency', currencySymbol: '$' };
  }
  return { numberFormat: 'plain' };
}

function toFiniteNumber(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? Number(n.toFixed(4)) : null;
}

/**
 * Deterministically converts verified DuckDB query output rows into a ready-to-render
 * Prism ChartConfig + ChartQueryResult (never relying on LLM-fabricated numbers).
 */
export function buildVerifiedChartFromRows(
  question: string,
  planChart: LlmAskPlan['chart'] | undefined,
  columns: Array<{ name: string; type: string }>,
  rows: Record<string, unknown>[],
): { chartConfig: ChartConfig; chartResult: ChartQueryResult | null } {
  const title = (planChart?.title?.trim() || question.slice(0, 90)).slice(0, 140);
  const subtitle = planChart?.subtitle?.trim() || undefined;
  const colNames = columns.map((c) => c.name);
  const colSet = new Set(colNames);

  const numericCols = columns.filter((c) => {
    if (isNumericDuckDbType(c.type)) return true;
    // Also detect numeric values even if DuckDB returned string/unknown type
    const sample = rows.slice(0, 10).map((r) => r[c.name]).filter((v) => v !== null && v !== undefined);
    return sample.length > 0 && sample.every((v) => typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))));
  });
  const numericSet = new Set(numericCols.map((c) => c.name));
  const nonNumericCols = columns.filter((c) => !numericSet.has(c.name));
  const dateCols = columns.filter((c) => isDateDuckDbType(c.type) || /date|month|quarter|year|week|day/i.test(c.name));

  // Choose chart type
  let chartType: ChartType =
    planChart?.chartType && ALLOWED_COPILOT_CHARTS.has(planChart.chartType as ChartType)
      ? (planChart.chartType as ChartType)
      : 'table';

  if (rows.length === 0) {
    return {
      chartConfig: { chartType: 'table', title, subtitle, aggregation: 'sum' },
      chartResult: null,
    };
  }

  // Single scalar value -> KPI
  if (rows.length === 1 && numericCols.length >= 1 && (columns.length === 1 || chartType === 'kpi')) {
    const yCol =
      planChart?.yColumn && numericSet.has(planChart.yColumn)
        ? planChart.yColumn
        : numericCols[0]!.name;
    const val = toFiniteNumber(rows[0]![yCol]);
    const fmt = inferNumberFormatFromColName(yCol);
    const cfg: ChartConfig = {
      chartType: 'kpi',
      title,
      subtitle,
      yColumn: yCol,
      aggregation: 'sum',
    };
    return {
      chartConfig: cfg,
      chartResult: {
        chartType: 'kpi',
        filteredRowCount: rows.length,
        appliedFilterCount: 0,
        kpi: {
          value: val,
          rowCount: rows.length,
          aggregation: 'sum',
          columnName: yCol,
          numberFormat: fmt.numberFormat,
          currencySymbol: fmt.currencySymbol,
        },
        yNumberFormat: fmt.numberFormat,
        yCurrencySymbol: fmt.currencySymbol,
      },
    };
  }

  // Fallback heuristics if LLM picked an incompatible chart type
  if (chartType === 'kpi' && rows.length > 1) {
    chartType = dateCols.length > 0 ? 'line' : 'bar';
  }
  if (chartType === 'table' && columns.length >= 2 && numericCols.length >= 1 && rows.length <= 200) {
    // Keep table only if explicitly requested or >3 non-numeric dimensions
    if (planChart?.chartType !== 'table' && nonNumericCols.length >= 1) {
      chartType = dateCols.length > 0 ? 'line' : rows.length <= 8 ? 'bar' : 'bar';
    }
  }

  // Scatter plot: requires 2 numeric columns
  if (chartType === 'scatter' && numericCols.length >= 2) {
    const xCol =
      planChart?.xColumn && numericSet.has(planChart.xColumn)
        ? planChart.xColumn
        : numericCols[0]!.name;
    const yCol =
      planChart?.yColumn && numericSet.has(planChart.yColumn) && planChart.yColumn !== xCol
        ? planChart.yColumn
        : numericCols.find((c) => c.name !== xCol)!.name;
    const seriesCol =
      planChart?.seriesColumn && colSet.has(planChart.seriesColumn)
        ? planChart.seriesColumn
        : undefined;
    const fmt = inferNumberFormatFromColName(yCol);

    const seriesNamesSet = new Set<string>();
    const scatterPoints = rows
      .map((r) => {
        const x = toFiniteNumber(r[xCol]);
        const y = toFiniteNumber(r[yCol]);
        if (x === null || y === null) return null;
        const s = seriesCol ? String(r[seriesCol] ?? 'Other') : 'Points';
        seriesNamesSet.add(s);
        return { x, y, series: s };
      })
      .filter((p): p is { x: number; y: number; series: string } => p !== null);

    return {
      chartConfig: {
        chartType: 'scatter',
        title,
        subtitle,
        xColumn: xCol,
        yColumn: yCol,
        seriesColumn: seriesCol,
        aggregation: 'sum',
      },
      chartResult: {
        chartType: 'scatter',
        filteredRowCount: rows.length,
        appliedFilterCount: 0,
        scatterPoints,
        scatterSeriesNames: Array.from(seriesNamesSet),
        yNumberFormat: fmt.numberFormat,
        yCurrencySymbol: fmt.currencySymbol,
      },
    };
  }

  // Categorical / Time-Series / Pie / Donut
  if (chartType !== 'table' && numericCols.length >= 1 && columns.length >= 2) {
    const yCol =
      planChart?.yColumn && numericSet.has(planChart.yColumn)
        ? planChart.yColumn
        : numericCols[0]!.name;
    const xCol =
      planChart?.xColumn && colSet.has(planChart.xColumn) && planChart.xColumn !== yCol
        ? planChart.xColumn
        : (nonNumericCols[0]?.name ?? columns.find((c) => c.name !== yCol)!.name);
    const seriesCol =
      planChart?.seriesColumn &&
      colSet.has(planChart.seriesColumn) &&
      planChart.seriesColumn !== xCol &&
      planChart.seriesColumn !== yCol
        ? planChart.seriesColumn
        : undefined;
    const fmt = inferNumberFormatFromColName(yCol);
    const agg: AggregationType = 'sum';

    if (chartType === 'pie' || chartType === 'donut') {
      const pieData = rows.slice(0, 15).map((r) => ({
        name: String(r[xCol] ?? '(Null)'),
        value: toFiniteNumber(r[yCol]) ?? 0,
      }));
      return {
        chartConfig: {
          chartType,
          title,
          subtitle,
          xColumn: xCol,
          yColumn: yCol,
          aggregation: agg,
        },
        chartResult: {
          chartType,
          filteredRowCount: rows.length,
          appliedFilterCount: 0,
          pieData,
          yNumberFormat: fmt.numberFormat,
          yCurrencySymbol: fmt.currencySymbol,
        },
      };
    }

    if (seriesCol) {
      const catOrder: string[] = [];
      const catSeen = new Set<string>();
      const seriesOrder: string[] = [];
      const seriesSeen = new Set<string>();
      const cellMap = new Map<string, number>();

      for (const r of rows) {
        const cx = String(r[xCol] ?? '(Null)');
        const cs = String(r[seriesCol] ?? 'Other');
        if (!catSeen.has(cx)) {
          catSeen.add(cx);
          catOrder.push(cx);
        }
        if (!seriesSeen.has(cs)) {
          seriesSeen.add(cs);
          seriesOrder.push(cs);
        }
        const v = toFiniteNumber(r[yCol]);
        if (v !== null) {
          const key = `${cs}\0${cx}`;
          cellMap.set(key, (cellMap.get(key) ?? 0) + v);
        }
      }

      return {
        chartConfig: {
          chartType,
          title,
          subtitle,
          xColumn: xCol,
          yColumn: yCol,
          seriesColumn: seriesCol,
          aggregation: agg,
        },
        chartResult: {
          chartType,
          filteredRowCount: rows.length,
          appliedFilterCount: 0,
          categories: catOrder,
          series: seriesOrder.slice(0, 10).map((sName) => ({
            name: sName,
            values: catOrder.map((cx) => cellMap.get(`${sName}\0${cx}`) ?? null),
          })),
          yNumberFormat: fmt.numberFormat,
          yCurrencySymbol: fmt.currencySymbol,
        },
      };
    }

    // Single-series bar / horizontal_bar / line / area
    const categories = rows.map((r) => String(r[xCol] ?? '(Null)'));
    const values = rows.map((r) => toFiniteNumber(r[yCol]));
    return {
      chartConfig: {
        chartType,
        title,
        subtitle,
        xColumn: xCol,
        yColumn: yCol,
        aggregation: agg,
      },
      chartResult: {
        chartType,
        filteredRowCount: rows.length,
        appliedFilterCount: 0,
        categories,
        series: [{ name: yCol, values }],
        yNumberFormat: fmt.numberFormat,
        yCurrencySymbol: fmt.currencySymbol,
      },
    };
  }

  // Fallback: verified Table view
  const profileCols: ColumnProfile[] = columns.map((c, idx) => ({
    name: c.name,
    storageName: `c_${idx}`,
    type: isNumericDuckDbType(c.type) ? 'number' : isDateDuckDbType(c.type) ? 'date' : 'text',
    nullCount: 0,
    nonNullCount: rows.length,
    distinctCount: rows.length,
    sampleValues: [],
  }));
  return {
    chartConfig: { chartType: 'table', title, subtitle, aggregation: 'sum' },
    chartResult: {
      chartType: 'table',
      filteredRowCount: rows.length,
      appliedFilterCount: 0,
      table: {
        columns: profileCols,
        rows: rows.slice(0, 100),
        totalRows: rows.length,
        page: 1,
        pageSize: 100,
      },
    },
  };
}

export class AskDataService {
  private readonly metricsRepo: MetricsRepository;

  constructor(
    appDb: AppDatabase,
    private readonly repo: AnalyticsRepository,
    private readonly aiSettingsRepo: AiSettingsRepository,
    private readonly aiUsageRepo: AiUsageRepository,
    private readonly queryLabRepo: QueryLabRepository,
    private readonly queryLabService: QueryLabService,
    private readonly llmClient: LlmClient,
  ) {
    this.metricsRepo = new MetricsRepository(appDb);
  }

  private buildSafeSchemaPacket(
    datasetIds: string[] | undefined,
    privacyMode: boolean,
  ): {
    schemaJson: string;
    sqlTableNames: string[];
  } {
    const allTables = this.queryLabService.listTables();
    const scopedTables =
      datasetIds && datasetIds.length > 0
        ? allTables.filter((t) => datasetIds.includes(t.datasetId))
        : allTables;

    if (scopedTables.length === 0) {
      throw new QueryLabValidationError(
        'No datasets are available in the workspace. Connect a dataset before asking a question.',
      );
    }

    const sqlNameById = new Map(scopedTables.map((t) => [t.datasetId, t.sqlName]));

    const tablesPayload = scopedTables.map((tbl) => {
      const detail = this.repo.getDatasetDetail(tbl.datasetId);
      const metrics = this.metricsRepo.listByDataset(tbl.datasetId);

      const columns = (detail?.columns ?? []).map((col) => {
        const isPii = Boolean(col.isPii);
        const colInfo: Record<string, unknown> = {
          name: col.name,
          type: col.type,
          distinctCount: col.distinctCount,
          nullCount: col.nullCount,
        };
        if (col.alias) colInfo.alias = col.alias;
        if (col.description) colInfo.description = col.description;
        if (col.numberFormat) colInfo.numberFormat = col.numberFormat;

        if (isPii) {
          colInfo.isPii = true;
          colInfo.piiNotice = 'PII_REDACTED_DO_NOT_EXACT_FILTER';
        } else {
          // Strictly NEVER send raw dataset rows.
          // Numeric/date bounds are aggregate metadata; low-cardinality category labels only when NOT in Schema-Only Privacy Mode.
          if ((col.type === 'number' || col.type === 'date') && (col.min !== undefined || col.max !== undefined)) {
            colInfo.min = col.min;
            colInfo.max = col.max;
          }
          if (
            !privacyMode &&
            (col.type === 'category' || col.type === 'boolean') &&
            col.distinctCount <= 25 &&
            col.sampleValues.length > 0
          ) {
            colInfo.knownCategories = col.sampleValues.slice(0, 12);
          }
        }
        return colInfo;
      });

      return {
        sqlTableName: tbl.sqlName,
        datasetName: tbl.datasetName,
        rowCount: tbl.rowCount,
        columns,
        calculatedMetrics: metrics.map((m) => ({
          name: m.name,
          label: m.label,
          expression: m.expression,
          description: m.description,
        })),
      };
    });

    const relationships = this.queryLabRepo
      .listRelationships()
      .filter((r) => sqlNameById.has(r.leftDatasetId) && sqlNameById.has(r.rightDatasetId))
      .map((r) => ({
        leftTable: sqlNameById.get(r.leftDatasetId),
        leftColumn: r.leftColumn,
        rightTable: sqlNameById.get(r.rightDatasetId),
        rightColumn: r.rightColumn,
        joinType: r.joinType,
      }));

    return {
      schemaJson: JSON.stringify(
        {
          privacyModeSchemaOnly: privacyMode,
          tables: tablesPayload,
          relationships,
        },
        null,
        2,
      ),
      sqlTableNames: scopedTables.map((t) => t.sqlName),
    };
  }

  public async ask(req: AskDataRequest): Promise<AskDataResponse> {
    const resolved = this.aiSettingsRepo.getResolvedSettings();
    const privacyModeApplied = req.privacyMode ?? resolved.privacy_mode_schema_only;
    const { schemaJson, sqlTableNames } = this.buildSafeSchemaPacket(
      req.datasetIds,
      privacyModeApplied,
    );

    const primary: LlmRuntimeConfig = {
      mode: resolved.mode,
      provider: resolved.provider,
      model: resolved.model,
      base_url: resolved.base_url,
      api_key: resolved.api_key,
    };
    const fallback: LlmRuntimeConfig | null = resolved.fallback
      ? {
          mode: resolved.fallback.mode,
          provider: resolved.fallback.provider,
          model: resolved.fallback.model,
          base_url: resolved.fallback.base_url,
          api_key: resolved.fallback.api_key,
        }
      : null;

    const systemPrompt = [
      'You are Prism Analytics Copilot — a zero-hallucination DuckDB SQL & BI planner.',
      'You NEVER fabricate numbers or invent columns. You write a single safe, read-only DuckDB SELECT (or WITH ... SELECT) query against the provided workspace tables.',
      'Rules:',
      '1. Query ONLY the listed `sqlTableName` identifiers. Never use read_csv, read_parquet, httpfs, ATTACH, PRAGMA, INSERT, UPDATE, DELETE, DROP, or multiple statements.',
      '2. Double-quote column names that contain spaces or special characters (e.g. "Order Date").',
      '3. For date grouping in DuckDB use strftime(TRY_CAST(col AS TIMESTAMP), \'%Y-%m\') or substr(CAST(col AS VARCHAR), 1, 7).',
      '4. Always return a single strict JSON object with keys:',
      '   {"sql": string, "explanation": string, "keyTakeaway": string, "chart": {"chartType": "bar"|"horizontal_bar"|"line"|"area"|"pie"|"donut"|"scatter"|"kpi"|"table", "title": string, "subtitle"?: string, "xColumn"?: string, "yColumn"?: string, "seriesColumn"?: string}}',
      '5. `xColumn`, `yColumn`, and `seriesColumn` in `chart` MUST match exact output column aliases of your SELECT clause.',
      '6. Limit aggregated results sensibly (e.g. ORDER BY metric DESC LIMIT 25, or chronological ORDER BY period ASC for time series).',
    ].join('\n');

    const askId = `ask_${crypto.randomBytes(6).toString('hex')}`;
    const maxAttempts = 3; // 1 initial + up to 2 deterministic self-repair retries
    let lastError = '';
    let lastBadSql = '';
    let lastProvider = primary.provider;
    let lastModel = primary.model;
    let usedFallback = false;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const userPrompt =
        attempt === 1
          ? `Workspace Schema (metadata only — no raw rows):\n${schemaJson}\n\nUser Question:\n${req.question}\n\nReturn ONLY the JSON object.`
          : `Workspace Schema:\n${schemaJson}\n\nUser Question:\n${req.question}\n\nPrevious SQL Attempt Failed:\nSQL:\n${lastBadSql}\n\nError:\n${lastError}\n\nFix the SQL and column names strictly using the schema above. Return ONLY the corrected JSON object.`;

      const llmRes = await this.llmClient.completeWithFallback(
        primary,
        fallback,
        {
          systemPrompt,
          userPrompt,
          temperature: 0,
          jsonMode: true,
          maxTokens: 2048,
        },
        {
          usageRepo: this.aiUsageRepo,
          jobId: askId,
          operation: attempt === 1 ? 'ask_data_plan' : `ask_data_repair_${attempt - 1}`,
          maxTokensPerJob: resolved.max_tokens_per_job,
        },
      );

      lastProvider = llmRes.provider;
      lastModel = llmRes.model;
      usedFallback = usedFallback || Boolean(llmRes.usedFallback);

      try {
        const parsed = extractJsonObject(llmRes.content) as unknown as LlmAskPlan;
        if (!parsed.sql || typeof parsed.sql !== 'string' || !parsed.sql.trim()) {
          throw new Error('Planner JSON omitted the required "sql" field.');
        }

        lastBadSql = parsed.sql.trim();
        const cleanedSql = validateDuckDbReadOnlySql(lastBadSql);
        const execResult = await this.queryLabService.executeSql({
          sql: cleanedSql,
          limit: req.maxRows ?? 500,
          timeoutMs: 15_000,
        });

        const tablesUsed = sqlTableNames.filter((t) =>
          new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(cleanedSql),
        );

        const { chartConfig, chartResult } = buildVerifiedChartFromRows(
          req.question,
          parsed.chart,
          execResult.columns,
          execResult.rows,
        );

        // Compute deterministic key takeaway grounded strictly in verified rows
        const returnedCount = execResult.rows.length;
        const takeaway =
          parsed.keyTakeaway?.trim() ||
          (returnedCount === 0
            ? 'The query executed cleanly and returned 0 matching rows.'
            : `Verified ${returnedCount.toLocaleString()} result row${returnedCount === 1 ? '' : 's'} in ${execResult.durationMs}ms.`);

        return {
          question: req.question,
          sql: cleanedSql,
          explanation:
            parsed.explanation?.trim() ||
            'Generated a read-only DuckDB query from your workspace schema and executed it deterministically.',
          keyTakeaway: takeaway,
          attempts: attempt,
          providerUsed: lastProvider,
          modelUsed: lastModel,
          usedFallback,
          privacyModeApplied,
          tablesUsed,
          columns: execResult.columns,
          rows: execResult.rows,
          totalReturned: returnedCount,
          truncated: execResult.truncated,
          durationMs: execResult.durationMs,
          chartConfig,
          chartResult,
        };
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (attempt === maxAttempts) {
          throw new QueryLabValidationError(
            `Ask Your Data failed after ${maxAttempts} attempts. Last error: ${lastError}`,
          );
        }
      }
    }

    throw new QueryLabValidationError('Ask Your Data did not complete.');
  }
}
