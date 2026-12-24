import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import type {
  ChartConfig,
  ChartQueryResult,
  DashboardBlueprint,
  DatasetExportFormat,
  ImportBlueprintResult,
} from '@prism/shared';
import type { AppDatabase } from '../db/database.js';
import {
  assertSafeStorageColumn,
  assertSafeTableName,
  type AnalyticsRepository,
  type StoredDatasetRecord,
} from '../db/repository.js';
import { executeChartQuery, executeChartQueryAsync } from './queryEngine.js';
import { getSharedDuckDbWorker } from './duckdbBridge.js';
import { runPythonModule } from './curation/pythonBridge.js';

export interface ExportFilePayload {
  buffer: Buffer;
  contentType: string;
  extension: string;
  fileName: string;
}

export function sanitizeDownloadName(raw: string, fallback = 'export'): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean || fallback;
}

function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function loadAllDatasetRows(
  appDb: AppDatabase,
  dataset: StoredDatasetRecord,
  options: { search?: string; sortBy?: string; sortDir?: 'asc' | 'desc'; maxRows?: number } = {},
): Record<string, unknown>[] {
  const safeTable = assertSafeTableName(dataset.tableName);
  const colMap = new Map(dataset.columns.map((c) => [c.name, c]));
  const params: Array<string | number | null> = [];
  let whereSql = '';

  const searchTerm = options.search?.trim();
  if (searchTerm) {
    const clauses = dataset.columns.map(
      (c) => `LOWER(CAST("${assertSafeStorageColumn(c.storageName)}" AS TEXT)) LIKE ?`,
    );
    whereSql = `WHERE (${clauses.join(' OR ')})`;
    for (let i = 0; i < dataset.columns.length; i++) {
      params.push(`%${searchTerm.toLowerCase()}%`);
    }
  }

  let orderSql = 'ORDER BY "_row_id" ASC';
  if (options.sortBy && colMap.has(options.sortBy)) {
    const col = colMap.get(options.sortBy)!;
    const dir = options.sortDir === 'desc' ? 'DESC' : 'ASC';
    orderSql = `ORDER BY "${assertSafeStorageColumn(col.storageName)}" ${dir} NULLS LAST`;
  }

  const selectCols = dataset.columns
    .map((c) => `"${assertSafeStorageColumn(c.storageName)}"`)
    .join(', ');
  const limit = Math.max(1, Math.min(250_000, options.maxRows ?? 200_000));

  const rawRows = appDb.db
    .prepare(`SELECT ${selectCols} FROM "${safeTable}" ${whereSql} ${orderSql} LIMIT ?`)
    .all(...params, limit) as Record<string, unknown>[];

  return rawRows.map((raw) => {
    const out: Record<string, unknown> = {};
    for (const c of dataset.columns) {
      out[c.name] = raw[c.storageName] ?? null;
    }
    return out;
  });
}

