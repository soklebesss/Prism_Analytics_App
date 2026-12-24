import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  DataPreviewResult,
  SourceSubtype,
  UrlPaginationConfig,
  UrlSourceConfig,
} from '@prism/shared';
import { safeFetchWithRedirects, SsrfBlockedError } from '../../utils/ssrfGuard.js';
import { getSharedDuckDbWorker } from '../duckdbBridge.js';
import { parseCsvText, parseJsonText } from './fileConnector.js';

const MAX_TEXT_RESPONSE_BYTES = 25 * 1024 * 1024; // 25 MB per text/JSON/CSV response
const MAX_PARQUET_RESPONSE_BYTES = 100 * 1024 * 1024; // 100 MB for cloud Parquet downloads
const FETCH_TIMEOUT_MS = 20_000;

export interface ResolvedUrlInfo {
  originalUrl: string;
  resolvedUrl: string;
  isGoogleSheet: boolean;
  cloudScheme?: 's3' | 'gs' | 'r2';
}

/**
 * Resolves Google Sheets links to CSV export URLs AND cloud storage URIs
 * (`s3://bucket/key`, `gs://bucket/key`) to standard HTTPS object URLs.
 */
export function resolveGoogleSheetsUrl(rawUrl: string): ResolvedUrlInfo {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid URL format.');
  }

  if (parsed.protocol === 's3:') {
    const bucket = parsed.hostname;
    const key = parsed.pathname.replace(/^\/+/, '');
    if (!bucket || !key) {
      throw new Error('Invalid S3 URI. Expected format: s3://bucket-name/path/to/file.parquet');
    }
    return {
      originalUrl: trimmed,
      resolvedUrl: `https://${bucket}.s3.amazonaws.com/${key}`,
      isGoogleSheet: false,
      cloudScheme: 's3',
    };
  }

  if (parsed.protocol === 'gs:') {
    const bucket = parsed.hostname;
    const key = parsed.pathname.replace(/^\/+/, '');
    if (!bucket || !key) {
      throw new Error('Invalid GCS URI. Expected format: gs://bucket-name/path/to/file.parquet');
    }
    return {
      originalUrl: trimmed,
      resolvedUrl: `https://storage.googleapis.com/${bucket}/${key}`,
      isGoogleSheet: false,
      cloudScheme: 'gs',
    };
  }

  if (parsed.protocol === 'r2:') {
    throw new Error(
      'Cloudflare R2 requires an HTTPS public bucket URL or presigned HTTPS URL (e.g. https://<account>.r2.cloudflarestorage.com/... or https://pub-....r2.dev/...).',
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http://, https://, s3://, and gs:// URLs are supported.');
  }

  const sheetMatch = parsed.pathname.match(/^\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (parsed.hostname === 'docs.google.com' && sheetMatch) {
    const sheetId = sheetMatch[1]!;
    let gid = parsed.searchParams.get('gid');
    if (!gid && parsed.hash) {
      const hashMatch = parsed.hash.match(/gid=(\d+)/);
      if (hashMatch) gid = hashMatch[1]!;
    }
    const exportUrl = new URL(`https://docs.google.com/spreadsheets/d/${sheetId}/export`);
    exportUrl.searchParams.set('format', 'csv');
    if (gid) {
      exportUrl.searchParams.set('gid', gid);
    }
    return {
      originalUrl: trimmed,
      resolvedUrl: exportUrl.toString(),
      isGoogleSheet: true,
    };
  }

  return {
    originalUrl: trimmed,
    resolvedUrl: trimmed,
    isGoogleSheet: false,
  };
}

async function readBufferWithLimit(response: Response, maxBytes: number): Promise<Buffer> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`Remote payload exceeds the ${(maxBytes / (1024 * 1024)).toFixed(0)} MB limit.`);
    }
  }

  if (!response.body) {
    return Buffer.from(await response.arrayBuffer());
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`Remote payload exceeds the ${(maxBytes / (1024 * 1024)).toFixed(0)} MB limit.`);
      }
      chunks.push(value);
    }
  }

  return Buffer.concat(chunks);
}

