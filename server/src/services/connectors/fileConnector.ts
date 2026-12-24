import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse as parseCsvSync } from 'csv-parse/sync';
import ExcelJS from 'exceljs';
import type { DataPreviewResult } from '@prism/shared';
import { runPythonModule } from '../curation/pythonBridge.js';
import { getSharedDuckDbWorker } from '../duckdbBridge.js';

export interface ParsedFileResult {
  fileType: 'csv' | 'xlsx' | 'json' | 'parquet' | 'duckdb';
  rows: Record<string, unknown>[];
  delimiter?: string;
  sheets?: string[];
  selectedSheet?: string;
  tables?: string[];
  selectedTable?: string;
}

export function detectCsvDelimiter(text: string): string {
  const candidates = [',', ';', '\t', '|'];
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, 10);

  if (lines.length === 0) return ',';

  let bestDelimiter = ',';
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = lines.map((line) => {
      let inQuotes = false;
      let count = 0;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') inQuotes = !inQuotes;
        else if (ch === delim && !inQuotes) count++;
      }
      return count;
    });

    const first = counts[0] ?? 0;
    if (first === 0) continue;
    const consistentLines = counts.filter((c) => c === first).length;
    const score = consistentLines * 100 + first;
    if (score > bestScore) {
      bestScore = score;
      bestDelimiter = delim;
    }
  }

  return bestDelimiter;
}

export function parseCsvText(
  rawText: string,
  options: { delimiter?: string; maxRows?: number } = {},
): { rows: Record<string, unknown>[]; delimiter: string } {
  const text = rawText.replace(/^\uFEFF/, '');
  if (!text.trim()) {
    throw new Error('CSV content is empty.');
  }

  const delimiter = options.delimiter || detectCsvDelimiter(text);
  const records = parseCsvSync(text, {
    columns: (headers: string[]) =>
      headers.map((h, i) => {
        const trimmed = String(h ?? '').trim();
        return trimmed || `Column ${i + 1}`;
      }),
    delimiter,
    skip_empty_lines: true,
    relax_column_count: true,
    relax_quotes: true,
    trim: true,
    to: options.maxRows,
  }) as Record<string, unknown>[];

  if (records.length === 0) {
    throw new Error('No data rows found in CSV.');
  }

  return { rows: records, delimiter };
}

function unwrapExcelCellValue(val: ExcelJS.CellValue): unknown {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) return val;
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return val;
  }
  if (typeof val === 'object') {
    if ('result' in val) {
      return unwrapExcelCellValue((val as ExcelJS.CellFormulaValue).result as ExcelJS.CellValue);
    }
    if ('richText' in val && Array.isArray((val as ExcelJS.CellRichTextValue).richText)) {
      return (val as ExcelJS.CellRichTextValue).richText.map((r) => r.text).join('');
    }
    if ('text' in val && typeof (val as ExcelJS.CellHyperlinkValue).text === 'string') {
      return (val as ExcelJS.CellHyperlinkValue).text;
    }
    if ('error' in val) {
      return null;
    }
  }
  return String(val);
}

export async function parseExcelBuffer(
  buffer: Buffer,
  options: { sheetName?: string; maxRows?: number } = {},
): Promise<{ rows: Record<string, unknown>[]; sheets: string[]; selectedSheet: string }> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);

  const sheets = workbook.worksheets.map((ws) => ws.name);
  if (sheets.length === 0) {
    throw new Error('Excel workbook contains no worksheets.');
  }

  const selectedSheet =
    options.sheetName && sheets.includes(options.sheetName) ? options.sheetName : sheets[0]!;
  const worksheet = workbook.getWorksheet(selectedSheet);
  if (!worksheet) {
    throw new Error(`Worksheet "${selectedSheet}" not found.`);
  }

  let headers: string[] | null = null;
  const rows: Record<string, unknown>[] = [];
  const maxRows = options.maxRows ?? 200000;

  worksheet.eachRow({ includeEmpty: false }, (row) => {
    if (rows.length >= maxRows) return;

    const rawValues = row.values as unknown[];
    // ExcelJS row.values is 1-indexed (index 0 is undefined)
    const cells: unknown[] = [];
    for (let c = 1; c < rawValues.length; c++) {
      cells.push(unwrapExcelCellValue(rawValues[c] as ExcelJS.CellValue));
    }

    const hasAnyValue = cells.some((v) => v !== null && v !== undefined && String(v).trim() !== '');
    if (!hasAnyValue) return;

    if (!headers) {
      headers = cells.map((cell, idx) => {
        const label = cell === null || cell === undefined ? '' : String(cell).trim();
        return label || `Column ${idx + 1}`;
      });
      return;
    }

    const record: Record<string, unknown> = {};
    const colCount = Math.max(headers.length, cells.length);
    for (let i = 0; i < colCount; i++) {
      const key = headers[i] ?? `Column ${i + 1}`;
      record[key] = i < cells.length ? cells[i] ?? null : null;
    }
    rows.push(record);
  });

  if (rows.length === 0) {
    throw new Error(`Worksheet "${selectedSheet}" contains no data rows.`);
  }

  return { rows, sheets, selectedSheet };
}

