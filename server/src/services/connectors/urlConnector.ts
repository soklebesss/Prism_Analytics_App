import type { DataPreviewResult, SourceSubtype, UrlSourceConfig } from '@prism/shared';
import { parseCsvText, parseJsonText } from './fileConnector.js';

const MAX_RESPONSE_BYTES = 25 * 1024 * 1024; // 25 MB
const FETCH_TIMEOUT_MS = 15_000;

export interface ResolvedUrlInfo {
  originalUrl: string;
  resolvedUrl: string;
  isGoogleSheet: boolean;
}

export function resolveGoogleSheetsUrl(rawUrl: string): ResolvedUrlInfo {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid URL format.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are supported.');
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

async function readTextWithLimit(response: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`Remote payload exceeds the ${(maxBytes / (1024 * 1024)).toFixed(0)} MB limit.`);
    }
  }

  if (!response.body) {
    return await response.text();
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

  return Buffer.concat(chunks).toString('utf8');
}

function inferRemoteFormat(
  requested: 'auto' | 'json' | 'csv',
  isGoogleSheet: boolean,
  contentType: string,
  resolvedUrl: string,
  bodyText: string,
): 'json' | 'csv' {
  if (requested === 'json' || requested === 'csv') return requested;
  if (isGoogleSheet) return 'csv';

  const ct = contentType.toLowerCase();
  if (ct.includes('json')) return 'json';
  if (ct.includes('csv') || ct.includes('tab-separated')) return 'csv';

  const pathname = new URL(resolvedUrl).pathname.toLowerCase();
  if (pathname.endsWith('.json') || pathname.endsWith('.ndjson')) return 'json';
  if (pathname.endsWith('.csv') || pathname.endsWith('.tsv')) return 'csv';

  const trimmed = bodyText.replace(/^\uFEFF/, '').trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return 'json';
  }
  return 'csv';
}

export interface FetchedUrlResult {
  rows: Record<string, unknown>[];
  detectedFormat: 'json' | 'csv';
  sourceSubtype: SourceSubtype;
  resolvedUrl: string;
  isGoogleSheet: boolean;
}

export async function fetchUrlData(
  config: UrlSourceConfig,
  overrideMaxRows?: number,
): Promise<FetchedUrlResult> {
  const { resolvedUrl, isGoogleSheet } = resolveGoogleSheetsUrl(config.url);

  const headers: Record<string, string> = {
    Accept: 'application/json, text/csv, text/plain, */*',
    'User-Agent': 'PrismAnalytics/1.0',
    ...(config.headers ?? {}),
  };

  let response: Response;
  try {
    response = await fetch(resolvedUrl, {
      method: 'GET',
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (err) {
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

  const contentType = response.headers.get('content-type') ?? '';
  const bodyText = await readTextWithLimit(response, MAX_RESPONSE_BYTES);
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
      'The URL returned an HTML webpage instead of JSON or CSV data. Provide a direct JSON API or CSV download URL.',
    );
  }

  const maxRows = overrideMaxRows ?? config.maxRows ?? 50000;
  const format = inferRemoteFormat(config.format ?? 'auto', isGoogleSheet, contentType, resolvedUrl, bodyText);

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
  };
}

export async function previewUrlData(config: UrlSourceConfig): Promise<DataPreviewResult> {
  const result = await fetchUrlData(config, 25);
  const columns = result.rows[0] ? Object.keys(result.rows[0]) : [];
  return {
    columns,
    rows: result.rows.slice(0, 25),
    totalPreviewRows: result.rows.length,
    detectedFormat: result.detectedFormat,
    resolvedUrl: result.resolvedUrl,
    isGoogleSheet: result.isGoogleSheet,
  };
}
