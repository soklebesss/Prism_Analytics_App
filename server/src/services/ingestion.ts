import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  generateChartSuggestions,
  type DatasetDetail,
  type SourceSubtype,
  type SourceType,
  type SqlSourceConfig,
  type UrlSourceConfig,
  type VersionTrigger,
  type VirtualSqlSourceConfig,
} from '@prism/shared';
import type { AppDatabase } from '../db/database.js';
import type { ConnectionsRepository } from '../db/connectionsRepository.js';
import {
  assertSafeStorageColumn,
  assertSafeTableName,
  type AnalyticsRepository,
} from '../db/repository.js';
import { getSharedDuckDbWorker } from './duckdbBridge.js';
import { profileAndNormalizeRows } from './profiler.js';
import { fetchUrlData } from './connectors/urlConnector.js';
import { buildSqlSourceSummary, fetchSqlSource } from './connectors/sqlConnector.js';

export interface IngestRowsParams {
  name: string;
  description?: string | null;
  sourceType: SourceType;
  sourceSubtype: SourceSubtype;
  sourceConfig: Record<string, unknown>;
  sourceSummary: string;
  rawRows: Record<string, unknown>[];
}

export interface IngestParquetParams {
  name: string;
  description?: string | null;
  sourceType: SourceType;
  sourceSubtype: SourceSubtype;
  sourceConfig: Record<string, unknown>;
  sourceSummary: string;
  sourceParquetPath: string;
}

export type VirtualDatasetRefresher = (
  datasetId: string,
  sql: string,
  maxRows?: number,
) => Promise<DatasetDetail>;

export type VersionSnapshotCapturer = (
  datasetId: string,
  trigger: VersionTrigger,
  note?: string | null,
) => Promise<void>;

export class IngestionService {
  private virtualRefresher?: VirtualDatasetRefresher;
  private versionCapturer?: VersionSnapshotCapturer;

  constructor(
    private readonly appDb: AppDatabase,
    private readonly repo: AnalyticsRepository,
    private readonly connectionsRepo?: ConnectionsRepository,
  ) {}

  public setVirtualRefresher(fn: VirtualDatasetRefresher): void {
    this.virtualRefresher = fn;
  }

  public setVersionCapturer(fn: VersionSnapshotCapturer): void {
    this.versionCapturer = fn;
  }

  public async captureVersionIfEnabled(
    datasetId: string,
    trigger: VersionTrigger,
    note?: string | null,
  ): Promise<void> {
    if (!this.versionCapturer) return;
    try {
      await this.versionCapturer(datasetId, trigger, note);
    } catch (err) {
      // Non-fatal snapshot capture error should never fail primary ingestion
      console.warn('[Prism] Version snapshot failed:', err instanceof Error ? err.message : String(err));
    }
  }

  private stageManagedParquet(sourceParquetPath: string): string {
    const parquetDir = path.join(this.appDb.dataDir, 'parquet');
    fs.mkdirSync(parquetDir, { recursive: true });
    const managedPath = path.join(
      parquetDir,
      `ds_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.parquet`,
    );
    fs.copyFileSync(sourceParquetPath, managedPath);
    return managedPath;
  }

  public async createDatasetFromParquet(params: IngestParquetParams): Promise<DatasetDetail> {
    const managedPath = this.stageManagedParquet(params.sourceParquetPath);
    try {
      const worker = getSharedDuckDbWorker();
      const { rowCount, columns } = await worker.profileParquet(managedPath);
      if (rowCount === 0) {
        throw new Error('Parquet dataset contains no rows to import.');
      }
      const suggestions = generateChartSuggestions(columns, rowCount);
      const created = this.repo.createParquetDataset({
        name: params.name,
        description: params.description ?? null,
        sourceType: params.sourceType,
        sourceSubtype: params.sourceSubtype,
        sourceConfig: params.sourceConfig,
        sourceSummary: params.sourceSummary,
        parquetPath: managedPath,
        rowCount,
        columns,
        suggestions,
      });
      await this.captureVersionIfEnabled(
        created.id,
        params.sourceSummary.includes('Curated') || params.sourceSummary.includes('Recipe')
          ? 'curation'
          : 'initial',
        params.sourceSummary,
      );
      return created;
    } catch (err) {
      fs.rmSync(managedPath, { force: true });
      throw err;
    }
  }

