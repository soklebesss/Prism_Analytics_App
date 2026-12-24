import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ChartConfig,
  ColumnProfile,
  DatasetRelationship,
  DatasetRelationshipInput,
  QueryLabExecuteRequest,
  QueryLabExecuteResult,
  QueryLabMaterializeResult,
  QueryLabPinResult,
  QueryLabTableInfo,
  RelationshipSuggestion,
} from '@prism/shared';
import type { AppDatabase } from '../db/database.js';
import type { QueryLabRepository } from '../db/queryLabRepository.js';
import type { AnalyticsRepository, StoredDatasetRecord } from '../db/repository.js';
import { validateReadOnlySql } from './connectors/sqlConnector.js';
import { getSharedDuckDbWorker } from './duckdbBridge.js';
import type { IngestionService } from './ingestion.js';

export class QueryLabValidationError extends Error {
  public readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'QueryLabValidationError';
  }
}

const RESERVED_SQL_NAMES = new Set([
  'select',
  'from',
  'where',
  'join',
  'table',
  'order',
  'group',
  'by',
  'user',
  'values',
  'index',
  'view',
  'limit',
  'offset',
  'union',
  'with',
  'as',
  'in',
  'is',
  'null',
  'true',
  'false',
  'default',
  'primary',
  'key',
]);

const FORBIDDEN_DUCKDB_FUNCTIONS = [
  'read_csv',
  'read_csv_auto',
  'read_parquet',
  'parquet_scan',
  'csv_scan',
  'json_scan',
  'read_json',
  'read_json_auto',
  'read_ndjson',
  'read_ndjson_auto',
  'read_text',
  'read_blob',
  'read_xlsx',
  'glob',
  'sqlite_scan',
  'sqlite_attach',
  'postgres_scan',
  'postgres_query',
  'mysql_scan',
  'mysql_query',
  'duckdb_secrets',
  'duckdb_settings',
  'duckdb_extensions',
  'current_setting',
  'getenv',
  'install',
  'httpfs',
  'pragma_database_list',
  'pragma_version',
  'sniff_csv',
];

function stripCommentsAndStringsForInspection(sql: string): string {
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  while (i < sql.length) {
    const ch = sql[i]!;
    const next = sql[i + 1];
    if (!inSingle && !inDouble && ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      out += ' ';
      continue;
    }
    if (!inSingle && !inDouble && ch === '/' && next === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === "'" && !inDouble) {
      if (inSingle && next === "'") {
        i += 2;
        continue;
      }
      inSingle = !inSingle;
      out += inSingle ? " '" : "' ";
      i++;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      out += ' ';
      i++;
      continue;
    }
    out += inSingle ? '' : ch;
    i++;
  }
  return out;
}

/**
 * Validates that a Query Lab SQL string is strictly read-only AND does not call
 * DuckDB file-reader / system / external-network table functions.
 */
export function validateDuckDbReadOnlySql(rawSql: string): string {
  let cleaned: string;
  try {
    cleaned = validateReadOnlySql(rawSql);
  } catch (err) {
    throw new QueryLabValidationError(err instanceof Error ? err.message : 'Invalid SQL query.');
  }

  const inspectable = stripCommentsAndStringsForInspection(cleaned);

  for (const fn of FORBIDDEN_DUCKDB_FUNCTIONS) {
    const re = new RegExp(`\\b${fn}\\b`, 'i');
    if (re.test(inspectable)) {
      throw new QueryLabValidationError(
        `Disallowed DuckDB function "${fn}" in Query Lab. Query only registered workspace tables.`,
      );
    }
  }

  // Block DuckDB string-literal file replacement scans: FROM '/path/file.csv' or JOIN 'http://...'
  if (/\b(?:FROM|JOIN)\s+'/i.test(inspectable)) {
    throw new QueryLabValidationError(
      'Direct file or URL scans in FROM/JOIN are not allowed in Query Lab. Use registered dataset table names.',
    );
  }

  return cleaned;
}

export function normalizeSqlIdentifier(rawName: string): string {
  let base = rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!base || /^[0-9]/.test(base) || RESERVED_SQL_NAMES.has(base)) {
    base = `ds_${base || 'table'}`;
  }
  return base.slice(0, 60);
}

interface WorkerDatasetDescriptor {
  datasetId: string;
  datasetName: string;
  sqlName: string;
  storageFormat: 'sqlite' | 'parquet';
  parquetPath: string | null;
  sqliteDbPath: string;
  tableName: string;
  columns: ColumnProfile[];
  rowCount: number;
}

export class QueryLabService {
  constructor(
    private readonly appDb: AppDatabase,
    private readonly repo: AnalyticsRepository,
    private readonly labRepo: QueryLabRepository,
    private readonly ingestion: IngestionService,
  ) {}