function getByDotPath(obj: unknown, dotPath: string): unknown {
  const cleaned = dotPath.trim().replace(/^\$\.?/, '');
  if (!cleaned) return obj;
  const parts = cleaned.split('.').filter(Boolean);
  let current: unknown = obj;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function findFirstObjectArray(root: unknown): unknown[] | null {
  if (Array.isArray(root)) {
    return root;
  }
  if (!root || typeof root !== 'object') return null;

  const queue: Array<{ node: Record<string, unknown>; depth: number }> = [
    { node: root as Record<string, unknown>, depth: 0 },
  ];
  let bestArray: unknown[] | null = null;

  while (queue.length > 0) {
    const { node, depth } = queue.shift()!;
    for (const val of Object.values(node)) {
      if (Array.isArray(val) && val.length > 0) {
        const hasObjects = val.some((item) => item && typeof item === 'object' && !Array.isArray(item));
        if (hasObjects && (!bestArray || val.length > bestArray.length)) {
          bestArray = val;
        }
      } else if (val && typeof val === 'object' && depth < 3) {
        queue.push({ node: val as Record<string, unknown>, depth: depth + 1 });
      }
    }
  }

  return bestArray;
}

function flattenRecord(item: unknown): Record<string, unknown> {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return { value: item ?? null };
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
    if (v === null || v === undefined || typeof v !== 'object' || v instanceof Date) {
      out[k] = v ?? null;
    } else if (Array.isArray(v)) {
      out[k] = v.every((el) => el === null || typeof el !== 'object')
        ? v.join(', ')
        : JSON.stringify(v);
    } else {
      // Flatten 1 level deep so nested API payloads graph cleanly
      const entries = Object.entries(v as Record<string, unknown>);
      if (entries.length === 0) {
        out[k] = null;
      } else {
        for (const [childKey, childVal] of entries) {
          const flatKey = `${k}.${childKey}`;
          out[flatKey] =
            childVal !== null && typeof childVal === 'object'
              ? JSON.stringify(childVal)
              : (childVal ?? null);
        }
      }
    }
  }
  return out;
}

export function parseJsonText(
  rawText: string,
  options: { jsonPath?: string; maxRows?: number } = {},
): Record<string, unknown>[] {
  const text = rawText.replace(/^\uFEFF/, '').trim();
  if (!text) {
    throw new Error('JSON content is empty.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Support NDJSON / JSON Lines
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length > 0 && lines.every((l) => l.trim().startsWith('{'))) {
      parsed = lines.map((l) => JSON.parse(l));
    } else {
      throw new Error('Invalid JSON syntax.');
    }
  }

  let target: unknown = options.jsonPath ? getByDotPath(parsed, options.jsonPath) : parsed;
  if (options.jsonPath && target === undefined) {
    throw new Error(`JSON path "${options.jsonPath}" did not match any value.`);
  }

  let arr: unknown[] | null = Array.isArray(target) ? target : findFirstObjectArray(target);
  if (!arr && target && typeof target === 'object') {
    arr = [target];
  }

  if (!arr || arr.length === 0) {
    throw new Error(
      'Could not find an array of records in this JSON payload. Try specifying a JSON path (e.g. "data.items").',
    );
  }

  const limit = options.maxRows ?? 200000;
  return arr.slice(0, limit).map(flattenRecord);
}

export function detectFileType(fileName: string): 'csv' | 'xlsx' | 'json' | 'parquet' | 'duckdb' {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.duckdb')) return 'duckdb';
  if (lower.endsWith('.parquet') || lower.endsWith('.pq')) return 'parquet';
  if (lower.endsWith('.xlsx')) return 'xlsx';
  if (lower.endsWith('.json') || lower.endsWith('.ndjson') || lower.endsWith('.jsonl')) {
    return 'json';
  }
  if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) {
    return 'csv';
  }
  if (lower.endsWith('.xls')) {
    throw new Error('Legacy .xls binary files are not supported. Please save as .xlsx or .csv.');
  }
  throw new Error('Unsupported file type. Supported formats: .csv, .tsv, .xlsx, .json, .parquet, .duckdb.');
}

export async function exportDuckDbTableToTempParquet(
  duckdbFilePath: string,
  tableName?: string,
): Promise<{ tempParquetPath: string; selectedTable: string; tables: string[]; rowCount: number }> {
  const tmpDir = path.join(os.tmpdir(), 'prism-duckdb-import');
  fs.mkdirSync(tmpDir, { recursive: true });
  const tempParquetPath = path.join(
    tmpDir,
    `duckdb_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.parquet`,
  );
  const worker = getSharedDuckDbWorker();
  try {
    const res = await worker.exportDuckDbTableToParquet({
      duckdbPath: duckdbFilePath,
      tableName,
      outputPath: tempParquetPath,
    });
    return {
      tempParquetPath,
      selectedTable: res.selectedTable,
      tables: res.tables,
      rowCount: res.rowCount,
    };
  } catch (err) {
    fs.rmSync(tempParquetPath, { force: true });
    throw err;
  }
}