export async function exportDatasetToFormat(
  appDb: AppDatabase,
  dataset: StoredDatasetRecord,
  format: DatasetExportFormat,
  options: { search?: string; sortBy?: string; sortDir?: 'asc' | 'desc' } = {},
): Promise<ExportFilePayload> {
  const baseName = sanitizeDownloadName(dataset.name, 'dataset');
  const headers = dataset.columns.map((c) => c.name);

  // Native DuckDB export path for Parquet-backed datasets (zero SQLite round-trip!)
  if (dataset.storageFormat === 'parquet' && dataset.parquetPath) {
    if (format === 'parquet' && !options.search && !options.sortBy) {
      return {
        buffer: fs.readFileSync(dataset.parquetPath),
        contentType: 'application/vnd.apache.parquet',
        extension: 'parquet',
        fileName: `${baseName}.parquet`,
      };
    }

    const worker = getSharedDuckDbWorker();
    const tmpToken = crypto.randomBytes(6).toString('hex');
    if (format === 'parquet' || format === 'csv' || format === 'json') {
      const tmpOut = path.join(os.tmpdir(), `prism_pq_exp_${tmpToken}.${format}`);
      try {
        await worker.exportParquetRows({
          parquetPath: dataset.parquetPath,
          columns: dataset.columns,
          outputPath: tmpOut,
          format,
          search: options.search,
          sortBy: options.sortBy,
          sortDir: options.sortDir,
        });
        return {
          buffer: fs.readFileSync(tmpOut),
          contentType:
            format === 'parquet'
              ? 'application/vnd.apache.parquet'
              : format === 'csv'
                ? 'text/csv; charset=utf-8'
                : 'application/json; charset=utf-8',
          extension: format,
          fileName: `${baseName}.${format}`,
        };
      } finally {
        fs.rmSync(tmpOut, { force: true });
      }
    }

    // XLSX from Parquet: export JSON via DuckDB then build Excel workbook
    const tmpJson = path.join(os.tmpdir(), `prism_pq_xlsx_${tmpToken}.json`);
    try {
      await worker.exportParquetRows({
        parquetPath: dataset.parquetPath,
        columns: dataset.columns,
        outputPath: tmpJson,
        format: 'json',
        search: options.search,
        sortBy: options.sortBy,
        sortDir: options.sortDir,
      });
      const rows = JSON.parse(fs.readFileSync(tmpJson, 'utf8')) as Record<string, unknown>[];
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet(dataset.name.slice(0, 31) || 'Data');
      sheet.addRow(headers);
      sheet.getRow(1).font = { bold: true };
      for (const row of rows.slice(0, 200_000)) {
        sheet.addRow(headers.map((h) => row[h] ?? null));
      }
      const rawBuf = await workbook.xlsx.writeBuffer();
      return {
        buffer: Buffer.from(rawBuf),
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        extension: 'xlsx',
        fileName: `${baseName}.xlsx`,
      };
    } finally {
      fs.rmSync(tmpJson, { force: true });
    }
  }

  const rows = loadAllDatasetRows(appDb, dataset, options);

  if (format === 'json') {
    const buffer = Buffer.from(JSON.stringify(rows, null, 2), 'utf8');
    return {
      buffer,
      contentType: 'application/json; charset=utf-8',
      extension: 'json',
      fileName: `${baseName}.json`,
    };
  }

  if (format === 'csv') {
    const lines: string[] = [headers.map(escapeCsvCell).join(',')];
    for (const row of rows) {
      lines.push(headers.map((h) => escapeCsvCell(row[h])).join(','));
    }
    return {
      buffer: Buffer.from(lines.join('\r\n'), 'utf8'),
      contentType: 'text/csv; charset=utf-8',
      extension: 'csv',
      fileName: `${baseName}.csv`,
    };
  }

  if (format === 'xlsx') {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet(dataset.name.slice(0, 31) || 'Data');
    sheet.addRow(headers);
    sheet.getRow(1).font = { bold: true };
    for (const row of rows) {
      sheet.addRow(headers.map((h) => row[h] ?? null));
    }
    const rawBuf = await workbook.xlsx.writeBuffer();
    return {
      buffer: Buffer.from(rawBuf),
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      extension: 'xlsx',
      fileName: `${baseName}.xlsx`,
    };
  }

  // Parquet via Python Polars helper
  const tmpToken = crypto.randomBytes(6).toString('hex');
  const tmpJson = path.join(os.tmpdir(), `prism_exp_${tmpToken}.json`);
  const tmpParquet = path.join(os.tmpdir(), `prism_exp_${tmpToken}.parquet`);
  try {
    fs.writeFileSync(tmpJson, JSON.stringify({ columns: headers, rows }), 'utf8');
    const exec = await runPythonModule(
      'export_helper.py',
      ['--mode', 'json-to-parquet', '--input', tmpJson, '--output', tmpParquet],
      { timeoutMs: 60_000 },
    );
    if (exec.exitCode !== 0 || !fs.existsSync(tmpParquet)) {
      throw new Error(`Parquet export failed: ${exec.stderr || exec.stdout}`);
    }
    const buffer = fs.readFileSync(tmpParquet);
    return {
      buffer,
      contentType: 'application/vnd.apache.parquet',
      extension: 'parquet',
      fileName: `${baseName}.parquet`,
    };
  } finally {
    fs.rmSync(tmpJson, { force: true });
    fs.rmSync(tmpParquet, { force: true });
  }
}