  public async replaceDatasetFromParquet(
    datasetId: string,
    sourceParquetPath: string,
    updates: {
      sourceSummary?: string;
      sourceConfig?: Record<string, unknown>;
      skipAutoSnapshot?: boolean;
      trigger?: VersionTrigger;
    } = {},
  ): Promise<DatasetDetail> {
    const managedPath = this.stageManagedParquet(sourceParquetPath);
    try {
      const worker = getSharedDuckDbWorker();
      const { rowCount, columns } = await worker.profileParquet(managedPath);
      if (rowCount === 0) {
        throw new Error('Parquet dataset contains no rows to import.');
      }
      const suggestions = generateChartSuggestions(columns, rowCount);
      const updated = this.repo.replaceParquetDataset(datasetId, {
        parquetPath: managedPath,
        rowCount,
        columns,
        suggestions,
        sourceSummary: updates.sourceSummary,
        sourceConfig: updates.sourceConfig,
      });
      if (!updated) {
        throw new Error('Dataset not found.');
      }
      if (!updates.skipAutoSnapshot) {
        await this.captureVersionIfEnabled(
          updated.id,
          updates.trigger ?? 'replace',
          updates.sourceSummary ?? updated.sourceSummary,
        );
      }
      return updated;
    } catch (err) {
      fs.rmSync(managedPath, { force: true });
      throw err;
    }
  }

  public createDatasetFromRows(params: IngestRowsParams): DatasetDetail {
    const { columns, normalizedRows } = profileAndNormalizeRows(params.rawRows);
    const suggestions = generateChartSuggestions(columns, normalizedRows.length);

    return this.repo.createDataset({
      name: params.name,
      description: params.description ?? null,
      sourceType: params.sourceType,
      sourceSubtype: params.sourceSubtype,
      sourceConfig: params.sourceConfig,
      sourceSummary: params.sourceSummary,
      columns,
      suggestions,
      rows: normalizedRows,
    });
  }

  public replaceDatasetRows(
    datasetId: string,
    rawRows: Record<string, unknown>[],
    updates: { sourceSummary?: string; sourceConfig?: Record<string, unknown> } = {},
  ): DatasetDetail {
    const { columns, normalizedRows } = profileAndNormalizeRows(rawRows);
    const suggestions = generateChartSuggestions(columns, normalizedRows.length);

    const updated = this.repo.replaceDatasetData(datasetId, {
      columns,
      suggestions,
      rows: normalizedRows,
      sourceSummary: updates.sourceSummary,
      sourceConfig: updates.sourceConfig,
    });

    if (!updated) {
      throw new Error('Dataset not found.');
    }
    return updated;
  }

  public async appendRowsToDataset(
    datasetId: string,
    newRows: Record<string, unknown>[],
    options: { note?: string } = {},
  ): Promise<DatasetDetail> {
    const stored = this.repo.getStoredDataset(datasetId);
    if (!stored) {
      throw new Error('Dataset not found.');
    }
    if (newRows.length === 0) {
      return this.repo.getDatasetDetail(datasetId)!;
    }

    if (stored.storageFormat === 'parquet' && stored.parquetPath && fs.existsSync(stored.parquetPath)) {
      const tmpOut = path.join(
        os.tmpdir(),
        `prism_append_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.parquet`,
      );
      try {
        const worker = getSharedDuckDbWorker();
        await worker.concatParquets({
          baseParquetPath: stored.parquetPath,
          outputPath: tmpOut,
          appendRows: newRows,
        });
        return await this.replaceDatasetFromParquet(datasetId, tmpOut, {
          trigger: 'replace',
          sourceSummary: stored.sourceSummary,
        });
      } finally {
        fs.rmSync(tmpOut, { force: true });
      }
    }

    // SQLite dataset append: read existing rows, concatenate incoming rows, re-profile & persist
    const safeTable = assertSafeTableName(stored.tableName);
    const selectCols = stored.columns
      .map((c) => `"${assertSafeStorageColumn(c.storageName)}"`)
      .join(', ');
    const existingRaw = this.appDb.db
      .prepare(`SELECT ${selectCols} FROM "${safeTable}"`)
      .all() as Record<string, unknown>[];

    const existingRows = existingRaw.map((raw) => {
      const row: Record<string, unknown> = {};
      for (const c of stored.columns) {
        row[c.name] = raw[c.storageName] ?? null;
      }
      return row;
    });

    const combined = [...existingRows, ...newRows];
    const updated = this.replaceDatasetRows(datasetId, combined, {
      sourceSummary: stored.sourceSummary,
    });
    await this.captureVersionIfEnabled(
      datasetId,
      'replace',
      options.note ?? `Appended ${newRows.length} rows`,
    );
    return updated;
  }