function isParquetBuffer(buf: Buffer): boolean {
  return buf.length >= 8 && buf.subarray(0, 4).toString('ascii') === 'PAR1';
}

function inferRemoteFormat(
  requested: 'auto' | 'json' | 'csv' | 'parquet',
  isGoogleSheet: boolean,
  contentType: string,
  resolvedUrl: string,
  buf: Buffer,
): 'json' | 'csv' | 'parquet' {
  if (requested === 'parquet') return 'parquet';
  if (requested === 'json' || requested === 'csv') return requested;
  if (isGoogleSheet) return 'csv';

  const ct = contentType.toLowerCase();
  const pathname = new URL(resolvedUrl).pathname.toLowerCase();

  if (
    ct.includes('parquet') ||
    pathname.endsWith('.parquet') ||
    pathname.endsWith('.pq') ||
    isParquetBuffer(buf)
  ) {
    return 'parquet';
  }
  if (ct.includes('json')) return 'json';
  if (ct.includes('csv') || ct.includes('tab-separated')) return 'csv';
  if (pathname.endsWith('.json') || pathname.endsWith('.ndjson')) return 'json';
  if (pathname.endsWith('.csv') || pathname.endsWith('.tsv')) return 'csv';

  const head = buf.subarray(0, 256).toString('utf8').replace(/^\uFEFF/, '').trim();
  if (head.startsWith('{') || head.startsWith('[')) {
    return 'json';
  }
  return 'csv';
}