export async function exportCuratedParquetFile(
  parquetPath: string,
  format: 'parquet' | 'csv',
): Promise<ExportFilePayload> {
  const baseName = sanitizeDownloadName(path.parse(parquetPath).name, 'curated_dataset');
  if (format === 'parquet' || parquetPath.toLowerCase().endsWith('.csv')) {
    const isCsv = parquetPath.toLowerCase().endsWith('.csv');
    return {
      buffer: fs.readFileSync(parquetPath),
      contentType: isCsv ? 'text/csv; charset=utf-8' : 'application/vnd.apache.parquet',
      extension: isCsv ? 'csv' : 'parquet',
      fileName: `${baseName}.${isCsv ? 'csv' : 'parquet'}`,
    };
  }

  const tmpCsv = path.join(os.tmpdir(), `prism_cur_csv_${crypto.randomBytes(6).toString('hex')}.csv`);
  try {
    const exec = await runPythonModule(
      'export_helper.py',
      ['--mode', 'parquet-to-csv', '--input', parquetPath, '--output', tmpCsv],
      { timeoutMs: 60_000 },
    );
    if (exec.exitCode !== 0 || !fs.existsSync(tmpCsv)) {
      throw new Error(`CSV conversion failed: ${exec.stderr || exec.stdout}`);
    }
    return {
      buffer: fs.readFileSync(tmpCsv),
      contentType: 'text/csv; charset=utf-8',
      extension: 'csv',
      fileName: `${baseName}.csv`,
    };
  } finally {
    fs.rmSync(tmpCsv, { force: true });
  }
}

function extractRequiredColumns(cfg: ChartConfig): string[] {
  const cols = new Set<string>();
  if (cfg.xColumn) cols.add(cfg.xColumn);
  if (cfg.yColumn) cols.add(cfg.yColumn);
  if (cfg.seriesColumn) cols.add(cfg.seriesColumn);
  if (cfg.sizeColumn) cols.add(cfg.sizeColumn);
  if (cfg.kpiSparklineDateColumn) cols.add(cfg.kpiSparklineDateColumn);
  for (const yc of cfg.yColumns ?? []) cols.add(yc);
  for (const f of cfg.filters ?? []) cols.add(f.column);
  return Array.from(cols);
}

export function exportDashboardBlueprint(
  repo: AnalyticsRepository,
  dashboardId: string,
): DashboardBlueprint | null {
  const dash = repo.getDashboardDetail(dashboardId);
  if (!dash) return null;

  const dsSummaries = repo.listDatasets();
  const dsNameById = new Map(dsSummaries.map((d) => [d.id, d.name]));

  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    name: dash.name,
    description: dash.description,
    globalFilters: dash.globalFilters,
    widgets: dash.widgets.map((w) => ({
      sourceDatasetId: w.datasetId,
      sourceDatasetName: dsNameById.get(w.datasetId),
      requiredColumns: extractRequiredColumns(w.chartConfig),
      title: w.title,
      subtitle: w.subtitle,
      chartConfig: w.chartConfig,
      layout: w.layout,
    })),
  };
}

