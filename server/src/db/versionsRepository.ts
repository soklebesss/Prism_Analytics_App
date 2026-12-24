import crypto from 'node:crypto';
import type { DatasetVersion, SemanticColumnType, VersionTrigger } from '@prism/shared';
import type { AppDatabase } from './database.js';

interface RawVersionRow {
  id: string;
  dataset_id: string;
  version_number: number;
  trigger: VersionTrigger;
  note: string | null;
  parquet_path: string;
  row_count: number;
  column_count: number;
  columns_json: string;
  size_bytes: number;
  created_at: string;
}

export interface StoredDatasetVersion extends DatasetVersion {
  parquetPath: string;
}

export class VersionsRepository {
  constructor(private readonly appDb: AppDatabase) {}

  private mapRow(row: RawVersionRow): StoredDatasetVersion {
    let columns: Array<{ name: string; type: SemanticColumnType }> = [];
    try {
      columns = JSON.parse(row.columns_json) as Array<{ name: string; type: SemanticColumnType }>;
    } catch {
      columns = [];
    }
    return {
      id: row.id,
      datasetId: row.dataset_id,
      versionNumber: Number(row.version_number),
      trigger: row.trigger,
      note: row.note,
      rowCount: Number(row.row_count),
      columnCount: Number(row.column_count),
      columns,
      sizeBytes: Number(row.size_bytes),
      createdAt: row.created_at,
      parquetPath: row.parquet_path,
    };
  }

  public toPublic(v: StoredDatasetVersion): DatasetVersion {
    const { parquetPath: _omit, ...pub } = v;
    return pub;
  }

  public listByDataset(datasetId: string): StoredDatasetVersion[] {
    const rows = this.appDb.db
      .prepare(
        'SELECT * FROM dataset_versions WHERE dataset_id = ? ORDER BY version_number DESC',
      )
      .all(datasetId) as unknown as RawVersionRow[];
    return rows.map((r) => this.mapRow(r));
  }

  public get(datasetId: string, versionId: string): StoredDatasetVersion | null {
    const row = this.appDb.db
      .prepare('SELECT * FROM dataset_versions WHERE id = ? AND dataset_id = ?')
      .get(versionId, datasetId) as unknown as RawVersionRow | undefined;
    return row ? this.mapRow(row) : null;
  }

  public getNextVersionNumber(datasetId: string): number {
    const row = this.appDb.db
      .prepare('SELECT MAX(version_number) AS max_v FROM dataset_versions WHERE dataset_id = ?')
      .get(datasetId) as { max_v: number | null };
    return Number(row?.max_v ?? 0) + 1;
  }

  public create(input: {
    datasetId: string;
    versionNumber: number;
    trigger: VersionTrigger;
    note?: string | null;
    parquetPath: string;
    rowCount: number;
    columns: Array<{ name: string; type: SemanticColumnType }>;
    sizeBytes: number;
  }): StoredDatasetVersion {
    const id = `ver_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    this.appDb.db
      .prepare(
        `INSERT INTO dataset_versions (
          id, dataset_id, version_number, trigger, note, parquet_path,
          row_count, column_count, columns_json, size_bytes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.datasetId,
        input.versionNumber,
        input.trigger,
        input.note?.trim() || null,
        input.parquetPath,
        input.rowCount,
        input.columns.length,
        JSON.stringify(input.columns),
        input.sizeBytes,
        now,
      );
    return this.get(input.datasetId, id)!;
  }
}