  public async appendParquetToDataset(
    datasetId: string,
    appendParquetPath: string,
    options: { note?: string } = {},
  ): Promise<{ dataset: DatasetDetail; rowsPushed: number }> {
    const stored = this.repo.getStoredDataset(datasetId);
    if (!stored) {
      throw new Error('Dataset not found.');
    }
    const worker = getSharedDuckDbWorker();
    const incomingProf = await worker.profileParquet(appendParquetPath);
    const rowsPushed = incomingProf.rowCount;
    if (rowsPushed === 0) {
      return { dataset: this.repo.getDatasetDetail(datasetId)!, rowsPushed: 0 };
    }

    const tmpBase = path.join(
      os.tmpdir(),
      `prism_base_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.parquet`,
    );
    const tmpOut = path.join(
      os.tmpdir(),
      `prism_concat_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.parquet`,
    );
    let basePathToUse: string;
    let cleanupBase = false;

    try {
      if (stored.storageFormat === 'parquet' && stored.parquetPath && fs.existsSync(stored.parquetPath)) {
        basePathToUse = stored.parquetPath;
      } else {
        await worker.snapshotSqliteToParquet({
          sqliteDbPath: this.appDb.dbPath,
          tableName: stored.tableName,
          columns: stored.columns,
          outputPath: tmpBase,
        });
        basePathToUse = tmpBase;
        cleanupBase = true;
      }

      await worker.concatParquets({
        baseParquetPath: basePathToUse,
        appendParquetPath,
        outputPath: tmpOut,
      });

      const updated = await this.replaceDatasetFromParquet(datasetId, tmpOut, {
        trigger: 'replace',
        sourceSummary: options.note ?? stored.sourceSummary,
      });
      return { dataset: updated, rowsPushed };
    } finally {
      if (cleanupBase) fs.rmSync(tmpBase, { force: true });
      fs.rmSync(tmpOut, { force: true });
    }
  }

  public async refreshDataset(datasetId: string): Promise<DatasetDetail> {
    const stored = this.repo.getStoredDataset(datasetId);
    if (!stored) {
      throw new Error('Dataset not found.');
    }

    if (stored.sourceType === 'file') {
      throw new Error(
        'Uploaded file datasets cannot auto-refresh. Upload a replacement file instead.',
      );
    }

    if (stored.sourceType === 'url') {
      const rawCfg = stored.decryptedSourceConfig as unknown as UrlSourceConfig;
      const cfg =
        rawCfg.connectionId && this.connectionsRepo
          ? this.connectionsRepo.resolveUrlConfig(rawCfg.connectionId, rawCfg)
          : rawCfg;
      const fetched = await fetchUrlData(cfg);
      try {
        const host = new URL(fetched.resolvedUrl).hostname;
        const nextSourceConfig = {
          ...rawCfg,
          resolvedUrl: fetched.resolvedUrl,
          isGoogleSheet: fetched.isGoogleSheet,
        };

        if (fetched.detectedFormat === 'parquet' && fetched.tempParquetPath) {
          return await this.replaceDatasetFromParquet(datasetId, fetched.tempParquetPath, {
            trigger: 'refresh',
            sourceSummary: `URL (PARQUET) • ${host}`,
            sourceConfig: nextSourceConfig,
          });
        }

        const updated = this.replaceDatasetRows(datasetId, fetched.rows, {
          sourceSummary: fetched.isGoogleSheet
            ? `Google Sheet • ${cfg.url.slice(0, 60)}`
            : `URL (${fetched.detectedFormat.toUpperCase()}) • ${host}`,
          sourceConfig: nextSourceConfig,
        });
        await this.captureVersionIfEnabled(updated.id, 'refresh', 'URL / Sheet refresh');
        return updated;
      } finally {
        if (fetched.tempParquetPath) {
          fs.rmSync(fetched.tempParquetPath, { force: true });
        }
      }
    }

    if (stored.sourceType === 'sql') {
      const rawCfg = stored.decryptedSourceConfig as unknown as SqlSourceConfig;
      const cfg =
        rawCfg.connectionId && this.connectionsRepo
          ? this.connectionsRepo.resolveSqlConfig(rawCfg.connectionId, rawCfg)
          : rawCfg;
      const rows = await fetchSqlSource(cfg, this.appDb.dataDir);
      const updated = this.replaceDatasetRows(datasetId, rows, {
        sourceSummary: buildSqlSourceSummary(cfg),
      });
      await this.captureVersionIfEnabled(updated.id, 'refresh', 'SQL source refresh');
      return updated;
    }

    if (stored.sourceType === 'virtual') {
      if (!this.virtualRefresher) {
        throw new Error('Virtual Query Lab refresher is unavailable.');
      }
      const cfg = stored.decryptedSourceConfig as unknown as VirtualSqlSourceConfig;
      if (!cfg?.sql) {
        throw new Error('Virtual dataset is missing its source SQL definition.');
      }
      return this.virtualRefresher(datasetId, cfg.sql, cfg.maxRows);
    }

    throw new Error(`Unsupported source type: ${stored.sourceType}`);
  }
}