function extractByDotPath(obj: unknown, dotPath: string): unknown {
  const parts = dotPath.split('.').map((p) => p.trim()).filter(Boolean);
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export interface FetchedUrlResult {
  rows: Record<string, unknown>[];
  tempParquetPath?: string;
  detectedFormat: 'json' | 'csv' | 'parquet';
  sourceSubtype: SourceSubtype;
  resolvedUrl: string;
  isGoogleSheet: boolean;
  pagesFetched: number;
}

async function fetchSingleHttpUrl(
  targetUrl: string,
  headers: Record<string, string>,
  isGoogleSheet: boolean,
): Promise<{ response: Response; contentType: string }> {
  let response: Response;
  try {
    response = await safeFetchWithRedirects(targetUrl, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof SsrfBlockedError) {
      throw err;
    }
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to fetch URL: ${message}`);
  }

  if (!response.ok) {
    if (isGoogleSheet && (response.status === 401 || response.status === 403)) {
      throw new Error(
        'Cannot access this Google Sheet. Make sure link sharing is enabled ("Anyone with the link can view").',
      );
    }
    throw new Error(`Remote server responded with HTTP ${response.status} (${response.statusText}).`);
  }

  return { response, contentType: response.headers.get('content-type') ?? '' };
}

async function fetchPaginatedJson(
  baseUrl: string,
  headers: Record<string, string>,
  pagination: UrlPaginationConfig,
  jsonPath: string | undefined,
  maxRows: number,
): Promise<{ rows: Record<string, unknown>[]; pagesFetched: number }> {
  const mode = pagination.mode;
  const maxPages = Math.max(1, Math.min(100, pagination.maxPages ?? 10));
  const pageSize = Math.max(1, Math.min(10_000, pagination.pageSize ?? 100));
  const pageParam =
    pagination.pageParam?.trim() ||
    (mode === 'offset' ? 'offset' : mode === 'cursor' ? 'cursor' : 'page');
  const limitParam = pagination.limitParam?.trim() || 'limit';
  const cursorPath = pagination.cursorPath?.trim() || 'next_cursor';

  const collected: Record<string, unknown>[] = [];
  let pagesFetched = 0;
  let nextCursor: string | null = null;
  const seenCursors = new Set<string>();

  for (let pageIdx = 0; pageIdx < maxPages; pageIdx++) {
    const pageUrl = new URL(baseUrl);
    if (mode === 'page') {
      pageUrl.searchParams.set(pageParam, String(pageIdx + 1));
      if (limitParam) pageUrl.searchParams.set(limitParam, String(pageSize));
    } else if (mode === 'offset') {
      pageUrl.searchParams.set(pageParam, String(pageIdx * pageSize));
      if (limitParam) pageUrl.searchParams.set(limitParam, String(pageSize));
    } else if (mode === 'cursor') {
      if (limitParam) pageUrl.searchParams.set(limitParam, String(pageSize));
      if (nextCursor) {
        pageUrl.searchParams.set(pageParam, nextCursor);
      }
    }

    const { response } = await fetchSingleHttpUrl(pageUrl.toString(), headers, false);
    const buf = await readBufferWithLimit(response, MAX_TEXT_RESPONSE_BYTES);
    const bodyText = buf.toString('utf8');
    pagesFetched++;

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(bodyText);
    } catch {
      throw new Error(`Paginated API returned invalid JSON on page ${pagesFetched}.`);
    }

    let pageRows: Record<string, unknown>[] = [];
    try {
      pageRows = parseJsonText(bodyText, { jsonPath, maxRows: maxRows - collected.length });
    } catch {
      // Empty final page (e.g. `{ data: [] }`) stops pagination cleanly
      if (pagesFetched > 1) break;
      throw new Error('Paginated API returned no data rows on the first page.');
    }

    if (pageRows.length === 0) break;
    collected.push(...pageRows);

    if (collected.length >= maxRows) break;

    if (mode === 'cursor') {
      const rawNext = extractByDotPath(rawJson, cursorPath);
      const cursorStr =
        rawNext !== null && rawNext !== undefined && String(rawNext).trim()
          ? String(rawNext).trim()
          : null;
      if (!cursorStr || seenCursors.has(cursorStr)) {
        break;
      }
      seenCursors.add(cursorStr);
      nextCursor = cursorStr;
    } else if (pageRows.length < pageSize) {
      // Last page reached
      break;
    }
  }

  return { rows: collected.slice(0, maxRows), pagesFetched };
}

export async function fetchUrlData(
  config: UrlSourceConfig,
  overrideMaxRows?: number,
): Promise<FetchedUrlResult> {
  const { resolvedUrl, isGoogleSheet } = resolveGoogleSheetsUrl(config.url);
  const maxRows = overrideMaxRows ?? config.maxRows ?? 50000;

  const headers: Record<string, string> = {
    Accept: 'application/json, text/csv, application/vnd.apache.parquet, application/octet-stream, text/plain, */*',
    'User-Agent': 'PrismAnalytics/1.0',
    ...(config.headers ?? {}),
  };

  // Paginated REST JSON mode (offset / page / cursor)
  if (!isGoogleSheet && config.pagination && config.pagination.mode !== 'none') {
    const { rows, pagesFetched } = await fetchPaginatedJson(
      resolvedUrl,
      headers,
      config.pagination,
      config.jsonPath,
      maxRows,
    );
    return {
      rows,
      detectedFormat: 'json',
      sourceSubtype: 'rest_json',
      resolvedUrl,
      isGoogleSheet: false,
      pagesFetched,
    };
  }

  const { response, contentType } = await fetchSingleHttpUrl(resolvedUrl, headers, isGoogleSheet);
  const likelyParquet =
    config.format === 'parquet' ||
    contentType.toLowerCase().includes('parquet') ||
    /\.(parquet|pq)$/i.test(new URL(resolvedUrl).pathname);

  const buf = await readBufferWithLimit(
    response,
    likelyParquet ? MAX_PARQUET_RESPONSE_BYTES : MAX_TEXT_RESPONSE_BYTES,
  );

  const format = inferRemoteFormat(config.format ?? 'auto', isGoogleSheet, contentType, resolvedUrl, buf);

  // Remote Parquet (presigned S3 / R2 / GCS / HTTPS .parquet) -> stage to temp Parquet file for native DuckDB ingestion!
  if (format === 'parquet') {
    if (!isParquetBuffer(buf)) {
      throw new Error('Remote URL did not return a valid Apache Parquet binary file (missing PAR1 header).');
    }
    const tmpDir = path.join(os.tmpdir(), 'prism-remote-parquet');
    fs.mkdirSync(tmpDir, { recursive: true });
    const tempParquetPath = path.join(
      tmpDir,
      `remote_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.parquet`,
    );
    fs.writeFileSync(tempParquetPath, buf);
    return {
      rows: [],
      tempParquetPath,
      detectedFormat: 'parquet',
      sourceSubtype: 'parquet_url',
      resolvedUrl,
      isGoogleSheet: false,
      pagesFetched: 1,
    };
  }

  const bodyText = buf.toString('utf8');
  const trimmedHead = bodyText.trimStart().slice(0, 200).toLowerCase();

  if (
    contentType.toLowerCase().includes('text/html') ||
    trimmedHead.startsWith('<!doctype html') ||
    trimmedHead.startsWith('<html')
  ) {
    if (isGoogleSheet) {
      throw new Error(
        'Google returned an HTML sign-in page instead of CSV data. Set the sheet sharing to "Anyone with the link can view".',
      );
    }
    throw new Error(
      'The URL returned an HTML webpage instead of JSON, CSV, or Parquet data. Provide a direct API or object URL.',
    );
  }

  let rows: Record<string, unknown>[];
  if (format === 'json') {
    rows = parseJsonText(bodyText, { jsonPath: config.jsonPath, maxRows });
  } else {
    rows = parseCsvText(bodyText, { maxRows }).rows;
  }

  const sourceSubtype: SourceSubtype = isGoogleSheet
    ? 'google_sheets'
    : format === 'json'
      ? 'rest_json'
      : 'csv_url';

  return {
    rows,
    detectedFormat: format,
    sourceSubtype,
    resolvedUrl,
    isGoogleSheet,
    pagesFetched: 1,
  };
}

export async function previewUrlData(config: UrlSourceConfig): Promise<DataPreviewResult> {
  const previewConfig: UrlSourceConfig =
    config.pagination && config.pagination.mode !== 'none'
      ? {
          ...config,
          pagination: {
            ...config.pagination,
            maxPages: Math.min(config.pagination.maxPages ?? 10, 3),
          },
        }
      : config;

  const result = await fetchUrlData(previewConfig, 25);
  try {
    if (result.detectedFormat === 'parquet' && result.tempParquetPath) {
      const worker = getSharedDuckDbWorker();
      const prof = await worker.profileParquet(result.tempParquetPath);
      const tableRes = await worker.getRows(result.tempParquetPath, prof.columns, {
        page: 1,
        pageSize: 25,
        maskPii: false,
      });
      return {
        columns: prof.columns.map((c) => c.name),
        rows: tableRes.rows,
        totalPreviewRows: tableRes.rows.length,
        detectedFormat: 'parquet',
        resolvedUrl: result.resolvedUrl,
        isGoogleSheet: false,
        pagesFetched: 1,
      };
    }

    const columns = result.rows[0] ? Object.keys(result.rows[0]) : [];
    return {
      columns,
      rows: result.rows.slice(0, 25),
      totalPreviewRows: result.rows.length,
      detectedFormat: result.detectedFormat,
      resolvedUrl: result.resolvedUrl,
      isGoogleSheet: result.isGoogleSheet,
      pagesFetched: result.pagesFetched,
    };
  } finally {
    if (result.tempParquetPath) {
      fs.rmSync(result.tempParquetPath, { force: true });
    }
  }
}
