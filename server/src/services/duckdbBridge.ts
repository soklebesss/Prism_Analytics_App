import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import type {
  AnomalyDetectionResult,
  ChartAnomalyMarker,
  ChartForecastOverlay,
  ChartQueryRequest,
  ChartQueryResult,
  ChartTrendlineOverlay,
  ColumnProfile,
  ColumnValuesResponse,
  CorrelationMatrixResult,
  DataQualityReport,
  DatasetVersionColumnDiff,
  DatasetVersionControlTotalShift,
  FilterCondition,
  ForecastResult,
  KeyDriversResult,
  QueryLabExecuteResult,
  RelationshipSuggestion,
  ScatterPoint,
  TableQueryResult,
} from '@prism/shared';
import { CURATION_ENGINE_DIR, resolvePythonExecutable } from './curation/pythonBridge.js';

interface PendingRequest {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Long-lived persistent Python DuckDB JSON-RPC worker bridge.
 * Avoids ~400ms Python startup overhead per chart query while keeping zero native Node C++ deps.
 */
export class DuckDbWorkerClient {
  private child: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private disposed = false;

  private ensureStarted(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return this.child;
    }
    this.disposed = false;
    const pythonBin = resolvePythonExecutable();
    const workerScript = path.join(CURATION_ENGINE_DIR, 'analytics_worker.py');

    // Stripped env — NEVER forward API keys or ANALYTICS_SECRET_KEY to Python!
    const safeEnv: NodeJS.ProcessEnv = {
      PYTHONIOENCODING: 'utf-8',
      PYTHONUNBUFFERED: '1',
    };
    for (const key of [
      'PATH',
      'Path',
      'SYSTEMROOT',
      'SystemRoot',
      'WINDIR',
      'TEMP',
      'TMP',
      'HOME',
      'USERPROFILE',
    ]) {
      if (process.env[key]) safeEnv[key] = process.env[key];
    }

    const proc = spawn(pythonBin, [workerScript], {
      cwd: CURATION_ENGINE_DIR,
      env: safeEnv,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // Prevent an idle worker from keeping short-lived CLI/test processes alive unnecessarily
    proc.unref();

    const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      let parsed: { id?: number; ok?: boolean; result?: unknown; error?: string };
      try {
        parsed = JSON.parse(line) as { id?: number; ok?: boolean; result?: unknown; error?: string };
      } catch {
        return;
      }
      if (typeof parsed.id !== 'number') return;
      const entry = this.pending.get(parsed.id);
      if (!entry) return;
      this.pending.delete(parsed.id);
      clearTimeout(entry.timer);
      if (parsed.ok) {
        entry.resolve(parsed.result);
      } else {
        entry.reject(new Error(parsed.error || 'DuckDB worker query failed.'));
      }
    });

    const stderrChunks: string[] = [];
    proc.stderr.on('data', (chunk: Buffer) => {
      stderrChunks.push(chunk.toString('utf8'));
      if (stderrChunks.length > 20) stderrChunks.shift();
    });

    proc.on('exit', (code) => {
      this.rl?.close();
      this.rl = null;
      if (this.child === proc) {
        this.child = null;
      }
      const errMsg = stderrChunks.join('').trim() || `DuckDB worker exited with code ${code ?? -1}.`;
      for (const [id, pending] of this.pending.entries()) {
        clearTimeout(pending.timer);
        pending.reject(new Error(errMsg));
        this.pending.delete(id);
      }
    });

    this.child = proc;
    this.rl = rl;
    return proc;
  }

