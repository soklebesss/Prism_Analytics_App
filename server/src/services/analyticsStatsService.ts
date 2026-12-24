import type {
  AnomalyDetectionRequest,
  AnomalyDetectionResult,
  ColumnProfile,
  CorrelationMatrixResult,
  CorrelationRequest,
  ForecastRequest,
  ForecastResult,
  KeyDriversRequest,
  KeyDriversResult,
} from '@prism/shared';
import type { AppDatabase } from '../db/database.js';
import {
  assertSafeStorageColumn,
  assertSafeTableName,
  type StoredDatasetRecord,
} from '../db/repository.js';
import { getSharedDuckDbWorker } from './duckdbBridge.js';
import { QueryValidationError } from './queryEngine.js';

export class AnalyticsStatsService {
  constructor(private readonly appDb: AppDatabase) {}

  private buildDatasetSourcePayload(dataset: StoredDatasetRecord): Record<string, unknown> {
    if (dataset.storageFormat === 'parquet' && dataset.parquetPath) {
      return {
        datasetId: dataset.id,
        storageFormat: 'parquet',
        parquetPath: dataset.parquetPath,
        columns: dataset.columns,
      };
    }

    if (this.appDb.dbPath && this.appDb.dbPath !== ':memory:') {
      return {
        datasetId: dataset.id,
        storageFormat: 'sqlite',
        sqliteDbPath: this.appDb.dbPath,
        tableName: dataset.tableName,
        columns: dataset.columns,
      };
    }

    // Fallback for in-memory SQLite tests: materialize rows into JSON payload
    const safeTable = assertSafeTableName(dataset.tableName);
    const selectCols = dataset.columns
      .map((c) => `"${assertSafeStorageColumn(c.storageName)}"`)
      .join(', ');
    const rawRows = this.appDb.db
      .prepare(`SELECT ${selectCols} FROM "${safeTable}" LIMIT 50000`)
      .all() as Record<string, unknown>[];
    const inlineRows = rawRows.map((raw) => {
      const out: Record<string, unknown> = {};
      for (const c of dataset.columns) {
        out[c.name] = raw[c.storageName] ?? null;
      }
      return out;
    });
    return {
      datasetId: dataset.id,
      storageFormat: 'sqlite',
      columns: dataset.columns,
      inlineRows,
    };
  }

  private requireColumn(dataset: StoredDatasetRecord, colName: string, label: string): ColumnProfile {
    const found = dataset.columns.find((c) => c.name === colName);
    if (!found) {
      throw new QueryValidationError(`${label} "${colName}" does not exist in this dataset.`);
    }
    return found;
  }

  private wrapWorkerError(err: unknown): never {
    const msg = err instanceof Error ? err.message : String(err);
    if (
      msg.includes('requires at least') ||
      msg.includes('does not exist') ||
      msg.includes('Missing required')
    ) {
      throw new QueryValidationError(msg);
    }
    throw err instanceof Error ? err : new Error(msg);
  }

  public async forecast(
    dataset: StoredDatasetRecord,
    req: ForecastRequest,
  ): Promise<ForecastResult> {
    const dateCol = this.requireColumn(dataset, req.dateColumn, 'Date column');
    if (req.valueColumn) {
      const valCol = this.requireColumn(dataset, req.valueColumn, 'Value column');
      const agg = req.aggregation ?? 'sum';
      if (agg !== 'count' && agg !== 'count_distinct' && valCol.type !== 'number') {
        throw new QueryValidationError(
          `Aggregation "${agg}" requires a numeric value column ("${valCol.name}" is ${valCol.type}).`,
        );
      }
    }

    const worker = getSharedDuckDbWorker();
    try {
      return await worker.analyzeForecast({
        ...this.buildDatasetSourcePayload(dataset),
        dateColumn: dateCol.name,
        valueColumn: req.valueColumn,
        aggregation: req.aggregation ?? 'sum',
        dateGranularity: req.dateGranularity ?? dateCol.dateGranularity ?? 'month',
        horizon: req.horizon ?? 6,
        seasonalPeriod: req.seasonalPeriod ?? null,
        filters: req.filters ?? [],
      });
    } catch (err) {
      this.wrapWorkerError(err);
    }
  }

  public async anomalies(
    dataset: StoredDatasetRecord,
    req: AnomalyDetectionRequest,
  ): Promise<AnomalyDetectionResult> {
    const dateCol = this.requireColumn(dataset, req.dateColumn, 'Date column');
    if (req.valueColumn) {
      const valCol = this.requireColumn(dataset, req.valueColumn, 'Value column');
      const agg = req.aggregation ?? 'sum';
      if (agg !== 'count' && agg !== 'count_distinct' && valCol.type !== 'number') {
        throw new QueryValidationError(
          `Aggregation "${agg}" requires a numeric value column ("${valCol.name}" is ${valCol.type}).`,
        );
      }
    }

    const worker = getSharedDuckDbWorker();
    try {
      return await worker.analyzeAnomalies({
        ...this.buildDatasetSourcePayload(dataset),
        dateColumn: dateCol.name,
        valueColumn: req.valueColumn,
        aggregation: req.aggregation ?? 'sum',
        dateGranularity: req.dateGranularity ?? dateCol.dateGranularity ?? 'day',
        windowSize: req.windowSize ?? 7,
        zThreshold: req.zThreshold ?? 2.5,
        iqrMultiplier: req.iqrMultiplier ?? 1.5,
        filters: req.filters ?? [],
      });
    } catch (err) {
      this.wrapWorkerError(err);
    }
  }

