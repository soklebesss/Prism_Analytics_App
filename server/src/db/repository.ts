import crypto from 'node:crypto';
import fs from 'node:fs';
import type { SQLInputValue } from 'node:sqlite';
import {
  generateChartSuggestions,
  type ChartConfig,
  type ChartSuggestion,
  type ColumnMetadataOverride,
  type ColumnProfile,
  type DashboardDetail,
  type DashboardFilterDefinition,
  type DashboardParameterDefinition,
  type DashboardSummary,
  type DashboardWidget,
  type DatasetDetail,
  type DatasetSummary,
  type SourceSubtype,
  type SourceType,
  type StorageFormat,
  type WidgetLayout,
} from '@prism/shared';
import type { AppDatabase } from './database.js';
import { decryptJson, encryptJson, redactSourceConfig } from '../utils/crypto.js';

const TABLE_NAME_RE = /^(ds|tmp)_[a-f0-9]{16,32}$/;
const STORAGE_COL_RE = /^c_\d+$/;

export function assertSafeTableName(tableName: string): string {
  if (!TABLE_NAME_RE.test(tableName)) {
    throw new Error(`Invalid internal table name: ${tableName}`);
  }
  return tableName;
}

export function assertSafeStorageColumn(col: string): string {
  if (!STORAGE_COL_RE.test(col)) {
    throw new Error(`Invalid internal column name: ${col}`);
  }
  return col;
}

export function generateTableName(prefix: 'ds' | 'tmp' = 'ds'): string {
  return `${prefix}_${crypto.randomBytes(12).toString('hex')}`;
}

interface RawDatasetRow {
  id: string;
  name: string;
  description: string | null;
  source_type: SourceType;
  source_subtype: SourceSubtype;
  source_config_encrypted: string | null;
  source_summary: string;
  table_name: string;
  storage_format?: StorageFormat | null;
  parquet_path?: string | null;
  column_metadata_json?: string | null;
  row_count: number;
  columns_json: string;
  suggestions_json: string;
  last_synced_at: string;
  created_at: string;
  updated_at: string;
}

function parseColumnMetadata(raw: string | null | undefined): Record<string, ColumnMetadataOverride> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, ColumnMetadataOverride>;
    }
  } catch {
    // ignore
  }
  return {};
}

export function applyColumnMetadataOverrides(
  columns: ColumnProfile[],
  metadata: Record<string, ColumnMetadataOverride>,
): ColumnProfile[] {
  return columns.map((col) => {
    const ov = metadata[col.name];
    if (!ov) return col;
    const next: ColumnProfile = { ...col };
    if (ov.alias !== undefined) {
      next.alias = ov.alias || undefined;
    }
    if (ov.description !== undefined) {
      next.description = ov.description || undefined;
    }
    if (ov.typeOverride) {
      next.type = ov.typeOverride;
    }
    if (ov.numberFormatOverride) {
      next.numberFormat = ov.numberFormatOverride;
    }
    if (ov.currencySymbolOverride !== undefined) {
      next.currencySymbol = ov.currencySymbolOverride || undefined;
    }
    if (typeof ov.isPii === 'boolean') {
      next.isPii = ov.isPii;
      if (!ov.isPii) {
        next.piiType = undefined;
      } else {
        next.piiType = ov.piiType ?? next.piiType ?? 'custom';
      }
    } else if (ov.piiType) {
      next.isPii = true;
      next.piiType = ov.piiType;
    }
    return next;
  });
}

interface RawDashboardRow {
  id: string;
  name: string;
  description: string | null;
  global_filters_json: string;
  parameters_json?: string | null;
  created_at: string;
  updated_at: string;
  widget_count?: number;
}

interface RawWidgetRow {
  id: string;
  dashboard_id: string;
  dataset_id: string;
  title: string;
  subtitle: string | null;
  chart_config_json: string;
  layout_json: string;
  created_at: string;
  updated_at: string;
}

export interface StoredDatasetRecord extends DatasetDetail {
  tableName: string;
  storageFormat: StorageFormat;
  parquetPath: string | null;
  columnMetadata: Record<string, ColumnMetadataOverride>;
  decryptedSourceConfig: Record<string, unknown>;
}

export interface CreateParquetDatasetInput {
  id?: string;
  name: string;
  description?: string | null;
  sourceType: SourceType;
  sourceSubtype: SourceSubtype;
  sourceConfig: Record<string, unknown>;
  sourceSummary: string;
  parquetPath: string;
  rowCount: number;
  columns: ColumnProfile[];
  suggestions: ChartSuggestion[];
}