  public call<T = unknown>(
    action: string,
    params: Record<string, unknown> = {},
    timeoutMs = 45_000,
  ): Promise<T> {
    if (this.disposed) {
      this.disposed = false;
    }
    const proc = this.ensureStarted();
    const id = this.nextId++;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`DuckDB worker timed out after ${Math.round(timeoutMs / 1000)}s on "${action}".`));
        // Restart worker cleanly if stuck on a runaway query
        this.shutdown();
      }, timeoutMs);

      this.pending.set(id, {
        resolve: resolve as (val: unknown) => void,
        reject,
        timer,
      });

      try {
        proc.stdin.write(`${JSON.stringify({ id, action, params })}\n`, 'utf8');
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  public ping(): Promise<{ ok: boolean; duckdb_version: string }> {
    return this.call('ping', {}, 15_000);
  }

  public profileParquet(
    parquetPath: string,
  ): Promise<{ rowCount: number; columns: ColumnProfile[] }> {
    return this.call('profile_parquet', { parquetPath }, 60_000);
  }

  public queryChart(
    parquetPath: string,
    columns: ColumnProfile[],
    request: ChartQueryRequest,
    compiledMetrics?: Record<
      string,
      {
        duckdbSql: string;
        isAggregate: boolean;
        numberFormat?: string;
        currencySymbol?: string | null;
        label?: string;
      }
    >,
  ): Promise<ChartQueryResult> {
    return this.call(
      'query_chart',
      { parquetPath, columns, request, compiledMetrics: compiledMetrics ?? {} },
      45_000,
    );
  }

  public getCohortPairs(
    parquetPath: string,
    columns: ColumnProfile[],
    params: {
      dateColumn: string;
      entityColumn: string;
      granularity: 'day' | 'week' | 'month';
      widgetFilters?: FilterCondition[];
      externalFilters?: FilterCondition[];
    },
  ): Promise<{ filteredRowCount: number; appliedFilterCount: number; pairs: Array<{ entity: string; period: string }> }> {
    return this.call('cohort_pairs', { parquetPath, columns, ...params }, 45_000);
  }

  public getRows(
    parquetPath: string,
    columns: ColumnProfile[],
    options: {
      page?: number;
      pageSize?: number;
      sortBy?: string;
      sortDir?: 'asc' | 'desc';
      search?: string;
      filters?: FilterCondition[];
      maskPii?: boolean;
    },
  ): Promise<TableQueryResult> {
    return this.call('get_rows', { parquetPath, columns, ...options }, 30_000);
  }

  public getColumnValues(
    parquetPath: string,
    columns: ColumnProfile[],
    columnName: string,
    search?: string,
  ): Promise<ColumnValuesResponse> {
    return this.call('get_column_values', { parquetPath, columns, columnName, search }, 20_000);
  }

  public qualityScan(params: {
    datasetId: string;
    datasetName: string;
    storageFormat: 'sqlite' | 'parquet';
    parquetPath?: string | null;
    sqliteDbPath?: string;
    tableName?: string;
    columns: ColumnProfile[];
    otherDatasets: Array<{
      datasetId: string;
      datasetName: string;
      storageFormat: 'sqlite' | 'parquet';
      parquetPath?: string | null;
      sqliteDbPath?: string;
      tableName?: string;
      columns: ColumnProfile[];
    }>;
  }): Promise<DataQualityReport> {
    return this.call('quality_scan', params, 60_000);
  }

  public exportParquetRows(params: {
    parquetPath: string;
    columns: ColumnProfile[];
    outputPath: string;
    format: 'parquet' | 'csv' | 'json';
    search?: string;
    sortBy?: string;
    sortDir?: 'asc' | 'desc';
  }): Promise<{ ok: boolean; outputPath: string }> {
    return this.call('export_parquet_rows', params, 60_000);
  }

  public queryLab(params: {
    sql: string;
    datasets: Array<{
      datasetId: string;
      datasetName: string;
      sqlName: string;
      storageFormat: 'sqlite' | 'parquet';
      parquetPath?: string | null;
      sqliteDbPath?: string;
      tableName?: string;
      columns: ColumnProfile[];
    }>;
    limit?: number;
    timeoutMs?: number;
  }): Promise<QueryLabExecuteResult> {
    const rpcTimeout = Math.max(10_000, (params.timeoutMs ?? 15_000) + 10_000);
    return this.call('query_lab', params, rpcTimeout);
  }

  public materializeQuery(params: {
    sql: string;
    datasets: Array<{
      datasetId: string;
      datasetName: string;
      sqlName: string;
      storageFormat: 'sqlite' | 'parquet';
      parquetPath?: string | null;
      sqliteDbPath?: string;
      tableName?: string;
      columns: ColumnProfile[];
    }>;
    outputPath: string;
    maxRows?: number;
    timeoutMs?: number;
  }): Promise<{ ok: boolean; outputPath: string; rowCount: number; durationMs: number }> {
    const rpcTimeout = Math.max(20_000, (params.timeoutMs ?? 30_000) + 15_000);
    return this.call('materialize_query', params, rpcTimeout);
  }

  public suggestRelationships(params: {
    datasets: Array<{
      datasetId: string;
      datasetName: string;
      sqlName: string;
      storageFormat: 'sqlite' | 'parquet';
      parquetPath?: string | null;
      sqliteDbPath?: string;
      tableName?: string;
      columns: ColumnProfile[];
    }>;
  }): Promise<{ suggestions: RelationshipSuggestion[] }> {
    return this.call('suggest_relationships', params, 45_000);
  }

  public snapshotSqliteToParquet(params: {
    sqliteDbPath: string;
    tableName: string;
    columns: ColumnProfile[];
    outputPath: string;
  }): Promise<{ ok: boolean; outputPath: string; sizeBytes: number }> {
    return this.call('snapshot_sqlite_to_parquet', params, 45_000);
  }

  public diffParquets(params: {
    fromParquetPath: string;
    toParquetPath: string;
  }): Promise<{
    fromRows: number;
    toRows: number;
    rowDelta: number;
    rowDeltaPct: number | null;
    addedColumns: string[];
    removedColumns: string[];
    typeChangedColumns: DatasetVersionColumnDiff[];
    columnDiffs: DatasetVersionColumnDiff[];
    controlTotalShifts: DatasetVersionControlTotalShift[];
  }> {
    return this.call('diff_parquets', params, 45_000);
  }

  public analyzeForecast(params: Record<string, unknown>): Promise<ForecastResult> {
    return this.call('analyze_forecast', params, 45_000);
  }

  public analyzeAnomalies(params: Record<string, unknown>): Promise<AnomalyDetectionResult> {
    return this.call('analyze_anomalies', params, 45_000);
  }

  public analyzeCorrelations(params: Record<string, unknown>): Promise<CorrelationMatrixResult> {
    return this.call('analyze_correlations', params, 45_000);
  }

  public analyzeDrivers(params: Record<string, unknown>): Promise<KeyDriversResult> {
    return this.call('analyze_drivers', params, 45_000);
  }

  public computeChartOverlays(params: {
    chartType: string;
    showTrendline?: boolean;
    showAnomalies?: boolean;
    forecastHorizon?: number;
    dateGranularity?: string;
    categories?: string[];
    values?: Array<number | null>;
    scatterPoints?: ScatterPoint[];
  }): Promise<{
    trendline?: ChartTrendlineOverlay;
    anomalies?: ChartAnomalyMarker[];
    forecastOverlay?: ChartForecastOverlay;
  }> {
    return this.call('compute_chart_overlays', params, 20_000);
  }

  public inspectDuckDbFile(params: {
    duckdbPath: string;
    tableName?: string;
    maxRows?: number;
  }): Promise<{
    tables: string[];
    selectedTable: string;
    columns: string[];
    rows: Record<string, unknown>[];
    totalPreviewRows: number;
  }> {
    return this.call('inspect_duckdb_file', params, 30_000);
  }

  public exportDuckDbTableToParquet(params: {
    duckdbPath: string;
    tableName?: string;
    outputPath: string;
  }): Promise<{
    ok: boolean;
    selectedTable: string;
    tables: string[];
    outputPath: string;
    rowCount: number;
  }> {
    return this.call('export_duckdb_table_to_parquet', params, 60_000);
  }

  public concatParquets(params: {
    baseParquetPath: string;
    outputPath: string;
    appendParquetPath?: string;
    appendRows?: Record<string, unknown>[];
  }): Promise<{ ok: boolean; outputPath: string; rowCount: number }> {
    return this.call('concat_parquets', params, 60_000);
  }

  public shutdown(): void {
    this.disposed = true;
    for (const [id, pending] of this.pending.entries()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('DuckDB worker shut down.'));
      this.pending.delete(id);
    }
    this.rl?.close();
    this.rl = null;
    if (this.child) {
      try {
        this.child.stdin.end();
      } catch {
        // ignore
      }
      try {
        this.child.kill();
      } catch {
        // ignore
      }
      this.child = null;
    }
  }
}

let sharedWorker: DuckDbWorkerClient | null = null;

export function getSharedDuckDbWorker(): DuckDbWorkerClient {
  if (!sharedWorker) {
    sharedWorker = new DuckDbWorkerClient();
    process.once('exit', () => {
      sharedWorker?.shutdown();
    });
  }
  return sharedWorker;
}

export function shutdownSharedDuckDbWorker(): void {
  sharedWorker?.shutdown();
  sharedWorker = null;
}