  public async correlations(
    dataset: StoredDatasetRecord,
    req: CorrelationRequest,
  ): Promise<CorrelationMatrixResult> {
    const numericCols = dataset.columns.filter((c) => c.type === 'number');
    let selectedCols: string[];
    if (req.columns && req.columns.length > 0) {
      selectedCols = req.columns.map((name) => {
        const col = this.requireColumn(dataset, name, 'Numeric column');
        if (col.type !== 'number') {
          throw new QueryValidationError(
            `Correlation analysis requires numeric columns ("${col.name}" is ${col.type}).`,
          );
        }
        return col.name;
      });
    } else {
      selectedCols = numericCols.slice(0, 15).map((c) => c.name);
    }

    if (selectedCols.length < 2) {
      throw new QueryValidationError(
        'Correlation analysis requires at least 2 numeric columns in the dataset.',
      );
    }

    if (req.xColumn) {
      this.requireColumn(dataset, req.xColumn, 'Regression X column');
      if (!selectedCols.includes(req.xColumn)) selectedCols.push(req.xColumn);
    }
    if (req.yColumn) {
      this.requireColumn(dataset, req.yColumn, 'Regression Y column');
      if (!selectedCols.includes(req.yColumn)) selectedCols.push(req.yColumn);
    }

    const worker = getSharedDuckDbWorker();
    try {
      return await worker.analyzeCorrelations({
        ...this.buildDatasetSourcePayload(dataset),
        targetColumns: selectedCols,
        method: req.method ?? 'pearson',
        xColumn: req.xColumn,
        yColumn: req.yColumn,
        filters: req.filters ?? [],
      });
    } catch (err) {
      this.wrapWorkerError(err);
    }
  }

  public async drivers(
    dataset: StoredDatasetRecord,
    req: KeyDriversRequest,
  ): Promise<KeyDriversResult> {
    const agg = req.aggregation ?? 'sum';
    if (req.metricColumn) {
      const mCol = this.requireColumn(dataset, req.metricColumn, 'Metric column');
      if (agg !== 'count' && mCol.type !== 'number') {
        throw new QueryValidationError(
          `Key Driver metric "${mCol.name}" must be numeric for "${agg}" aggregation.`,
        );
      }
    }

    let comparisonMode: 'period' | 'segment';
    let splitColumn: string;
    let baselineLabel: string | undefined;
    let comparisonLabel: string | undefined;
    let dateGranularity = req.dateGranularity ?? 'month';

    if (req.segmentColumn) {
      const segCol = this.requireColumn(dataset, req.segmentColumn, 'Segment column');
      comparisonMode = 'segment';
      splitColumn = segCol.name;
      baselineLabel = req.baselineSegment;
      comparisonLabel = req.comparisonSegment;
    } else if (req.dateColumn) {
      const dCol = this.requireColumn(dataset, req.dateColumn, 'Date column');
      comparisonMode = 'period';
      splitColumn = dCol.name;
      dateGranularity = req.dateGranularity ?? dCol.dateGranularity ?? 'month';
      baselineLabel = req.baselinePeriod;
      comparisonLabel = req.comparisonPeriod;
    } else {
      // Auto-pick first date column, or fallback to first categorical column
      const firstDate = dataset.columns.find((c) => c.type === 'date');
      if (firstDate) {
        comparisonMode = 'period';
        splitColumn = firstDate.name;
        dateGranularity = req.dateGranularity ?? firstDate.dateGranularity ?? 'month';
        baselineLabel = req.baselinePeriod;
        comparisonLabel = req.comparisonPeriod;
      } else {
        const firstCat = dataset.columns.find(
          (c) => (c.type === 'category' || c.type === 'boolean') && c.distinctCount >= 2,
        );
        if (!firstCat) {
          throw new QueryValidationError(
            'Key Driver analysis requires a date column or a categorical segment column with at least 2 distinct values.',
          );
        }
        comparisonMode = 'segment';
        splitColumn = firstCat.name;
        baselineLabel = req.baselineSegment;
        comparisonLabel = req.comparisonSegment;
      }
    }

    let dimensionColumns: string[];
    if (req.dimensionColumns && req.dimensionColumns.length > 0) {
      dimensionColumns = req.dimensionColumns
        .map((d) => this.requireColumn(dataset, d, 'Dimension column').name)
        .filter((d) => d !== splitColumn && d !== req.metricColumn);
    } else {
      dimensionColumns = dataset.columns
        .filter(
          (c) =>
            c.name !== splitColumn &&
            c.name !== req.metricColumn &&
            (c.type === 'category' || c.type === 'boolean' || (c.type === 'text' && c.distinctCount <= 100)) &&
            c.distinctCount >= 2 &&
            c.distinctCount <= 200,
        )
        .sort((a, b) => a.distinctCount - b.distinctCount)
        .slice(0, 6)
        .map((c) => c.name);
    }

    const worker = getSharedDuckDbWorker();
    try {
      return await worker.analyzeDrivers({
        ...this.buildDatasetSourcePayload(dataset),
        metricColumn: req.metricColumn,
        aggregation: agg,
        comparisonMode,
        splitColumn,
        dateGranularity,
        baselineLabel,
        comparisonLabel,
        dimensionColumns,
        topN: req.topN ?? 10,
        filters: req.filters ?? [],
      });
    } catch (err) {
      this.wrapWorkerError(err);
    }
  }
}