export interface CreateDatasetInput {
  id?: string;
  name: string;
  description?: string | null;
  sourceType: SourceType;
  sourceSubtype: SourceSubtype;
  sourceConfig: Record<string, unknown>;
  sourceSummary: string;
  columns: ColumnProfile[];
  suggestions: ChartSuggestion[];
  rows: Record<string, SQLInputValue>[];
}

export interface UpdateDatasetSyncInput {
  columns: ColumnProfile[];
  suggestions: ChartSuggestion[];
  rows: Record<string, SQLInputValue>[];
  sourceSummary?: string;
  sourceConfig?: Record<string, unknown>;
}

function sqliteColumnTypeFor(col: ColumnProfile): 'REAL' | 'TEXT' {
  return col.type === 'number' ? 'REAL' : 'TEXT';
}

export class AnalyticsRepository {
  constructor(private readonly appDb: AppDatabase) {}

  private get db() {
    return this.appDb.db;
  }

  private mapDatasetSummary(row: RawDatasetRow): DatasetSummary {
    const columns = JSON.parse(row.columns_json) as ColumnProfile[];
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      sourceType: row.source_type,
      sourceSubtype: row.source_subtype,
      sourceSummary: row.source_summary,
      storageFormat: (row.storage_format === 'parquet' ? 'parquet' : 'sqlite') as StorageFormat,
      rowCount: row.row_count,
      columnCount: columns.length,
      lastSyncedAt: row.last_synced_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapStoredDataset(row: RawDatasetRow): StoredDatasetRecord {
    const baseColumns = JSON.parse(row.columns_json) as ColumnProfile[];
    const columnMetadata = parseColumnMetadata(row.column_metadata_json);
    const columns = applyColumnMetadataOverrides(baseColumns, columnMetadata);
    const suggestions = JSON.parse(row.suggestions_json) as ChartSuggestion[];
    const decrypted = decryptJson<Record<string, unknown>>(
      row.source_config_encrypted,
      this.appDb.dataDir,
    );
    const storageFormat: StorageFormat = row.storage_format === 'parquet' ? 'parquet' : 'sqlite';

    return {
      id: row.id,
      name: row.name,
      description: row.description,
      sourceType: row.source_type,
      sourceSubtype: row.source_subtype,
      sourceSummary: row.source_summary,
      storageFormat,
      parquetPath: row.parquet_path ?? null,
      rowCount: row.row_count,
      columnCount: columns.length,
      lastSyncedAt: row.last_synced_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      columns,
      suggestions,
      sourceConfig: redactSourceConfig(decrypted),
      columnMetadata,
      tableName: row.table_name,
      decryptedSourceConfig: decrypted,
    };
  }

  private createAndPopulateTable(
    tableName: string,
    columns: ColumnProfile[],
    rows: Record<string, SQLInputValue>[],
  ): void {
    const safeTable = assertSafeTableName(tableName);
    const colDefs = columns.map((c) => {
      const safeCol = assertSafeStorageColumn(c.storageName);
      return `"${safeCol}" ${sqliteColumnTypeFor(c)}`;
    });

    this.db.exec(`CREATE TABLE "${safeTable}" ("_row_id" INTEGER PRIMARY KEY AUTOINCREMENT, ${colDefs.join(', ')})`);

    if (rows.length === 0) return;

    const storageCols = columns.map((c) => assertSafeStorageColumn(c.storageName));
    const placeholders = storageCols.map(() => '?').join(', ');
    const insertSql = `INSERT INTO "${safeTable}" (${storageCols.map((c) => `"${c}"`).join(', ')}) VALUES (${placeholders})`;
    const stmt = this.db.prepare(insertSql);

    this.db.exec('BEGIN');
    try {
      for (const row of rows) {
        const params: SQLInputValue[] = storageCols.map((col) => {
          const val = row[col];
          return val === undefined ? null : val;
        });
        stmt.run(...params);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      this.db.exec(`DROP TABLE IF EXISTS "${safeTable}"`);
      throw err;
    }

    // Auto-create B-tree indexes on date and low-cardinality categorical columns after bulk load
    const indexCandidates = columns
      .filter(
        (c) =>
          c.type === 'date' ||
          ((c.type === 'category' || c.type === 'boolean') &&
            c.distinctCount >= 2 &&
            c.distinctCount <= 500),
      )
      .slice(0, 6);

    for (const col of indexCandidates) {
      const safeCol = assertSafeStorageColumn(col.storageName);
      this.db.exec(
        `CREATE INDEX IF NOT EXISTS "idx_${safeTable}_${safeCol}" ON "${safeTable}" ("${safeCol}")`,
      );
    }
  }

  public createDataset(input: CreateDatasetInput): DatasetDetail {
    const id = input.id ?? crypto.randomUUID();
    const tableName = generateTableName('ds');
    const now = new Date().toISOString();
    const encryptedConfig = encryptJson(input.sourceConfig, this.appDb.dataDir);

    this.createAndPopulateTable(tableName, input.columns, input.rows);

    try {
      this.db
        .prepare(
          `INSERT INTO datasets (
            id, name, description, source_type, source_subtype,
            source_config_encrypted, source_summary, table_name,
            row_count, columns_json, suggestions_json,
            last_synced_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.name,
          input.description ?? null,
          input.sourceType,
          input.sourceSubtype,
          encryptedConfig,
          input.sourceSummary,
          tableName,
          input.rows.length,
          JSON.stringify(input.columns),
          JSON.stringify(input.suggestions),
          now,
          now,
          now,
        );
    } catch (err) {
      this.db.exec(`DROP TABLE IF EXISTS "${assertSafeTableName(tableName)}"`);
      throw err;
    }

    return this.getDatasetDetail(id)!;
  }

  public createParquetDataset(input: CreateParquetDatasetInput): DatasetDetail {
    const id = input.id ?? crypto.randomUUID();
    const tableName = generateTableName('ds');
    const now = new Date().toISOString();
    const encryptedConfig = encryptJson(input.sourceConfig, this.appDb.dataDir);

    this.db
      .prepare(
        `INSERT INTO datasets (
          id, name, description, source_type, source_subtype,
          source_config_encrypted, source_summary, table_name,
          storage_format, parquet_path, column_metadata_json,
          row_count, columns_json, suggestions_json,
          last_synced_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'parquet', ?, '{}', ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.description ?? null,
        input.sourceType,
        input.sourceSubtype,
        encryptedConfig,
        input.sourceSummary,
        tableName,
        input.parquetPath,
        input.rowCount,
        JSON.stringify(input.columns),
        JSON.stringify(input.suggestions),
        now,
        now,
        now,
      );

    return this.getDatasetDetail(id)!;
  }

  public replaceParquetDataset(
    id: string,
    input: {
      parquetPath: string;
      rowCount: number;
      columns: ColumnProfile[];
      suggestions: ChartSuggestion[];
      sourceSummary?: string;
      sourceConfig?: Record<string, unknown>;
    },
  ): DatasetDetail | null {
    const existing = this.getStoredDataset(id);
    if (!existing) return null;

    const oldTable = assertSafeTableName(existing.tableName);
    const oldParquetPath = existing.parquetPath;
    const now = new Date().toISOString();
    const encryptedConfig = input.sourceConfig
      ? encryptJson(input.sourceConfig, this.appDb.dataDir)
      : null;

    this.db.exec('BEGIN');
    try {
      if (existing.storageFormat === 'sqlite') {
        this.db.exec(`DROP TABLE IF EXISTS "${oldTable}"`);
      }
      if (encryptedConfig !== null) {
        this.db
          .prepare(
            `UPDATE datasets
             SET storage_format = 'parquet', parquet_path = ?, row_count = ?,
                 columns_json = ?, suggestions_json = ?, source_summary = ?,
                 source_config_encrypted = ?, last_synced_at = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            input.parquetPath,
            input.rowCount,
            JSON.stringify(input.columns),
            JSON.stringify(input.suggestions),
            input.sourceSummary ?? existing.sourceSummary,
            encryptedConfig,
            now,
            now,
            id,
          );
      } else {
        this.db
          .prepare(
            `UPDATE datasets
             SET storage_format = 'parquet', parquet_path = ?, row_count = ?,
                 columns_json = ?, suggestions_json = ?, source_summary = ?,
                 last_synced_at = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            input.parquetPath,
            input.rowCount,
            JSON.stringify(input.columns),
            JSON.stringify(input.suggestions),
            input.sourceSummary ?? existing.sourceSummary,
            now,
            now,
            id,
          );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    if (oldParquetPath && oldParquetPath !== input.parquetPath) {
      fs.rmSync(oldParquetPath, { force: true });
    }
    return this.getDatasetDetail(id);
  }

  public updateDatasetColumnMetadata(
    id: string,
    patch: Record<string, ColumnMetadataOverride>,
  ): DatasetDetail | null {
    const row = this.db
      .prepare('SELECT * FROM datasets WHERE id = ?')
      .get(id) as unknown as RawDatasetRow | undefined;
    if (!row) return null;

    const baseColumns = JSON.parse(row.columns_json) as ColumnProfile[];
    const validColNames = new Set(baseColumns.map((c) => c.name));
    const currentMeta = parseColumnMetadata(row.column_metadata_json);

    for (const [colName, ov] of Object.entries(patch)) {
      if (!validColNames.has(colName)) continue;
      currentMeta[colName] = { ...(currentMeta[colName] ?? {}), ...ov };
    }

    const effectiveCols = applyColumnMetadataOverrides(baseColumns, currentMeta);
    const refreshedSuggestions = generateChartSuggestions(effectiveCols, row.row_count);
    const now = new Date().toISOString();

    this.db
      .prepare(
        `UPDATE datasets
         SET column_metadata_json = ?, suggestions_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(JSON.stringify(currentMeta), JSON.stringify(refreshedSuggestions), now, id);

    return this.getDatasetDetail(id);
  }

  public listDatasets(): DatasetSummary[] {
    const rows = this.db
      .prepare('SELECT * FROM datasets ORDER BY updated_at DESC')
      .all() as unknown as RawDatasetRow[];
    return rows.map((r) => this.mapDatasetSummary(r));
  }

  public getStoredDataset(id: string): StoredDatasetRecord | null {
    const row = this.db
      .prepare('SELECT * FROM datasets WHERE id = ?')
      .get(id) as unknown as RawDatasetRow | undefined;
    if (!row) return null;
    return this.mapStoredDataset(row);
  }

  public getDatasetDetail(id: string): DatasetDetail | null {
    const stored = this.getStoredDataset(id);
    if (!stored) return null;
    const { tableName: _t, parquetPath: _p, decryptedSourceConfig: _d, ...detail } = stored;
    return detail;
  }

  public updateDatasetMeta(
    id: string,
    updates: { name?: string; description?: string | null },
  ): DatasetDetail | null {
    const existing = this.getStoredDataset(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE datasets SET name = ?, description = ?, updated_at = ? WHERE id = ?')
      .run(
        updates.name ?? existing.name,
        updates.description !== undefined ? updates.description : existing.description,
        now,
        id,
      );
    return this.getDatasetDetail(id);
  }

  public replaceDatasetData(id: string, input: UpdateDatasetSyncInput): DatasetDetail | null {
    const existing = this.getStoredDataset(id);
    if (!existing) return null;

    const oldTable = assertSafeTableName(existing.tableName);
    const oldParquetPath = existing.parquetPath;
    const tmpTable = generateTableName('tmp');
    const now = new Date().toISOString();

    this.createAndPopulateTable(tmpTable, input.columns, input.rows);

    const encryptedConfig = input.sourceConfig
      ? encryptJson(input.sourceConfig, this.appDb.dataDir)
      : null;

    this.db.exec('BEGIN');
    try {
      this.db.exec(`DROP TABLE IF EXISTS "${oldTable}"`);
      this.db.exec(`ALTER TABLE "${tmpTable}" RENAME TO "${oldTable}"`);

      if (encryptedConfig !== null) {
        this.db
          .prepare(
            `UPDATE datasets
             SET storage_format = 'sqlite', parquet_path = NULL,
                 row_count = ?, columns_json = ?, suggestions_json = ?,
                 source_summary = ?, source_config_encrypted = ?,
                 last_synced_at = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            input.rows.length,
            JSON.stringify(input.columns),
            JSON.stringify(input.suggestions),
            input.sourceSummary ?? existing.sourceSummary,
            encryptedConfig,
            now,
            now,
            id,
          );
      } else {
        this.db
          .prepare(
            `UPDATE datasets
             SET storage_format = 'sqlite', parquet_path = NULL,
                 row_count = ?, columns_json = ?, suggestions_json = ?,
                 source_summary = ?, last_synced_at = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            input.rows.length,
            JSON.stringify(input.columns),
            JSON.stringify(input.suggestions),
            input.sourceSummary ?? existing.sourceSummary,
            now,
            now,
            id,
          );
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      this.db.exec(`DROP TABLE IF EXISTS "${tmpTable}"`);
      throw err;
    }

    if (oldParquetPath) {
      fs.rmSync(oldParquetPath, { force: true });
    }
    return this.getDatasetDetail(id);
  }

  public deleteDataset(id: string): boolean {
    const existing = this.getStoredDataset(id);
    if (!existing) return false;

    const safeTable = assertSafeTableName(existing.tableName);
    const oldParquetPath = existing.parquetPath;
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM datasets WHERE id = ?').run(id);
      this.db.exec(`DROP TABLE IF EXISTS "${safeTable}"`);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    if (oldParquetPath) {
      fs.rmSync(oldParquetPath, { force: true });
    }
    return true;
  }

  // ---- Dashboards ----

  private mapWidget(row: RawWidgetRow): DashboardWidget {
    return {
      id: row.id,
      dashboardId: row.dashboard_id,
      datasetId: row.dataset_id,
      title: row.title,
      subtitle: row.subtitle,
      chartConfig: JSON.parse(row.chart_config_json) as ChartConfig,
      layout: JSON.parse(row.layout_json) as WidgetLayout,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public listDashboards(): DashboardSummary[] {
    const rows = this.db
      .prepare(
        `SELECT d.*, COUNT(w.id) AS widget_count
         FROM dashboards d
         LEFT JOIN widgets w ON w.dashboard_id = d.id
         GROUP BY d.id
         ORDER BY d.updated_at DESC`,
      )
      .all() as unknown as RawDashboardRow[];

    return rows.map((row) => {
      const filters = JSON.parse(row.global_filters_json) as DashboardFilterDefinition[];
      return {
        id: row.id,
        name: row.name,
        description: row.description,
        widgetCount: Number(row.widget_count ?? 0),
        filterCount: filters.length,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });
  }

  public getDashboardDetail(id: string): DashboardDetail | null {
    const row = this.db
      .prepare('SELECT * FROM dashboards WHERE id = ?')
      .get(id) as unknown as RawDashboardRow | undefined;
    if (!row) return null;

    const widgetRows = this.db
      .prepare('SELECT * FROM widgets WHERE dashboard_id = ? ORDER BY created_at ASC')
      .all(id) as unknown as RawWidgetRow[];

    return {
      id: row.id,
      name: row.name,
      description: row.description,
      globalFilters: JSON.parse(row.global_filters_json) as DashboardFilterDefinition[],
      parameters: row.parameters_json
        ? (JSON.parse(row.parameters_json) as DashboardParameterDefinition[])
        : [],
      widgets: widgetRows.map((w) => this.mapWidget(w)),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public createDashboard(input: {
    name: string;
    description?: string | null;
    globalFilters?: DashboardFilterDefinition[];
    parameters?: DashboardParameterDefinition[];
  }): DashboardDetail {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO dashboards (id, name, description, global_filters_json, parameters_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.description ?? null,
        JSON.stringify(input.globalFilters ?? []),
        JSON.stringify(input.parameters ?? []),
        now,
        now,
      );
    return this.getDashboardDetail(id)!;
  }

  public updateDashboard(
    id: string,
    updates: {
      name?: string;
      description?: string | null;
      globalFilters?: DashboardFilterDefinition[];
      parameters?: DashboardParameterDefinition[];
    },
  ): DashboardDetail | null {
    const existing = this.getDashboardDetail(id);
    if (!existing) return null;
    const now = new Date().toISOString();

    this.db
      .prepare(
        `UPDATE dashboards
         SET name = ?, description = ?, global_filters_json = ?, parameters_json = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        updates.name ?? existing.name,
        updates.description !== undefined ? updates.description : existing.description,
        JSON.stringify(updates.globalFilters ?? existing.globalFilters),
        JSON.stringify(updates.parameters ?? existing.parameters ?? []),
        now,
        id,
      );
    return this.getDashboardDetail(id);
  }

  public deleteDashboard(id: string): boolean {
    const res = this.db.prepare('DELETE FROM dashboards WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  public computeNextWidgetLayout(dashboardId: string, chartType: ChartConfig['chartType']): WidgetLayout {
    const dashboard = this.getDashboardDetail(dashboardId);
    const isKpi = chartType === 'kpi';
    const defaultW = isKpi ? 4 : 6;
    const defaultH = isKpi ? 3 : 6;
    const minW = isKpi ? 3 : 4;
    const minH = isKpi ? 2 : 4;

    if (!dashboard || dashboard.widgets.length === 0) {
      return { x: 0, y: 0, w: defaultW, h: defaultH, minW, minH };
    }

    // Place cleanly below the lowest row, or alongside on the last row if space remains
    const maxY = dashboard.widgets.reduce(
      (max, w) => Math.max(max, w.layout.y + w.layout.h),
      0,
    );

    const lastRowStartY = dashboard.widgets.reduce((max, w) => Math.max(max, w.layout.y), 0);
    const widgetsOnLastRow = dashboard.widgets.filter((w) => w.layout.y === lastRowStartY);
    const usedWidth = widgetsOnLastRow.reduce(
      (max, w) => Math.max(max, w.layout.x + w.layout.w),
      0,
    );

    if (usedWidth + defaultW <= 12 && widgetsOnLastRow.every((w) => w.layout.h === defaultH)) {
      return { x: usedWidth, y: lastRowStartY, w: defaultW, h: defaultH, minW, minH };
    }

    return { x: 0, y: maxY, w: defaultW, h: defaultH, minW, minH };
  }

  public addWidget(input: {
    dashboardId: string;
    datasetId: string;
    title: string;
    subtitle?: string | null;
    chartConfig: ChartConfig;
    layout?: WidgetLayout;
  }): DashboardWidget {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const layout = input.layout ?? this.computeNextWidgetLayout(input.dashboardId, input.chartConfig.chartType);

    this.db
      .prepare(
        `INSERT INTO widgets (
          id, dashboard_id, dataset_id, title, subtitle,
          chart_config_json, layout_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.dashboardId,
        input.datasetId,
        input.title,
        input.subtitle ?? null,
        JSON.stringify(input.chartConfig),
        JSON.stringify(layout),
        now,
        now,
      );

    this.db.prepare('UPDATE dashboards SET updated_at = ? WHERE id = ?').run(now, input.dashboardId);

    const row = this.db
      .prepare('SELECT * FROM widgets WHERE id = ?')
      .get(id) as unknown as RawWidgetRow;
    return this.mapWidget(row);
  }

  public updateWidget(
    dashboardId: string,
    widgetId: string,
    updates: {
      title?: string;
      subtitle?: string | null;
      chartConfig?: ChartConfig;
      layout?: WidgetLayout;
    },
  ): DashboardWidget | null {
    const existingRow = this.db
      .prepare('SELECT * FROM widgets WHERE id = ? AND dashboard_id = ?')
      .get(widgetId, dashboardId) as unknown as RawWidgetRow | undefined;
    if (!existingRow) return null;

    const existing = this.mapWidget(existingRow);
    const now = new Date().toISOString();

    this.db
      .prepare(
        `UPDATE widgets
         SET title = ?, subtitle = ?, chart_config_json = ?, layout_json = ?, updated_at = ?
         WHERE id = ? AND dashboard_id = ?`,
      )
      .run(
        updates.title ?? existing.title,
        updates.subtitle !== undefined ? updates.subtitle : existing.subtitle,
        JSON.stringify(updates.chartConfig ?? existing.chartConfig),
        JSON.stringify(updates.layout ?? existing.layout),
        now,
        widgetId,
        dashboardId,
      );

    this.db.prepare('UPDATE dashboards SET updated_at = ? WHERE id = ?').run(now, dashboardId);

    const row = this.db
      .prepare('SELECT * FROM widgets WHERE id = ?')
      .get(widgetId) as unknown as RawWidgetRow;
    return this.mapWidget(row);
  }

  public updateDashboardLayouts(
    dashboardId: string,
    layouts: Array<{ widgetId: string; layout: WidgetLayout }>,
  ): DashboardDetail | null {
    const existing = this.getDashboardDetail(dashboardId);
    if (!existing) return null;
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      'UPDATE widgets SET layout_json = ?, updated_at = ? WHERE id = ? AND dashboard_id = ?',
    );

    this.db.exec('BEGIN');
    try {
      for (const item of layouts) {
        stmt.run(JSON.stringify(item.layout), now, item.widgetId, dashboardId);
      }
      this.db.prepare('UPDATE dashboards SET updated_at = ? WHERE id = ?').run(now, dashboardId);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return this.getDashboardDetail(dashboardId);
  }

  public deleteWidget(dashboardId: string, widgetId: string): boolean {
    const res = this.db
      .prepare('DELETE FROM widgets WHERE id = ? AND dashboard_id = ?')
      .run(widgetId, dashboardId);
    if (Number(res.changes) > 0) {
      this.db
        .prepare('UPDATE dashboards SET updated_at = ? WHERE id = ?')
        .run(new Date().toISOString(), dashboardId);
      return true;
    }
    return false;
  }
}