async function parseParquetPath(
  filePath: string,
  maxRows = 200000,
): Promise<Record<string, unknown>[]> {
  const exec = await runPythonModule(
    'verifier.py',
    ['--export-rows', '--file', filePath, '--limit', String(Math.max(1, maxRows))],
    { timeoutMs: 60_000 },
  );
  if (exec.exitCode !== 0) {
    throw new Error(`Failed to read Parquet file: ${exec.stderr || exec.stdout}`);
  }
  const trimmed = exec.stdout.trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start === -1 || end === -1) {
    throw new Error('Unexpected Parquet reader response.');
  }
  const parsed = JSON.parse(trimmed.slice(start, end + 1)) as { rows?: Record<string, unknown>[] };
  const rows = parsed.rows ?? [];
  if (rows.length === 0) {
    throw new Error('Parquet file contains no data rows.');
  }
  return rows;
}

export async function parseUploadedFilePath(
  fileName: string,
  filePath: string,
  options: { sheetName?: string; jsonPath?: string; delimiter?: string; maxRows?: number } = {},
): Promise<ParsedFileResult> {
  const fileType = detectFileType(fileName);

  if (fileType === 'parquet') {
    const rows = await parseParquetPath(filePath, options.maxRows ?? 200000);
    return { fileType: 'parquet', rows };
  }

  const buffer = fs.readFileSync(filePath);
  return parseUploadedFile(fileName, buffer, options);
}

export async function inspectUploadedFilePath(
  fileName: string,
  filePath: string,
  options: { sheetName?: string; tableName?: string; jsonPath?: string; delimiter?: string } = {},
): Promise<DataPreviewResult> {
  const fileType = detectFileType(fileName);
  if (fileType === 'duckdb') {
    const worker = getSharedDuckDbWorker();
    const inspected = await worker.inspectDuckDbFile({
      duckdbPath: filePath,
      tableName: options.tableName,
      maxRows: 25,
    });
    return {
      columns: inspected.columns,
      rows: inspected.rows,
      totalPreviewRows: inspected.totalPreviewRows,
      detectedFormat: 'duckdb',
      tables: inspected.tables,
      selectedTable: inspected.selectedTable,
    };
  }

  const parsed = await parseUploadedFilePath(fileName, filePath, {
    ...options,
    maxRows: 25,
  });
  const columns = parsed.rows[0] ? Object.keys(parsed.rows[0]) : [];
  return {
    columns,
    rows: parsed.rows.slice(0, 25),
    totalPreviewRows: parsed.rows.length,
    detectedFormat: parsed.fileType,
    sheets: parsed.sheets,
    selectedSheet: parsed.selectedSheet,
  };
}

export async function parseUploadedFile(
  fileName: string,
  buffer: Buffer,
  options: { sheetName?: string; jsonPath?: string; delimiter?: string; maxRows?: number } = {},
): Promise<ParsedFileResult> {
  const fileType = detectFileType(fileName);

  if (fileType === 'parquet') {
    const tmpPath = path.join(os.tmpdir(), `prism_pq_${crypto.randomBytes(8).toString('hex')}.parquet`);
    fs.writeFileSync(tmpPath, buffer);
    try {
      const rows = await parseParquetPath(tmpPath, options.maxRows ?? 200000);
      return { fileType: 'parquet', rows };
    } finally {
      fs.rmSync(tmpPath, { force: true });
    }
  }

  if (fileType === 'csv') {
    const { rows, delimiter } = parseCsvText(buffer.toString('utf8'), {
      delimiter: options.delimiter,
      maxRows: options.maxRows,
    });
    return { fileType: 'csv', rows, delimiter };
  }

  if (fileType === 'xlsx') {
    const { rows, sheets, selectedSheet } = await parseExcelBuffer(buffer, {
      sheetName: options.sheetName,
      maxRows: options.maxRows,
    });
    return { fileType: 'xlsx', rows, sheets, selectedSheet };
  }

  const rows = parseJsonText(buffer.toString('utf8'), {
    jsonPath: options.jsonPath,
    maxRows: options.maxRows,
  });
  return { fileType: 'json', rows };
}

export async function inspectUploadedFile(
  fileName: string,
  buffer: Buffer,
  options: { sheetName?: string; jsonPath?: string; delimiter?: string } = {},
): Promise<DataPreviewResult> {
  const parsed = await parseUploadedFile(fileName, buffer, {
    ...options,
    maxRows: 25,
  });
  const columns = parsed.rows[0] ? Object.keys(parsed.rows[0]) : [];
  return {
    columns,
    rows: parsed.rows.slice(0, 25),
    totalPreviewRows: parsed.rows.length,
    detectedFormat: parsed.fileType,
    sheets: parsed.sheets,
    selectedSheet: parsed.selectedSheet,
  };
}