  private buildCatalogDescriptors(excludeDatasetId?: string): WorkerDatasetDescriptor[] {
    const summaries = this.repo.listDatasets();
    // Order oldest-first for deterministic sqlName assignment even as new datasets are added
    const ordered = [...summaries].sort((a, b) =>
      a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt),
    );

    const usedNames = new Set<string>();
    const out: WorkerDatasetDescriptor[] = [];

    for (const summary of ordered) {
      const base = normalizeSqlIdentifier(summary.name);
      let sqlName = base;
      let suffix = 2;
      while (usedNames.has(sqlName)) {
        sqlName = `${base}_${suffix++}`;
      }
      usedNames.add(sqlName);

      if (excludeDatasetId && summary.id === excludeDatasetId) {
        continue;
      }

      const stored: StoredDatasetRecord | null = this.repo.getStoredDataset(summary.id);
      if (!stored) continue;

      out.push({
        datasetId: stored.id,
        datasetName: stored.name,
        sqlName,
        storageFormat: stored.storageFormat,
        parquetPath: stored.parquetPath,
        sqliteDbPath: this.appDb.dbPath,
        tableName: stored.tableName,
        columns: stored.columns,
        rowCount: stored.rowCount,
      });
    }

    return out;
  }

  public listTables(): QueryLabTableInfo[] {
    return this.buildCatalogDescriptors().map((d) => ({
      datasetId: d.datasetId,
      datasetName: d.datasetName,
      sqlName: d.sqlName,
      storageFormat: d.storageFormat,
      rowCount: d.rowCount,
      columns: d.columns.map((c) => ({
        name: c.name,
        type: c.type,
        isPii: c.isPii,
      })),
    }));
  }

  public async executeSql(req: QueryLabExecuteRequest): Promise<QueryLabExecuteResult> {
    const cleanedSql = validateDuckDbReadOnlySql(req.sql);
    const datasets = this.buildCatalogDescriptors();
    const worker = getSharedDuckDbWorker();
    try {
      return await worker.queryLab({
        sql: cleanedSql,
        datasets,
        limit: req.limit ?? 500,
        timeoutMs: req.timeoutMs ?? 15_000,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new QueryLabValidationError(msg);
    }
  }

  public async materializeSqlToTempParquet(
    sql: string,
    opts: { maxRows?: number; timeoutMs?: number; excludeDatasetId?: string } = {},
  ): Promise<{ tempParquetPath: string; rowCount: number; durationMs: number; cleanedSql: string }> {
    const cleanedSql = validateDuckDbReadOnlySql(sql);
    const datasets = this.buildCatalogDescriptors(opts.excludeDatasetId);
    const tempDir = path.join(os.tmpdir(), 'prism-querylab');
    fs.mkdirSync(tempDir, { recursive: true });
    const tempParquetPath = path.join(
      tempDir,
      `mat_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.parquet`,
    );

    const worker = getSharedDuckDbWorker();
    try {
      const res = await worker.materializeQuery({
        sql: cleanedSql,
        datasets,
        outputPath: tempParquetPath,
        maxRows: opts.maxRows ?? 200_000,
        timeoutMs: opts.timeoutMs ?? 30_000,
      });
      return {
        tempParquetPath,
        rowCount: res.rowCount,
        durationMs: res.durationMs,
        cleanedSql,
      };
    } catch (err) {
      fs.rmSync(tempParquetPath, { force: true });
      const msg = err instanceof Error ? err.message : String(err);
      throw new QueryLabValidationError(msg);
    }
  }

  public async materializeAsVirtualDataset(input: {
    name: string;
    description?: string | null;
    sql: string;
    savedQueryId?: string | null;
    maxRows?: number;
  }): Promise<QueryLabMaterializeResult> {
    const { tempParquetPath, durationMs, cleanedSql } = await this.materializeSqlToTempParquet(
      input.sql,
      { maxRows: input.maxRows },
    );
    try {
      const dataset = await this.ingestion.createDatasetFromParquet({
        name: input.name.trim(),
        description: input.description?.trim() || null,
        sourceType: 'virtual',
        sourceSubtype: 'query_lab',
        sourceConfig: {
          sql: cleanedSql,
          savedQueryId: input.savedQueryId ?? null,
          maxRows: input.maxRows ?? 200_000,
        },
        sourceSummary: 'Query Lab • Virtual View',
        sourceParquetPath: tempParquetPath,
      });
      return { dataset, durationMs };
    } finally {
      fs.rmSync(tempParquetPath, { force: true });
    }
  }

  public async refreshVirtualDataset(datasetId: string, sql: string, maxRows?: number) {
    const { tempParquetPath } = await this.materializeSqlToTempParquet(sql, {
      maxRows,
      excludeDatasetId: datasetId,
    });
    try {
      return await this.ingestion.replaceDatasetFromParquet(datasetId, tempParquetPath, {
        sourceSummary: 'Query Lab • Virtual View',
      });
    } finally {
      fs.rmSync(tempParquetPath, { force: true });
    }
  }

  public async pinQueryToDashboard(input: {
    name: string;
    sql: string;
    dashboardId?: string;
    newDashboardName?: string;
    widgetTitle?: string;
    chartConfig?: ChartConfig;
  }): Promise<QueryLabPinResult> {
    if (!input.dashboardId && !input.newDashboardName?.trim()) {
      throw new QueryLabValidationError('Provide either dashboardId or newDashboardName to pin.');
    }

    let targetDashboardId = input.dashboardId;
    if (targetDashboardId) {
      const existing = this.repo.getDashboardDetail(targetDashboardId);
      if (!existing) {
        throw new QueryLabValidationError('Target dashboard not found.');
      }
    }

    const { dataset } = await this.materializeAsVirtualDataset({
      name: input.name,
      sql: input.sql,
    });

    if (!targetDashboardId) {
      const created = this.repo.createDashboard({
        name: input.newDashboardName!.trim(),
        description: `Pinned from SQL Query Lab`,
      });
      targetDashboardId = created.id;
    }

    const preferredSuggestion =
      dataset.suggestions.find((s) => s.config.chartType !== 'kpi') ?? dataset.suggestions[0];
    const resolvedConfig: ChartConfig = input.chartConfig ??
      preferredSuggestion?.config ?? {
        chartType: 'table',
        title: input.widgetTitle?.trim() || input.name.trim(),
        aggregation: 'count',
      };

    const title = input.widgetTitle?.trim() || resolvedConfig.title || input.name.trim();
    const widget = this.repo.addWidget({
      dashboardId: targetDashboardId,
      datasetId: dataset.id,
      title,
      subtitle: 'Pinned from SQL Query Lab',
      chartConfig: { ...resolvedConfig, title },
    });

    const dashboard = this.repo.getDashboardDetail(targetDashboardId)!;
    return { dataset, dashboard, widget };
  }

  // ---- Semantic Relationships ----

  public listRelationships(): DatasetRelationship[] {
    const descriptors = this.buildCatalogDescriptors();
    const byId = new Map(descriptors.map((d) => [d.datasetId, d]));
    return this.labRepo.listRelationships().map((r) => {
      const left = byId.get(r.leftDatasetId);
      const right = byId.get(r.rightDatasetId);
      return {
        ...r,
        leftDatasetName: left?.datasetName,
        leftSqlName: left?.sqlName,
        rightDatasetName: right?.datasetName,
        rightSqlName: right?.sqlName,
      };
    });
  }

  public createRelationship(input: DatasetRelationshipInput): DatasetRelationship {
    const left = this.repo.getStoredDataset(input.leftDatasetId);
    if (!left) {
      throw new QueryLabValidationError('Left dataset not found.');
    }
    const right = this.repo.getStoredDataset(input.rightDatasetId);
    if (!right) {
      throw new QueryLabValidationError('Right dataset not found.');
    }
    if (
      input.leftDatasetId === input.rightDatasetId &&
      input.leftColumn === input.rightColumn
    ) {
      throw new QueryLabValidationError('Cannot join a dataset column to itself.');
    }
    if (!left.columns.some((c) => c.name === input.leftColumn)) {
      throw new QueryLabValidationError(
        `Column "${input.leftColumn}" does not exist in "${left.name}".`,
      );
    }
    if (!right.columns.some((c) => c.name === input.rightColumn)) {
      throw new QueryLabValidationError(
        `Column "${input.rightColumn}" does not exist in "${right.name}".`,
      );
    }

    const created = this.labRepo.createRelationship(input);
    const descriptors = this.buildCatalogDescriptors();
    const byId = new Map(descriptors.map((d) => [d.datasetId, d]));
    return {
      ...created,
      leftDatasetName: byId.get(created.leftDatasetId)?.datasetName,
      leftSqlName: byId.get(created.leftDatasetId)?.sqlName,
      rightDatasetName: byId.get(created.rightDatasetId)?.datasetName,
      rightSqlName: byId.get(created.rightDatasetId)?.sqlName,
    };
  }

  public async suggestRelationships(): Promise<RelationshipSuggestion[]> {
    const descriptors = this.buildCatalogDescriptors();
    if (descriptors.length < 2) return [];
    const worker = getSharedDuckDbWorker();
    const { suggestions } = await worker.suggestRelationships({ datasets: descriptors });

    const existing = this.labRepo.listRelationships();
    const existingKeys = new Set<string>();
    for (const rel of existing) {
      existingKeys.add(`${rel.leftDatasetId}:${rel.leftColumn}|${rel.rightDatasetId}:${rel.rightColumn}`);
      existingKeys.add(`${rel.rightDatasetId}:${rel.rightColumn}|${rel.leftDatasetId}:${rel.leftColumn}`);
    }

    return suggestions.filter(
      (s) => !existingKeys.has(`${s.leftDatasetId}:${s.leftColumn}|${s.rightDatasetId}:${s.rightColumn}`),
    );
  }

  public generateJoinSql(relationshipIds: string[]): string {
    const descriptors = this.buildCatalogDescriptors();
    const byId = new Map(descriptors.map((d) => [d.datasetId, d]));
    const rels = relationshipIds
      .map((id) => this.labRepo.getRelationship(id))
      .filter((r): r is DatasetRelationship => r !== null);

    if (rels.length === 0) {
      throw new QueryLabValidationError('No matching relationships found.');
    }

    const first = rels[0]!;
    const baseDesc = byId.get(first.leftDatasetId);
    if (!baseDesc) {
      throw new QueryLabValidationError('Base dataset for relationship no longer exists.');
    }

    const quoteIdent = (s: string) => `"${s.replace(/"/g, '""')}"`;
    const includedDatasetIds = new Set<string>([baseDesc.datasetId]);
    const aliasByDatasetId = new Map<string, string>([[baseDesc.datasetId, 't0']]);
    const tableOrder: Array<{ desc: WorkerDatasetDescriptor; alias: string }> = [
      { desc: baseDesc, alias: 't0' },
    ];
    const joinClauses: string[] = [];

    const remaining = [...rels];
    let progress = true;
    while (remaining.length > 0 && progress) {
      progress = false;
      for (let i = 0; i < remaining.length; i++) {
        const rel = remaining[i]!;
        const leftIn = includedDatasetIds.has(rel.leftDatasetId);
        const rightIn = includedDatasetIds.has(rel.rightDatasetId);
        if (leftIn && !rightIn) {
          const rightDesc = byId.get(rel.rightDatasetId);
          if (!rightDesc) continue;
          const rAlias = `t${tableOrder.length}`;
          const lAlias = aliasByDatasetId.get(rel.leftDatasetId)!;
          includedDatasetIds.add(rightDesc.datasetId);
          aliasByDatasetId.set(rightDesc.datasetId, rAlias);
          tableOrder.push({ desc: rightDesc, alias: rAlias });
          const jKw = rel.joinType === 'inner' ? 'INNER JOIN' : 'LEFT JOIN';
          joinClauses.push(
            `${jKw} ${quoteIdent(rightDesc.sqlName)} AS ${rAlias}\n  ON CAST(${lAlias}.${quoteIdent(rel.leftColumn)} AS VARCHAR) = CAST(${rAlias}.${quoteIdent(rel.rightColumn)} AS VARCHAR)`,
          );
          remaining.splice(i, 1);
          progress = true;
          break;
        }
        if (rightIn && !leftIn) {
          const leftDesc = byId.get(rel.leftDatasetId);
          if (!leftDesc) continue;
          const lAlias = `t${tableOrder.length}`;
          const rAlias = aliasByDatasetId.get(rel.rightDatasetId)!;
          includedDatasetIds.add(leftDesc.datasetId);
          aliasByDatasetId.set(leftDesc.datasetId, lAlias);
          tableOrder.push({ desc: leftDesc, alias: lAlias });
          const jKw = rel.joinType === 'inner' ? 'INNER JOIN' : 'LEFT JOIN';
          joinClauses.push(
            `${jKw} ${quoteIdent(leftDesc.sqlName)} AS ${lAlias}\n  ON CAST(${rAlias}.${quoteIdent(rel.rightColumn)} AS VARCHAR) = CAST(${lAlias}.${quoteIdent(rel.leftColumn)} AS VARCHAR)`,
          );
          remaining.splice(i, 1);
          progress = true;
          break;
        }
      }
    }

    if (joinClauses.length === 0) {
      throw new QueryLabValidationError('Selected relationships could not be chained together.');
    }

    // Build cleanly disambiguated SELECT column list
    const seenOutCols = new Set<string>();
    const selectCols: string[] = [];
    for (const { desc, alias } of tableOrder) {
      for (const col of desc.columns) {
        const lower = col.name.toLowerCase();
        if (!seenOutCols.has(lower)) {
          seenOutCols.add(lower);
          selectCols.push(`  ${alias}.${quoteIdent(col.name)}`);
        } else {
          const aliased = `${desc.sqlName}_${col.name}`;
          seenOutCols.add(aliased.toLowerCase());
          selectCols.push(`  ${alias}.${quoteIdent(col.name)} AS ${quoteIdent(aliased)}`);
        }
      }
    }

    return [
      'SELECT',
      selectCols.join(',\n'),
      `FROM ${quoteIdent(baseDesc.sqlName)} AS t0`,
      ...joinClauses,
    ].join('\n');
  }
}