export function importDashboardBlueprint(
  repo: AnalyticsRepository,
  input: {
    blueprint: {
      name: string;
      description?: string | null;
      globalFilters?: DashboardBlueprint['globalFilters'];
      widgets?: Array<{
        sourceDatasetId: string;
        sourceDatasetName?: string;
        requiredColumns?: string[];
        title: string;
        subtitle?: string | null;
        chartConfig: ChartConfig;
        layout: DashboardBlueprint['widgets'][number]['layout'];
      }>;
    };
    name?: string;
    targetDatasetId?: string;
    datasetIdMap?: Record<string, string>;
  },
): ImportBlueprintResult {
  const existingDatasets = repo.listDatasets();
  const dsById = new Set(existingDatasets.map((d) => d.id));
  const dsIdByName = new Map(existingDatasets.map((d) => [d.name.toLowerCase(), d.id]));
  const columnsCache = new Map<string, Set<string>>();

  const getDatasetColumns = (id: string): Set<string> => {
    if (!columnsCache.has(id)) {
      const detail = repo.getDatasetDetail(id);
      columnsCache.set(id, new Set((detail?.columns ?? []).map((c) => c.name)));
    }
    return columnsCache.get(id)!;
  };

  if (input.targetDatasetId && !dsById.has(input.targetDatasetId)) {
    throw new Error(`Target dataset "${input.targetDatasetId}" was not found.`);
  }

  const created = repo.createDashboard({
    name: input.name?.trim() || `${input.blueprint.name} (Imported)`,
    description: input.blueprint.description ?? null,
    globalFilters: input.blueprint.globalFilters ?? [],
  });

  let widgetsImported = 0;
  let widgetsSkipped = 0;
  const warnings: string[] = [];

  for (const w of input.blueprint.widgets ?? []) {
    let resolvedDatasetId: string | null = null;
    if (input.datasetIdMap?.[w.sourceDatasetId] && dsById.has(input.datasetIdMap[w.sourceDatasetId]!)) {
      resolvedDatasetId = input.datasetIdMap[w.sourceDatasetId]!;
    } else if (input.targetDatasetId) {
      resolvedDatasetId = input.targetDatasetId;
    } else if (dsById.has(w.sourceDatasetId)) {
      resolvedDatasetId = w.sourceDatasetId;
    } else if (w.sourceDatasetName && dsIdByName.has(w.sourceDatasetName.toLowerCase())) {
      resolvedDatasetId = dsIdByName.get(w.sourceDatasetName.toLowerCase())!;
    }

    if (!resolvedDatasetId) {
      widgetsSkipped++;
      warnings.push(
        `Skipped widget "${w.title}": source dataset "${w.sourceDatasetName || w.sourceDatasetId}" not found.`,
      );
      continue;
    }

    const availableCols = getDatasetColumns(resolvedDatasetId);
    const reqCols =
      w.requiredColumns && w.requiredColumns.length > 0
        ? w.requiredColumns
        : extractRequiredColumns(w.chartConfig);
    const missingCols = reqCols.filter((c) => !availableCols.has(c));
    if (missingCols.length > 0) {
      warnings.push(
        `Widget "${w.title}" references columns missing from target dataset: ${missingCols.join(', ')}.`,
      );
    }

    repo.addWidget({
      dashboardId: created.id,
      datasetId: resolvedDatasetId,
      title: w.title,
      subtitle: w.subtitle ?? null,
      chartConfig: w.chartConfig,
      layout: w.layout,
    });
    widgetsImported++;
  }

  return {
    dashboard: repo.getDashboardDetail(created.id)!,
    widgetsImported,
    widgetsSkipped,
    warnings,
  };
}

