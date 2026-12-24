import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  DatasetDetail,
  DatasetVersion,
  DatasetVersionDiff,
  VersionTrigger,
} from '@prism/shared';
import type { AppDatabase } from '../db/database.js';
import type { AnalyticsRepository } from '../db/repository.js';
import type { VersionsRepository } from '../db/versionsRepository.js';
import { getSharedDuckDbWorker } from './duckdbBridge.js';
import type { IngestionService } from './ingestion.js';

export class VersionService {
  constructor(
    private readonly appDb: AppDatabase,
    private readonly repo: AnalyticsRepository,
    private readonly versionsRepo: VersionsRepository,
    private readonly ingestion: IngestionService,
  ) {}

  private versionsDirFor(datasetId: string): string {
    return path.join(this.appDb.dataDir, 'versions', datasetId);
  }

  public listVersions(datasetId: string): DatasetVersion[] {
    return this.versionsRepo.listByDataset(datasetId).map((v) => this.versionsRepo.toPublic(v));
  }

  public async captureSnapshot(
    datasetId: string,
    trigger: VersionTrigger,
    note?: string | null,
  ): Promise<DatasetVersion | null> {
    const stored = this.repo.getStoredDataset(datasetId);
    if (!stored) return null;

    const versionNumber = this.versionsRepo.getNextVersionNumber(datasetId);
    const dir = this.versionsDirFor(datasetId);
    fs.mkdirSync(dir, { recursive: true });
    const snapshotPath = path.join(
      dir,
      `v${versionNumber}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.parquet`,
    );

    let sizeBytes = 0;
    if (stored.storageFormat === 'parquet' && stored.parquetPath && fs.existsSync(stored.parquetPath)) {
      fs.copyFileSync(stored.parquetPath, snapshotPath);
      sizeBytes = fs.statSync(snapshotPath).size;
    } else if (this.appDb.dbPath && this.appDb.dbPath !== ':memory:') {
      const worker = getSharedDuckDbWorker();
      const snap = await worker.snapshotSqliteToParquet({
        sqliteDbPath: this.appDb.dbPath,
        tableName: stored.tableName,
        columns: stored.columns,
        outputPath: snapshotPath,
      });
      sizeBytes = snap.sizeBytes;
    } else {
      // Fallback for in-memory SQLite tests: skip file snapshot cleanly
      return null;
    }

    const created = this.versionsRepo.create({
      datasetId,
      versionNumber,
      trigger,
      note: note ?? null,
      parquetPath: snapshotPath,
      rowCount: stored.rowCount,
      columns: stored.columns.map((c) => ({ name: c.name, type: c.type })),
      sizeBytes,
    });

    return this.versionsRepo.toPublic(created);
  }

  public async diffVersions(
    datasetId: string,
    fromVersionId: string,
    toVersionId: string,
  ): Promise<DatasetVersionDiff> {
    const fromVer = this.versionsRepo.get(datasetId, fromVersionId);
    const toVer = this.versionsRepo.get(datasetId, toVersionId);
    if (!fromVer || !toVer) {
      throw new Error('One or both dataset versions were not found.');
    }
    if (!fs.existsSync(fromVer.parquetPath) || !fs.existsSync(toVer.parquetPath)) {
      throw new Error('Snapshot Parquet files are no longer available on disk.');
    }

    const worker = getSharedDuckDbWorker();
    const diff = await worker.diffParquets({
      fromParquetPath: fromVer.parquetPath,
      toParquetPath: toVer.parquetPath,
    });

    return {
      datasetId,
      fromVersion: this.versionsRepo.toPublic(fromVer),
      toVersion: this.versionsRepo.toPublic(toVer),
      rowDelta: diff.rowDelta,
      rowDeltaPct: diff.rowDeltaPct,
      addedColumns: diff.addedColumns,
      removedColumns: diff.removedColumns,
      typeChangedColumns: diff.typeChangedColumns,
      columnDiffs: diff.columnDiffs,
      controlTotalShifts: diff.controlTotalShifts,
    };
  }

  public async rollbackToVersion(
    datasetId: string,
    versionId: string,
  ): Promise<{ dataset: DatasetDetail; version: DatasetVersion | null }> {
    const target = this.versionsRepo.get(datasetId, versionId);
    if (!target) {
      throw new Error('Dataset version not found.');
    }
    if (!fs.existsSync(target.parquetPath)) {
      throw new Error('Version snapshot file is missing on disk.');
    }

    const restored = await this.ingestion.replaceDatasetFromParquet(datasetId, target.parquetPath, {
      skipAutoSnapshot: true,
    });

    const newVer = await this.captureSnapshot(
      datasetId,
      'rollback',
      `Rolled back to v${target.versionNumber}`,
    );

    return { dataset: restored, version: newVer };
  }

  public cleanupDatasetVersions(datasetId: string): void {
    const dir = this.versionsDirFor(datasetId);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}