function escapeHtml(text: unknown): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderWidgetSnapshotBody(res: ChartQueryResult): string {
  if (res.chartType === 'kpi' && res.kpi) {
    const val = res.kpi.value !== null && res.kpi.value !== undefined ? res.kpi.value.toLocaleString() : '—';
    const sym = res.kpi.numberFormat === 'currency' ? (res.kpi.currencySymbol ?? '$') : '';
    const pct = res.kpi.numberFormat === 'percent' ? '%' : '';
    return `<div class="kpi-val">${escapeHtml(`${sym}${val}${pct}`)}</div>
      <div class="kpi-meta">${escapeHtml(res.kpi.aggregation.toUpperCase())}${res.kpi.columnName ? ` of ${escapeHtml(res.kpi.columnName)}` : ''} • ${res.kpi.rowCount.toLocaleString()} rows</div>`;
  }

  if (res.chartType === 'table' && res.table) {
    const cols = res.table.columns.slice(0, 8);
    const head = cols.map((c) => `<th>${escapeHtml(c.name)}</th>`).join('');
    const rowsHtml = res.table.rows
      .slice(0, 20)
      .map(
        (r) =>
          `<tr>${cols.map((c) => `<td>${escapeHtml(r[c.name] ?? '')}</td>`).join('')}</tr>`,
      )
      .join('');
    return `<table><thead><tr>${head}</tr></thead><tbody>${rowsHtml}</tbody></table>`;
  }

  if ((res.chartType === 'pie' || res.chartType === 'donut') && res.pieData) {
    const total = res.pieData.reduce((s, d) => s + d.value, 0) || 1;
    const rowsHtml = res.pieData
      .map((d) => {
        const pct = ((d.value / total) * 100).toFixed(1);
        return `<tr><td>${escapeHtml(d.name)}</td><td class="num">${d.value.toLocaleString()}</td><td class="num">${pct}%</td></tr>`;
      })
      .join('');
    return `<table><thead><tr><th>Category</th><th class="num">Value</th><th class="num">Share</th></tr></thead><tbody>${rowsHtml}</tbody></table>`;
  }

  if (res.chartType === 'histogram' && res.histogramBins) {
    const maxCnt = Math.max(1, ...res.histogramBins.map((b) => b.count));
    const rowsHtml = res.histogramBins
      .map(
        (b) =>
          `<tr><td>${escapeHtml(b.label)}</td><td class="num">${b.count.toLocaleString()}</td><td class="bar-cell"><div class="bar" style="width:${Math.round((b.count / maxCnt) * 100)}%"></div></td></tr>`,
      )
      .join('');
    return `<table><thead><tr><th>Range</th><th class="num">Count</th><th>Distribution</th></tr></thead><tbody>${rowsHtml}</tbody></table>`;
  }

  if (res.categories && res.series && res.series.length > 0) {
    const seriesHeads = res.series.map((s) => `<th class="num">${escapeHtml(s.name)}</th>`).join('');
    const maxVal = Math.max(
      1,
      ...res.series.flatMap((s) => s.values.map((v) => Math.abs(Number(v ?? 0)))),
    );
    const rowsHtml = res.categories
      .slice(0, 30)
      .map((cat, idx) => {
        const vals = res.series!
          .map((s) => `<td class="num">${s.values[idx] !== null && s.values[idx] !== undefined ? Number(s.values[idx]).toLocaleString() : '—'}</td>`)
          .join('');
        const firstVal = Math.abs(Number(res.series![0]!.values[idx] ?? 0));
        return `<tr><td>${escapeHtml(cat)}</td>${vals}<td class="bar-cell"><div class="bar" style="width:${Math.round((firstVal / maxVal) * 100)}%"></div></td></tr>`;
      })
      .join('');
    return `<table><thead><tr><th>Category</th>${seriesHeads}<th>Relative</th></tr></thead><tbody>${rowsHtml}</tbody></table>`;
  }

  return `<p class="muted">Summary: ${res.filteredRowCount.toLocaleString()} matching rows (${escapeHtml(res.chartType)}).</p>`;
}

export async function buildDashboardHtmlSnapshotAsync(
  appDb: AppDatabase,
  repo: AnalyticsRepository,
  dashboardId: string,
): Promise<{ html: string; fileName: string } | null> {
  const dash = repo.getDashboardDetail(dashboardId);
  if (!dash) return null;

  const cards = await Promise.all(
    dash.widgets.map(async (w) => {
      const ds = repo.getStoredDataset(w.datasetId);
      if (!ds) {
        return `<section class="card"><h2>${escapeHtml(w.title)}</h2><p class="muted">Source dataset unavailable.</p></section>`;
      }
      let bodyHtml: string;
      try {
        const result = await executeChartQueryAsync(appDb, ds, {
          config: w.chartConfig,
          page: 1,
          pageSize: 20,
        });
        bodyHtml = renderWidgetSnapshotBody(result);
      } catch (err) {
        bodyHtml = `<p class="err">${escapeHtml(err instanceof Error ? err.message : 'Query error')}</p>`;
      }
      return `<section class="card">
        <div class="card-head">
          <div>
            <h2>${escapeHtml(w.title)}</h2>
            ${w.subtitle ? `<p class="sub">${escapeHtml(w.subtitle)}</p>` : ''}
          </div>
          <span class="badge">${escapeHtml(ds.name)} · ${escapeHtml(w.chartConfig.chartType)}</span>
        </div>
        ${bodyHtml}
      </section>`;
    }),
  );

  const cardsHtml = cards.join('\n');
  const generatedAt = new Date().toISOString();
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(dash.name)} — Prism Analytics Snapshot</title>
  <style>
    :root { --bg:#e9eef5; --card:#ffffff; --text:#0b111c; --muted:#475569; --border:#cbd5e1; --accent:#1449d6; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--text); padding:28px; }
    .wrap { max-width:1180px; margin:0 auto; }
    header { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:flex-end; gap:12px; margin-bottom:22px; border-bottom:2px solid var(--border); padding-bottom:14px; }
    h1 { margin:0; font-size:24px; }
    .meta { font-size:12px; color:var(--muted); }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(360px,1fr)); gap:16px; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:16px; padding:18px; break-inside:avoid; }
    .card-head { display:flex; justify-content:space-between; align-items:flex-start; gap:10px; margin-bottom:12px; }
    h2 { margin:0; font-size:15px; }
    .sub { margin:3px 0 0; font-size:12px; color:var(--muted); }
    .badge { font-size:11px; background:#eef4ff; color:var(--accent); border-radius:999px; padding:3px 9px; white-space:nowrap; font-weight:600; }
    .kpi-val { font-size:34px; font-weight:800; color:var(--accent); letter-spacing:-0.02em; }
    .kpi-meta { font-size:12px; color:var(--muted); margin-top:4px; }
    table { width:100%; border-collapse:collapse; font-size:12px; }
    th, td { text-align:left; padding:6px 8px; border-bottom:1px solid #e2e8f0; }
    th { font-size:11px; text-transform:uppercase; color:var(--muted); background:#f8fafc; }
    .num { text-align:right; font-variant-numeric:tabular-nums; }
    .bar-cell { width:90px; }
    .bar { height:8px; border-radius:999px; background:linear-gradient(90deg,#1449d6,#4b92ff); }
    .muted { color:var(--muted); font-size:12px; }
    .err { color:#be123c; font-size:12px; }
    @media print { body { background:#fff; padding:12px; } .card { box-shadow:none; } }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>${escapeHtml(dash.name)}</h1>
        ${dash.description ? `<div class="meta">${escapeHtml(dash.description)}</div>` : ''}
      </div>
      <div class="meta">Offline Snapshot · Prism Analytics · Generated ${escapeHtml(generatedAt)}</div>
    </header>
    <div class="grid">
      ${cardsHtml}
    </div>
  </div>
</body>
</html>`;

  return {
    html,
    fileName: `${sanitizeDownloadName(dash.name, 'dashboard')}_snapshot.html`,
  };
}

export function buildDashboardHtmlSnapshot(
  appDb: AppDatabase,
  repo: AnalyticsRepository,
  dashboardId: string,
): { html: string; fileName: string } | null {
  const dash = repo.getDashboardDetail(dashboardId);
  if (!dash) return null;

  const cardsHtml = dash.widgets
    .map((w) => {
      const ds = repo.getStoredDataset(w.datasetId);
      if (!ds) {
        return `<section class="card"><h2>${escapeHtml(w.title)}</h2><p class="muted">Source dataset unavailable.</p></section>`;
      }
      let bodyHtml: string;
      try {
        const result = executeChartQuery(appDb, ds, {
          config: w.chartConfig,
          page: 1,
          pageSize: 20,
        });
        bodyHtml = renderWidgetSnapshotBody(result);
      } catch (err) {
        bodyHtml = `<p class="err">${escapeHtml(err instanceof Error ? err.message : 'Query error')}</p>`;
      }
      return `<section class="card">
        <div class="card-head">
          <div>
            <h2>${escapeHtml(w.title)}</h2>
            ${w.subtitle ? `<p class="sub">${escapeHtml(w.subtitle)}</p>` : ''}
          </div>
          <span class="badge">${escapeHtml(ds.name)} · ${escapeHtml(w.chartConfig.chartType)}</span>
        </div>
        ${bodyHtml}
      </section>`;
    })
    .join('\n');

  const generatedAt = new Date().toISOString();
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(dash.name)} — Prism Analytics Snapshot</title>
  <style>
    :root { --bg:#e9eef5; --card:#ffffff; --text:#0b111c; --muted:#475569; --border:#cbd5e1; --accent:#1449d6; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--text); padding:28px; }
    .wrap { max-width:1180px; margin:0 auto; }
    header { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:flex-end; gap:12px; margin-bottom:22px; border-bottom:2px solid var(--border); padding-bottom:14px; }
    h1 { margin:0; font-size:24px; }
    .meta { font-size:12px; color:var(--muted); }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(360px,1fr)); gap:16px; }
    .card { background:var(--card); border:1px solid var(--border); border-radius:16px; padding:18px; break-inside:avoid; }
    .card-head { display:flex; justify-content:space-between; align-items:flex-start; gap:10px; margin-bottom:12px; }
    h2 { margin:0; font-size:15px; }
    .sub { margin:3px 0 0; font-size:12px; color:var(--muted); }
    .badge { font-size:11px; background:#eef4ff; color:var(--accent); border-radius:999px; padding:3px 9px; white-space:nowrap; font-weight:600; }
    .kpi-val { font-size:34px; font-weight:800; color:var(--accent); letter-spacing:-0.02em; }
    .kpi-meta { font-size:12px; color:var(--muted); margin-top:4px; }
    table { width:100%; border-collapse:collapse; font-size:12px; }
    th, td { text-align:left; padding:6px 8px; border-bottom:1px solid #e2e8f0; }
    th { font-size:11px; text-transform:uppercase; color:var(--muted); background:#f8fafc; }
    .num { text-align:right; font-variant-numeric:tabular-nums; }
    .bar-cell { width:90px; }
    .bar { height:8px; border-radius:999px; background:linear-gradient(90deg,#1449d6,#4b92ff); }
    .muted { color:var(--muted); font-size:12px; }
    .err { color:#be123c; font-size:12px; }
    @media print { body { background:#fff; padding:12px; } .card { box-shadow:none; } }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>${escapeHtml(dash.name)}</h1>
        ${dash.description ? `<div class="meta">${escapeHtml(dash.description)}</div>` : ''}
      </div>
      <div class="meta">Offline Snapshot · Prism Analytics · Generated ${escapeHtml(generatedAt)}</div>
    </header>
    <div class="grid">
      ${cardsHtml}
    </div>
  </div>
</body>
</html>`;

  return {
    html,
    fileName: `${sanitizeDownloadName(dash.name, 'dashboard')}_snapshot.html`,
  };
}
