import {
  generateChartSuggestions,
  type AggregationType,
  type ChartConfig,
  type ChartQueryRequest,
  type ChartQueryResult,
  type ColumnMetadataOverride,
  type ColumnProfile,
  type ColumnValuesResponse,
  type DashboardDetail,
  type DashboardFilterDefinition,
  type DashboardParameterDefinition,
  type DashboardSummary,
  type DashboardWidget,
  type DataPreviewResult,
  type DatasetDetail,
  type DatasetExportFormat,
  type DatasetSummary,
  type DateGranularity,
  type FilterCondition,
  type NumberFormatHint,
  type SemanticColumnType,
  type TableQueryResult,
  type WidgetLayout,
  type WorkspaceSettings,
  type WorkspaceSettingsUpdateInput,
} from '@prism/shared';

const STORAGE_DATASETS_KEY = 'prism_browser_datasets_v1';
const STORAGE_DASHBOARDS_KEY = 'prism_browser_dashboards_v1';
const STORAGE_SETTINGS_KEY = 'prism_browser_workspace_settings_v1';

interface StoredBrowserDataset {
  detail: DatasetDetail;
  rows: Record<string, unknown>[];
}

// In-memory store (also mirrored to localStorage when within quota)
const memoryDatasets = new Map<string, StoredBrowserDataset>();
let memoryDashboards: DashboardDetail[] = [];
let hydrated = false;

function uid(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function defaultWorkspaceSettings(): WorkspaceSettings {
  return {
    locale: 'en-US',
    defaultCurrency: '$',
    compactNumbers: true,
    decimalPrecision: 2,
    dateFormat: 'iso',
    timezone: 'UTC',
    fiscalYearStartMonth: 1,
    defaultPalette: 'indigo',
    defaultTopNLimit: 25,
    defaultShowLabels: false,
    defaultShowGridlines: true,
    defaultSmoothLine: true,
    globalCurationRules: '',
    retentionDays: 30,
    updatedAt: new Date().toISOString(),
  };
}

function hydrateOnce(): void {
  if (hydrated) return;
  hydrated = true;
  try {
    const rawDs = window.localStorage.getItem(STORAGE_DATASETS_KEY);
    if (rawDs) {
      const parsed = JSON.parse(rawDs) as StoredBrowserDataset[];
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item?.detail?.id && Array.isArray(item.rows)) {
            memoryDatasets.set(item.detail.id, item);
          }
        }
      }
    }
  } catch {
    // Ignore corrupt storage
  }
  try {
    const rawDb = window.localStorage.getItem(STORAGE_DASHBOARDS_KEY);
    if (rawDb) {
      const parsed = JSON.parse(rawDb) as DashboardDetail[];
      if (Array.isArray(parsed)) {
        memoryDashboards = parsed;
      }
    }
  } catch {
    // Ignore corrupt storage
  }
}

function persistDatasets(): void {
  try {
    const all = Array.from(memoryDatasets.values());
    const serialized = JSON.stringify(all);
    // Avoid blowing up localStorage quota (~5MB); keep in memory if larger than 3.5MB
    if (serialized.length <= 3_500_000) {
      window.localStorage.setItem(STORAGE_DATASETS_KEY, serialized);
    }
  } catch {
    // Keep working in-memory if localStorage is full
  }
}

function persistDashboards(): void {
  try {
    window.localStorage.setItem(STORAGE_DASHBOARDS_KEY, JSON.stringify(memoryDashboards));
  } catch {
    // Ignore storage quota errors
  }
}

// ---- RFC 4180 CSV / TSV Parser ----

function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  const candidates = [',', ';', '\t', '|'];
  let best = ',';
  let bestCount = -1;
  for (const delim of candidates) {
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < firstLine.length; i++) {
      const ch = firstLine[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (!inQuotes && ch === delim) count++;
    }
    if (count > bestCount) {
      bestCount = count;
      best = delim;
    }
  }
  return best;
}

function parseCsvText(
  text: string,
  delimiter?: string,
): { columns: string[]; rows: Record<string, unknown>[] } {
  const clean = text.replace(/^\uFEFF/, '');
  const delim = delimiter || detectDelimiter(clean);
  const grid: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((c) => c.trim() !== '')) grid.push(row);
      row = [];
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((c) => c.trim() !== '')) grid.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((c) => c.trim() !== '')) grid.push(row);

  if (grid.length === 0) {
    throw new Error('File appears to be empty.');
  }

  const rawHeaders = grid[0]!;
  const seen = new Map<string, number>();
  const columns = rawHeaders.map((h, idx) => {
    const base = h.trim() || `column_${idx + 1}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}_${count + 1}`;
  });

  const rows: Record<string, unknown>[] = [];
  for (let r = 1; r < grid.length; r++) {
    const cells = grid[r]!;
    const obj: Record<string, unknown> = {};
    for (let c = 0; c < columns.length; c++) {
      const val = cells[c]?.trim() ?? '';
      obj[columns[c]!] = val === '' ? null : val;
    }
    rows.push(obj);
  }
  return { columns, rows };
}

function resolveJsonPath(data: unknown, jsonPath?: string): unknown {
  if (!jsonPath?.trim()) return data;
  const parts = jsonPath.replace(/^\$\.?/, '').split('.').filter(Boolean);
  let cur: unknown = data;
  for (const part of parts) {
    if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return null;
    }
  }
  return cur;
}

function parseJsonText(
  text: string,
  jsonPath?: string,
): { columns: string[]; rows: Record<string, unknown>[] } {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('JSON file is empty.');

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // Try NDJSON / JSONL
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
    parsed = lines.map((line) => JSON.parse(line));
  }

  const target = resolveJsonPath(parsed, jsonPath);
  let arr: unknown[] | null = null;
  if (Array.isArray(target)) {
    arr = target;
  } else if (target && typeof target === 'object') {
    for (const v of Object.values(target as Record<string, unknown>)) {
      if (Array.isArray(v) && v.length > 0 && typeof v[0] === 'object') {
        arr = v;
        break;
      }
    }
    if (!arr) arr = [target];
  }

  if (!arr || arr.length === 0) {
    throw new Error('Could not find an array of records in the JSON data.');
  }

  const colSet = new Set<string>();
  const rows: Record<string, unknown>[] = [];
  for (const item of arr) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const rec: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
        colSet.add(k);
        rec[k] = v && typeof v === 'object' ? JSON.stringify(v) : v ?? null;
      }
      rows.push(rec);
    }
  }

  const columns = Array.from(colSet);
  if (columns.length === 0) throw new Error('No columns found in JSON records.');
  return { columns, rows };
}

async function parseUploadedBrowserFile(
  file: File,
  opts?: { jsonPath?: string; delimiter?: string },
): Promise<{ columns: string[]; rows: Record<string, unknown>[]; format: 'csv' | 'json' }> {
  const lower = file.name.toLowerCase();
  if (/\.(xlsx|xls|parquet|duckdb|db|sqlite)$/i.test(lower)) {
    throw new Error(
      `Browser-Only Mode supports CSV, TSV, and JSON files directly in the browser. For ${lower.split('.').pop()?.toUpperCase()} files, run Prism locally (npm run dev / Docker) or connect a Remote Backend URL in Settings.`,
    );
  }
  const text = await file.text();
  if (/\.(json|ndjson|jsonl)$/i.test(lower)) {
    const parsed = parseJsonText(text, opts?.jsonPath);
    return { ...parsed, format: 'json' };
  }
  const parsed = parseCsvText(text, opts?.delimiter);
  return { ...parsed, format: 'csv' };
}

// ---- Profiling & Type Inference ----

function parseNumericValue(v: unknown): { num: number; format: NumberFormatHint; currency?: string } | null {
  if (typeof v === 'number') {
    return Number.isFinite(v) ? { num: v, format: 'plain' } : null;
  }
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!s) return null;

  let format: NumberFormatHint = 'plain';
  let currency: string | undefined;
  let cleaned = s;

  const currencyMatch = cleaned.match(/^([$€£¥])\s*/);
  if (currencyMatch) {
    format = 'currency';
    currency = currencyMatch[1];
    cleaned = cleaned.slice(currencyMatch[0].length);
  }
  if (cleaned.endsWith('%')) {
    format = 'percent';
    cleaned = cleaned.slice(0, -1).trim();
  }
  cleaned = cleaned.replace(/,/g, '');
  if (!/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? { num, format, currency } : null;
}

function parseDateValue(v: unknown): Date | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (s.length < 6 || s.length > 35) return null;
  if (/^\d+$/.test(s)) return null; // pure integer
  if (!/[-/T:]/.test(s) && !/[A-Za-z]{3}/.test(s)) return null;
  const ts = Date.parse(s);
  if (Number.isNaN(ts)) return null;
  const d = new Date(ts);
  const yr = d.getUTCFullYear();
  if (yr < 1900 || yr > 2100) return null;
  return d;
}

function isBooleanString(v: unknown): boolean {
  if (typeof v === 'boolean') return true;
  if (typeof v !== 'string') return false;
  const l = v.trim().toLowerCase();
  return l === 'true' || l === 'false' || l === 'yes' || l === 'no';
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
}

function profileColumns(
  columnNames: string[],
  rows: Record<string, unknown>[],
  overrides?: Record<string, ColumnMetadataOverride>,
): { columns: ColumnProfile[]; normalizedRows: Record<string, unknown>[] } {
  const normalizedRows = rows.map((r) => ({ ...r }));
  const profiles: ColumnProfile[] = [];

  for (const name of columnNames) {
    const nonNull: unknown[] = [];
    for (const r of rows) {
      const val = r[name];
      if (val !== null && val !== undefined && String(val).trim() !== '') {
        nonNull.push(val);
      }
    }

    const total = rows.length;
    const nonNullCount = nonNull.length;
    const nullCount = total - nonNullCount;

    let numHits = 0;
    let dateHits = 0;
    let boolHits = 0;
    let currencyHits = 0;
    let percentHits = 0;
    let detectedCurrency: string | undefined;

    for (const val of nonNull) {
      const n = parseNumericValue(val);
      if (n) {
        numHits++;
        if (n.format === 'currency') {
          currencyHits++;
          detectedCurrency = n.currency;
        } else if (n.format === 'percent') {
          percentHits++;
        }
        continue;
      }
      if (isBooleanString(val)) {
        boolHits++;
        continue;
      }
      if (parseDateValue(val)) {
        dateHits++;
      }
    }

    const freq = new Map<string, number>();
    for (const val of nonNull) {
      const k = String(val);
      freq.set(k, (freq.get(k) ?? 0) + 1);
    }
    const distinctCount = freq.size;

    let inferredType: SemanticColumnType = 'text';
    if (nonNullCount > 0) {
      if (numHits / nonNullCount >= 0.85) inferredType = 'number';
      else if (boolHits / nonNullCount >= 0.9) inferredType = 'boolean';
      else if (dateHits / nonNullCount >= 0.8) inferredType = 'date';
      else if (distinctCount <= Math.min(50, Math.max(12, Math.floor(nonNullCount * 0.5)))) {
        inferredType = 'category';
      } else {
        inferredType = 'text';
      }
    }

    const ov = overrides?.[name];
    const type: SemanticColumnType = ov?.typeOverride ?? inferredType;

    // Normalize numeric rows in-place for fast queries
    const nums: number[] = [];
    if (type === 'number') {
      for (let i = 0; i < normalizedRows.length; i++) {
        const parsed = parseNumericValue(normalizedRows[i]![name]);
        if (parsed) {
          normalizedRows[i]![name] = parsed.num;
          nums.push(parsed.num);
        } else if (normalizedRows[i]![name] !== null && normalizedRows[i]![name] !== undefined) {
          normalizedRows[i]![name] = null;
        }
      }
    }

    let min: number | string | null = null;
    let max: number | string | null = null;
    let mean: number | null = null;
    let median: number | null = null;
    let sum: number | null = null;
    let stdDev: number | null = null;
    let dateGranularity: DateGranularity | undefined;

    if (type === 'number' && nums.length > 0) {
      nums.sort((a, b) => a - b);
      min = nums[0]!;
      max = nums[nums.length - 1]!;
      sum = nums.reduce((acc, v) => acc + v, 0);
      mean = sum / nums.length;
      median = percentile(nums, 50);
      const variance = nums.reduce((acc, v) => acc + (v - mean!) ** 2, 0) / nums.length;
      stdDev = Math.sqrt(variance);
    } else if (type === 'date' && nonNullCount > 0) {
      const dates = nonNull
        .map((v) => parseDateValue(v))
        .filter((d): d is Date => d !== null)
        .sort((a, b) => a.getTime() - b.getTime());
      if (dates.length > 0) {
        min = dates[0]!.toISOString().slice(0, 10);
        max = dates[dates.length - 1]!.toISOString().slice(0, 10);
        const spanDays = (dates[dates.length - 1]!.getTime() - dates[0]!.getTime()) / 86_400_000;
        dateGranularity = spanDays > 730 ? 'month' : spanDays > 90 ? 'week' : 'day';
      }
    }

    const topValues = Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
      .map(([value, count]) => ({ value, count }));

    const sampleValues = Array.from(freq.keys()).slice(0, 5);
    const numberFormat: NumberFormatHint =
      ov?.numberFormatOverride ??
      (currencyHits > numHits * 0.3
        ? 'currency'
        : percentHits > numHits * 0.3
          ? 'percent'
          : 'plain');

    const isLikelyId =
      /(^id$|_id$|^uuid$|_uuid$|^key$)/i.test(name) ||
      (type === 'number' && distinctCount === nonNullCount && nonNullCount > 20 && /id/i.test(name));

    profiles.push({
      name,
      storageName: name,
      type,
      alias: ov?.alias ?? undefined,
      description: ov?.description ?? undefined,
      isPii: ov?.isPii ?? false,
      piiType: ov?.piiType ?? undefined,
      numberFormat,
      currencySymbol: ov?.currencySymbolOverride ?? detectedCurrency,
      isLikelyId,
      dateGranularity,
      nonNullCount,
      nullCount,
      distinctCount,
      min,
      max,
      mean,
      median,
      sum,
      stdDev,
      sampleValues,
      topValues,
    });
  }

  return { columns: profiles, normalizedRows };
}

// ---- Query & Aggregation Engine ----

function matchesFilter(row: Record<string, unknown>, f: FilterCondition): boolean {
  const val = row[f.column];
  const str = val === null || val === undefined ? '' : String(val);
  const num = typeof val === 'number' ? val : Number(val);

  switch (f.operator) {
    case 'eq':
      return str === String(f.value ?? '');
    case 'neq':
      return str !== String(f.value ?? '');
    case 'in': {
      const list = Array.isArray(f.value) ? f.value.map(String) : [String(f.value ?? '')];
      return list.includes(str);
    }
    case 'not_in': {
      const list = Array.isArray(f.value) ? f.value.map(String) : [String(f.value ?? '')];
      return !list.includes(str);
    }
    case 'contains':
      return str.toLowerCase().includes(String(f.value ?? '').toLowerCase());
    case 'gt':
      return Number.isFinite(num) && num > Number(f.value);
    case 'gte':
      return Number.isFinite(num) && num >= Number(f.value);
    case 'lt':
      return Number.isFinite(num) && num < Number(f.value);
    case 'lte':
      return Number.isFinite(num) && num <= Number(f.value);
    case 'between': {
      const pair = Array.isArray(f.value) ? f.value : [];
      const [lo, hi] = pair;
      if (Number.isFinite(num) && !Number.isNaN(Number(lo)) && !Number.isNaN(Number(hi))) {
        return num >= Number(lo) && num <= Number(hi);
      }
      return str >= String(lo ?? '') && str <= String(hi ?? '\uffff');
    }
    default:
      return true;
  }
}

function formatDateBucket(val: unknown, granularity: DateGranularity): string {
  const d = parseDateValue(val);
  if (!d) return val === null || val === undefined ? '(Blank)' : String(val);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  if (granularity === 'year') return String(y);
  if (granularity === 'quarter') return `${y}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
  if (granularity === 'month') return `${y}-${m}`;
  if (granularity === 'week') {
    const tmp = new Date(Date.UTC(y, d.getUTCMonth(), d.getUTCDate()));
    const dayNum = tmp.getUTCDay() || 7;
    tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
    return `${tmp.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
  }
  return `${y}-${m}-${day}`;
}

function computeAgg(rows: Record<string, unknown>[], col: string | undefined, agg: AggregationType): number | null {
  if (agg === 'count') {
    if (!col) return rows.length;
    return rows.filter((r) => r[col] !== null && r[col] !== undefined && r[col] !== '').length;
  }
  if (!col) return rows.length;
  if (agg === 'count_distinct') {
    const s = new Set<string>();
    for (const r of rows) {
      if (r[col] !== null && r[col] !== undefined && r[col] !== '') s.add(String(r[col]));
    }
    return s.size;
  }

  const nums: number[] = [];
  for (const r of rows) {
    const parsed = parseNumericValue(r[col]);
    if (parsed) nums.push(parsed.num);
  }
  if (nums.length === 0) return null;

  switch (agg) {
    case 'sum':
      return nums.reduce((a, b) => a + b, 0);
    case 'avg':
      return nums.reduce((a, b) => a + b, 0) / nums.length;
    case 'min':
      return Math.min(...nums);
    case 'max':
      return Math.max(...nums);
    case 'median':
      nums.sort((a, b) => a - b);
      return percentile(nums, 50);
    case 'p90':
      nums.sort((a, b) => a - b);
      return percentile(nums, 90);
    case 'p95':
      nums.sort((a, b) => a - b);
      return percentile(nums, 95);
    case 'p99':
      nums.sort((a, b) => a - b);
      return percentile(nums, 99);
    case 'stddev': {
      const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
      return Math.sqrt(nums.reduce((a, b) => a + (b - mean) ** 2, 0) / nums.length);
    }
    default:
      return nums.reduce((a, b) => a + b, 0);
  }
}

function applyWindowTransform(
  values: Array<number | null>,
  transform: ChartConfig['windowTransform'],
  windowSize = 3,
): Array<number | null> {
  if (!transform || transform === 'none') return values;
  if (transform === 'running_total') {
    let acc = 0;
    return values.map((v) => {
      if (v === null) return null;
      acc += v;
      return Number(acc.toFixed(4));
    });
  }
  if (transform === 'pct_of_total') {
    const total = values.reduce<number>((a, b) => a + (b ?? 0), 0);
    return values.map((v) => (v === null || total === 0 ? null : Number(((v / total) * 100).toFixed(2))));
  }
  if (transform === 'moving_avg') {
    const w = Math.max(2, windowSize);
    return values.map((_, i) => {
      const slice = values.slice(Math.max(0, i - w + 1), i + 1).filter((x): x is number => x !== null);
      if (slice.length === 0) return null;
      return Number((slice.reduce((a, b) => a + b, 0) / slice.length).toFixed(4));
    });
  }
  if (transform === 'period_change') {
    return values.map((v, i) => {
      if (i === 0 || v === null || values[i - 1] === null) return null;
      return Number((v - values[i - 1]!).toFixed(4));
    });
  }
  if (transform === 'period_pct_change') {
    return values.map((v, i) => {
      const prev = i > 0 ? values[i - 1] : null;
      if (i === 0 || v === null || prev === null || prev === undefined || prev === 0) return null;
      return Number((((v - prev) / Math.abs(prev)) * 100).toFixed(2));
    });
  }
  return values;
}

function roundVal(v: number | null): number | null {
  if (v === null || !Number.isFinite(v)) return null;
  return Math.round(v * 10_000) / 10_000;
}

function runBrowserQuery(ds: StoredBrowserDataset, payload: ChartQueryRequest): ChartQueryResult {
  const { config } = payload;
  const allFilters: FilterCondition[] = [...(config.filters ?? []), ...(payload.filters ?? [])];
  const filtered =
    allFilters.length === 0
      ? ds.rows
      : ds.rows.filter((row) => allFilters.every((f) => matchesFilter(row, f)));

  const colMap = new Map(ds.detail.columns.map((c) => [c.name, c]));
  const yColProfile = config.yColumn ? colMap.get(config.yColumn) : undefined;
  const xColProfile = config.xColumn ? colMap.get(config.xColumn) : undefined;
  const limit = config.limit ?? 30;

  const base: ChartQueryResult = {
    chartType: config.chartType,
    filteredRowCount: filtered.length,
    appliedFilterCount: allFilters.length,
    yNumberFormat: yColProfile?.numberFormat,
    yCurrencySymbol: yColProfile?.currencySymbol,
  };

  if (config.chartType === 'table') {
    const page = Math.max(1, payload.page ?? 1);
    const pageSize = Math.min(200, Math.max(1, payload.pageSize ?? 50));
    const sorted = [...filtered];
    if (payload.tableSortBy) {
      const dir = payload.tableSortDir === 'desc' ? -1 : 1;
      const key = payload.tableSortBy;
      sorted.sort((a, b) => {
        const av = a[key];
        const bv = b[key];
        if (av === bv) return 0;
        if (av === null || av === undefined) return 1;
        if (bv === null || bv === undefined) return -1;
        if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
        return String(av).localeCompare(String(bv)) * dir;
      });
    }
    const start = (page - 1) * pageSize;
    return {
      ...base,
      table: {
        columns: ds.detail.columns,
        rows: sorted.slice(start, start + pageSize),
        totalRows: sorted.length,
        page,
        pageSize,
      },
    };
  }

  if (config.chartType === 'kpi') {
    const val = roundVal(computeAgg(filtered, config.yColumn, config.aggregation));
    let sparkline: Array<{ x: string; y: number }> | undefined;
    if (config.kpiSparklineDateColumn) {
      const dCol = config.kpiSparklineDateColumn;
      const gran = colMap.get(dCol)?.dateGranularity ?? 'month';
      const buckets = new Map<string, Record<string, unknown>[]>();
      for (const r of filtered) {
        const b = formatDateBucket(r[dCol], gran);
        const arr = buckets.get(b);
        if (arr) arr.push(r);
        else buckets.set(b, [r]);
      }
      sparkline = Array.from(buckets.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .slice(-24)
        .map(([x, rs]) => ({ x, y: roundVal(computeAgg(rs, config.yColumn, config.aggregation)) ?? 0 }));
    }
    return {
      ...base,
      kpi: {
        value: val,
        rowCount: filtered.length,
        aggregation: config.aggregation,
        columnName: config.yColumn,
        numberFormat: yColProfile?.numberFormat,
        currencySymbol: yColProfile?.currencySymbol,
        sparkline,
      },
    };
  }

  if (config.chartType === 'histogram') {
    const col = config.xColumn ?? config.yColumn;
    const nums = col
      ? filtered.map((r) => parseNumericValue(r[col])?.num).filter((v): v is number => v !== undefined)
      : [];
    if (nums.length === 0) return { ...base, histogramBins: [] };
    const min = Math.min(...nums);
    const max = Math.max(...nums);
    const binCount = Math.min(40, Math.max(4, config.binCount ?? 12));
    const step = max === min ? 1 : (max - min) / binCount;
    const counts = new Array<number>(binCount).fill(0);
    for (const v of nums) {
      const idx = Math.min(binCount - 1, Math.floor((v - min) / step));
      counts[idx]!++;
    }
    return {
      ...base,
      histogramBins: counts.map((count, i) => {
        const start = min + i * step;
        const end = start + step;
        return {
          start: roundVal(start) ?? 0,
          end: roundVal(end) ?? 0,
          label: `${start.toFixed(1)}–${end.toFixed(1)}`,
          count,
        };
      }),
    };
  }

  if (config.chartType === 'scatter') {
    const xCol = config.xColumn;
    const yCol = config.yColumn;
    const sCol = config.seriesColumn;
    const szCol = config.sizeColumn;
    const maxPts = 1500;
    const pts: NonNullable<ChartQueryResult['scatterPoints']> = [];
    const seriesSet = new Set<string>();
    for (const r of filtered) {
      if (pts.length >= maxPts) break;
      const xv = xCol ? parseNumericValue(r[xCol])?.num : undefined;
      const yv = yCol ? parseNumericValue(r[yCol])?.num : undefined;
      if (xv === undefined || yv === undefined) continue;
      const series = sCol ? String(r[sCol] ?? '(Blank)') : undefined;
      if (series) seriesSet.add(series);
      const size = szCol ? parseNumericValue(r[szCol])?.num ?? null : undefined;
      pts.push({ x: xv, y: yv, size, series });
    }
    return {
      ...base,
      scatterPoints: pts,
      scatterSeriesNames: seriesSet.size > 0 ? Array.from(seriesSet) : undefined,
      scatterTruncated: filtered.length > maxPts,
    };
  }

  if (config.chartType === 'heatmap') {
    const xCol = config.xColumn;
    const yCol = config.seriesColumn ?? config.yColumn;
    const valCol = config.yColumn;
    const xTotals = new Map<string, number>();
    const yTotals = new Map<string, number>();
    const cellRows = new Map<string, Record<string, unknown>[]>();
    for (const r of filtered) {
      const xv = xCol ? String(r[xCol] ?? '(Blank)') : 'All';
      const yv = yCol ? String(r[yCol] ?? '(Blank)') : 'All';
      xTotals.set(xv, (xTotals.get(xv) ?? 0) + 1);
      yTotals.set(yv, (yTotals.get(yv) ?? 0) + 1);
      const k = `${xv}\u0000${yv}`;
      const arr = cellRows.get(k);
      if (arr) arr.push(r);
      else cellRows.set(k, [r]);
    }
    const heatmapX = Array.from(xTotals.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20)
      .map(([k]) => k);
    const heatmapY = Array.from(yTotals.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20)
      .map(([k]) => k);
    const heatmapCells: NonNullable<ChartQueryResult['heatmapCells']> = [];
    for (const x of heatmapX) {
      for (const y of heatmapY) {
        const rs = cellRows.get(`${x}\u0000${y}`);
        const v = rs ? roundVal(computeAgg(rs, valCol, config.aggregation)) ?? 0 : 0;
        heatmapCells.push({ x, y, value: v });
      }
    }
    return { ...base, heatmapX, heatmapY, heatmapCells };
  }

  // Grouped categorical / time-series charts (bar, line, area, pie, donut, funnel)
  const xCol = config.xColumn;
  const isDateX = xColProfile?.type === 'date';
  const gran = config.dateGranularity ?? xColProfile?.dateGranularity ?? 'month';

  const getXKey = (r: Record<string, unknown>): string => {
    if (!xCol) return 'All';
    const raw = r[xCol];
    if (isDateX) return formatDateBucket(raw, gran);
    return raw === null || raw === undefined || String(raw).trim() === '' ? '(Blank)' : String(raw);
  };

  if (config.chartType === 'pie' || config.chartType === 'donut') {
    const groups = new Map<string, Record<string, unknown>[]>();
    for (const r of filtered) {
      const k = getXKey(r);
      const arr = groups.get(k);
      if (arr) arr.push(r);
      else groups.set(k, [r]);
    }
    const pieData = Array.from(groups.entries())
      .map(([name, rs]) => ({
        name,
        value: Math.max(0, roundVal(computeAgg(rs, config.yColumn, config.aggregation)) ?? 0),
      }))
      .sort((a, b) => b.value - a.value)
      .slice(0, limit);
    return { ...base, pieData };
  }

  if (config.chartType === 'funnel') {
    const groups = new Map<string, Record<string, unknown>[]>();
    for (const r of filtered) {
      const k = getXKey(r);
      const arr = groups.get(k);
      if (arr) arr.push(r);
      else groups.set(k, [r]);
    }
    let ordered = Array.from(groups.entries()).map(([stage, rs]) => ({
      stage,
      value: roundVal(computeAgg(rs, config.yColumn, config.aggregation)) ?? 0,
    }));
    if (config.funnelStages?.length) {
      const map = new Map(ordered.map((o) => [o.stage, o.value]));
      ordered = config.funnelStages.map((stage) => ({ stage, value: map.get(stage) ?? 0 }));
    } else {
      ordered.sort((a, b) => b.value - a.value);
    }
    const firstVal = ordered[0]?.value ?? 0;
    const funnelSteps = ordered.slice(0, limit).map((step, i) => {
      const prevVal = i === 0 ? step.value : ordered[i - 1]!.value;
      const conversionFromPrevPct = prevVal > 0 ? Number(((step.value / prevVal) * 100).toFixed(1)) : 0;
      const conversionFromFirstPct = firstVal > 0 ? Number(((step.value / firstVal) * 100).toFixed(1)) : 0;
      return {
        stage: step.stage,
        value: step.value,
        conversionFromPrevPct,
        conversionFromFirstPct,
        dropOffPct: Number((100 - conversionFromPrevPct).toFixed(1)),
      };
    });
    return { ...base, funnelSteps };
  }

  // Standard bar / horizontal_bar / stacked_bar / line / area / stacked_area
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const r of filtered) {
    const k = getXKey(r);
    const arr = groups.get(k);
    if (arr) arr.push(r);
    else groups.set(k, [r]);
  }

  const yCols = config.yColumns?.length ? config.yColumns : config.yColumn ? [config.yColumn] : [undefined];
  const entries = Array.from(groups.entries()).map(([cat, rs]) => ({
    cat,
    rs,
    sortMetric: computeAgg(rs, yCols[0], config.aggregation) ?? 0,
  }));

  const sortBy = config.sortBy ?? (isDateX ? 'x_asc' : 'y_desc');
  entries.sort((a, b) => {
    if (sortBy === 'x_asc') return a.cat.localeCompare(b.cat);
    if (sortBy === 'x_desc') return b.cat.localeCompare(a.cat);
    if (sortBy === 'y_asc') return a.sortMetric - b.sortMetric;
    return b.sortMetric - a.sortMetric;
  });

  const sliced = entries.slice(0, limit);
  const categories = sliced.map((e) => e.cat);

  if (config.seriesColumn) {
    const sCol = config.seriesColumn;
    const sFreq = new Map<string, number>();
    for (const r of filtered) {
      const sv = String(r[sCol] ?? '(Blank)');
      sFreq.set(sv, (sFreq.get(sv) ?? 0) + 1);
    }
    const topSeries = Array.from(sFreq.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([k]) => k);

    const series = topSeries.map((sName) => {
      const rawVals = sliced.map(({ rs }) => {
        const sub = rs.filter((r) => String(r[sCol] ?? '(Blank)') === sName);
        return sub.length === 0 ? null : roundVal(computeAgg(sub, yCols[0], config.aggregation));
      });
      return {
        name: sName,
        values: applyWindowTransform(rawVals, config.windowTransform, config.movingAvgWindow),
      };
    });
    return { ...base, categories, series };
  }

  const series = yCols.map((yc) => {
    const label = yc ? `${config.aggregation}(${yc})` : 'Count';
    const rawVals = sliced.map(({ rs }) => roundVal(computeAgg(rs, yc, config.aggregation)));
    return {
      name: yCols.length === 1 && yc ? colMap.get(yc)?.alias || yc : label,
      values: applyWindowTransform(rawVals, config.windowTransform, config.movingAvgWindow),
    };
  });

  return { ...base, categories, series };
}

// ---- Public Browser Mode Handlers ----

function toDatasetSummary(d: DatasetDetail): DatasetSummary {
  return {
    id: d.id,
    name: d.name,
    description: d.description,
    sourceType: d.sourceType,
    sourceSubtype: d.sourceSubtype,
    sourceSummary: d.sourceSummary,
    storageFormat: d.storageFormat,
    rowCount: d.rowCount,
    columnCount: d.columnCount,
    lastSyncedAt: d.lastSyncedAt,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  };
}

function toDashboardSummary(d: DashboardDetail): DashboardSummary {
  return {
    id: d.id,
    name: d.name,
    description: d.description,
    widgetCount: d.widgets.length,
    filterCount: d.globalFilters.length,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  };
}

export function browserOnlyUnsupported(feature: string): never {
  throw new Error(
    `${feature} requires the Prism Node.js/Python backend. Run locally with "npm run dev" or Docker, or set a Remote Backend URL in Settings.`,
  );
}

export const browserApi = {
  async listDatasets(): Promise<DatasetSummary[]> {
    hydrateOnce();
    return Array.from(memoryDatasets.values())
      .map((d) => toDatasetSummary(d.detail))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },

  async getDataset(id: string): Promise<DatasetDetail> {
    hydrateOnce();
    const item = memoryDatasets.get(id);
    if (!item) throw new Error('Dataset not found in browser workspace.');
    return item.detail;
  },

  async updateDataset(
    id: string,
    updates: { name?: string; description?: string | null },
  ): Promise<DatasetDetail> {
    hydrateOnce();
    const item = memoryDatasets.get(id);
    if (!item) throw new Error('Dataset not found.');
    const now = new Date().toISOString();
    item.detail = {
      ...item.detail,
      name: updates.name !== undefined ? updates.name : item.detail.name,
      description: updates.description !== undefined ? updates.description : item.detail.description,
      updatedAt: now,
    };
    persistDatasets();
    return item.detail;
  },

  async deleteDataset(id: string): Promise<void> {
    hydrateOnce();
    memoryDatasets.delete(id);
    persistDatasets();
  },

  async inspectUploadedFile(
    file: File,
    opts?: { jsonPath?: string; delimiter?: string },
  ): Promise<DataPreviewResult> {
    const parsed = await parseUploadedBrowserFile(file, opts);
    return {
      columns: parsed.columns,
      rows: parsed.rows.slice(0, 25),
      totalPreviewRows: parsed.rows.length,
      detectedFormat: parsed.format,
    };
  },

  async uploadFileDataset(
    file: File,
    opts: { name?: string; description?: string; jsonPath?: string; delimiter?: string },
  ): Promise<DatasetDetail> {
    hydrateOnce();
    const parsed = await parseUploadedBrowserFile(file, opts);
    const { columns, normalizedRows } = profileColumns(parsed.columns, parsed.rows);
    const suggestions = generateChartSuggestions(columns, normalizedRows.length);
    const now = new Date().toISOString();
    const id = uid('ds');
    const detail: DatasetDetail = {
      id,
      name: opts.name?.trim() || file.name.replace(/\.[^.]+$/, '') || file.name,
      description: opts.description ?? null,
      sourceType: 'file',
      sourceSubtype: parsed.format === 'json' ? 'json' : 'csv',
      sourceSummary: `${file.name} (Browser)`,
      storageFormat: 'sqlite',
      rowCount: normalizedRows.length,
      columnCount: columns.length,
      lastSyncedAt: now,
      createdAt: now,
      updatedAt: now,
      columns,
      suggestions,
      sourceConfig: { originalFileName: file.name, fileType: parsed.format },
      columnMetadata: {},
    };
    memoryDatasets.set(id, { detail, rows: normalizedRows });
    persistDatasets();
    return detail;
  },

  async replaceDatasetFile(
    datasetId: string,
    file: File,
    opts?: { jsonPath?: string },
  ): Promise<DatasetDetail> {
    hydrateOnce();
    const existing = memoryDatasets.get(datasetId);
    if (!existing) throw new Error('Dataset not found.');
    const parsed = await parseUploadedBrowserFile(file, opts);
    const { columns, normalizedRows } = profileColumns(
      parsed.columns,
      parsed.rows,
      existing.detail.columnMetadata,
    );
    const suggestions = generateChartSuggestions(columns, normalizedRows.length);
    const now = new Date().toISOString();
    existing.detail = {
      ...existing.detail,
      rowCount: normalizedRows.length,
      columnCount: columns.length,
      columns,
      suggestions,
      lastSyncedAt: now,
      updatedAt: now,
    };
    existing.rows = normalizedRows;
    persistDatasets();
    return existing.detail;
  },

  async previewUrl(payload: {
    url: string;
    format: 'auto' | 'json' | 'csv' | 'parquet';
    jsonPath?: string;
    headers?: Record<string, string>;
  }): Promise<DataPreviewResult> {
    if (payload.format === 'parquet' || /\.parquet(\?|$)/i.test(payload.url)) {
      browserOnlyUnsupported('Parquet URL ingestion');
    }
    const res = await fetch(payload.url, { headers: payload.headers });
    if (!res.ok) throw new Error(`Remote URL returned HTTP ${res.status}.`);
    const text = await res.text();
    const isJson =
      payload.format === 'json' ||
      (payload.format === 'auto' &&
        (res.headers.get('content-type')?.includes('json') || /^\s*[[{]/.test(text)));
    const parsed = isJson ? parseJsonText(text, payload.jsonPath) : parseCsvText(text);
    return {
      columns: parsed.columns,
      rows: parsed.rows.slice(0, 25),
      totalPreviewRows: parsed.rows.length,
      detectedFormat: isJson ? 'json' : 'csv',
      resolvedUrl: payload.url,
    };
  },

  async connectUrlDataset(payload: {
    name: string;
    description?: string;
    url: string;
    format: 'auto' | 'json' | 'csv' | 'parquet';
    jsonPath?: string;
    headers?: Record<string, string>;
  }): Promise<DatasetDetail> {
    hydrateOnce();
    if (payload.format === 'parquet' || /\.parquet(\?|$)/i.test(payload.url)) {
      browserOnlyUnsupported('Parquet URL ingestion');
    }
    const res = await fetch(payload.url, { headers: payload.headers });
    if (!res.ok) throw new Error(`Remote URL returned HTTP ${res.status}.`);
    const text = await res.text();
    const isJson =
      payload.format === 'json' ||
      (payload.format === 'auto' &&
        (res.headers.get('content-type')?.includes('json') || /^\s*[[{]/.test(text)));
    const parsed = isJson ? parseJsonText(text, payload.jsonPath) : parseCsvText(text);
    const { columns, normalizedRows } = profileColumns(parsed.columns, parsed.rows);
    const suggestions = generateChartSuggestions(columns, normalizedRows.length);
    const now = new Date().toISOString();
    const id = uid('ds');
    const detail: DatasetDetail = {
      id,
      name: payload.name.trim() || 'URL Dataset',
      description: payload.description ?? null,
      sourceType: 'url',
      sourceSubtype: isJson ? 'rest_json' : 'csv_url',
      sourceSummary: payload.url,
      storageFormat: 'sqlite',
      rowCount: normalizedRows.length,
      columnCount: columns.length,
      lastSyncedAt: now,
      createdAt: now,
      updatedAt: now,
      columns,
      suggestions,
      sourceConfig: { url: payload.url, format: isJson ? 'json' : 'csv' },
      columnMetadata: {},
    };
    memoryDatasets.set(id, { detail, rows: normalizedRows });
    persistDatasets();
    return detail;
  },

  async queryDataset(id: string, payload: ChartQueryRequest): Promise<ChartQueryResult> {
    hydrateOnce();
    const ds = memoryDatasets.get(id);
    if (!ds) throw new Error('Dataset not found.');
    return runBrowserQuery(ds, payload);
  },

  async getDatasetRows(
    id: string,
    opts: {
      page?: number;
      pageSize?: number;
      sortBy?: string;
      sortDir?: 'asc' | 'desc';
      search?: string;
    } = {},
  ): Promise<TableQueryResult> {
    hydrateOnce();
    const ds = memoryDatasets.get(id);
    if (!ds) throw new Error('Dataset not found.');
    let rows = ds.rows;
    if (opts.search?.trim()) {
      const q = opts.search.trim().toLowerCase();
      rows = rows.filter((r) =>
        Object.values(r).some((v) => v !== null && v !== undefined && String(v).toLowerCase().includes(q)),
      );
    }
    if (opts.sortBy) {
      const key = opts.sortBy;
      const dir = opts.sortDir === 'desc' ? -1 : 1;
      rows = [...rows].sort((a, b) => {
        const av = a[key];
        const bv = b[key];
        if (av === bv) return 0;
        if (av === null || av === undefined) return 1;
        if (bv === null || bv === undefined) return -1;
        if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir;
        return String(av).localeCompare(String(bv)) * dir;
      });
    }
    const page = Math.max(1, opts.page ?? 1);
    const pageSize = Math.min(200, Math.max(1, opts.pageSize ?? 50));
    const start = (page - 1) * pageSize;
    return {
      columns: ds.detail.columns,
      rows: rows.slice(start, start + pageSize),
      totalRows: rows.length,
      page,
      pageSize,
    };
  },

  async updateColumnMetadata(
    datasetId: string,
    columns: Record<string, ColumnMetadataOverride>,
  ): Promise<DatasetDetail> {
    hydrateOnce();
    const ds = memoryDatasets.get(datasetId);
    if (!ds) throw new Error('Dataset not found.');
    const merged = { ...(ds.detail.columnMetadata ?? {}), ...columns };
    const colNames = ds.detail.columns.map((c) => c.name);
    const { columns: reprof, normalizedRows } = profileColumns(colNames, ds.rows, merged);
    ds.rows = normalizedRows;
    ds.detail = {
      ...ds.detail,
      columns: reprof,
      suggestions: generateChartSuggestions(reprof, normalizedRows.length),
      columnMetadata: merged,
      updatedAt: new Date().toISOString(),
    };
    persistDatasets();
    return ds.detail;
  },

  async getColumnValues(id: string, column: string, search?: string): Promise<ColumnValuesResponse> {
    hydrateOnce();
    const ds = memoryDatasets.get(id);
    if (!ds) throw new Error('Dataset not found.');
    const col = ds.detail.columns.find((c) => c.name === column);
    const freq = new Map<string, number>();
    for (const r of ds.rows) {
      const v = r[column];
      if (v === null || v === undefined || String(v).trim() === '') continue;
      const s = String(v);
      if (search && !s.toLowerCase().includes(search.toLowerCase())) continue;
      freq.set(s, (freq.get(s) ?? 0) + 1);
    }
    const values = Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 100)
      .map(([value, count]) => ({ value, count }));
    return {
      column,
      type: col?.type ?? 'text',
      values,
      min: col?.min ?? null,
      max: col?.max ?? null,
    };
  },

  downloadDatasetExport(datasetId: string, format: DatasetExportFormat): void {
    hydrateOnce();
    const ds = memoryDatasets.get(datasetId);
    if (!ds) return;
    if (format !== 'csv' && format !== 'json') {
      browserOnlyUnsupported(`${format.toUpperCase()} export`);
    }
    const cols = ds.detail.columns.map((c) => c.name);
    let content = '';
    let mime = 'text/csv;charset=utf-8';
    if (format === 'json') {
      content = JSON.stringify(ds.rows, null, 2);
      mime = 'application/json;charset=utf-8';
    } else {
      const esc = (v: unknown) => {
        const s = v === null || v === undefined ? '' : String(v);
        return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const lines = [cols.map(esc).join(',')];
      for (const r of ds.rows) {
        lines.push(cols.map((c) => esc(r[c])).join(','));
      }
      content = lines.join('\r\n');
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${ds.detail.name.replace(/[^a-zA-Z0-9_-]/g, '_')}.${format}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  // ---- Dashboards ----

  async listDashboards(): Promise<DashboardSummary[]> {
    hydrateOnce();
    return memoryDashboards
      .map(toDashboardSummary)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },

  async getDashboard(id: string): Promise<DashboardDetail> {
    hydrateOnce();
    const found = memoryDashboards.find((d) => d.id === id);
    if (!found) throw new Error('Dashboard not found.');
    return found;
  },

  async createDashboard(payload: {
    name: string;
    description?: string;
    fromDatasetId?: string;
  }): Promise<DashboardDetail> {
    hydrateOnce();
    const now = new Date().toISOString();
    const id = uid('dash');
    const widgets: DashboardWidget[] = [];
    if (payload.fromDatasetId) {
      const ds = memoryDatasets.get(payload.fromDatasetId);
      if (ds) {
        const picks = ds.detail.suggestions.slice(0, 4);
        picks.forEach((sug, idx) => {
          const isKpi = sug.config.chartType === 'kpi';
          widgets.push({
            id: uid('w'),
            dashboardId: id,
            datasetId: ds.detail.id,
            title: sug.config.title,
            subtitle: sug.config.subtitle ?? null,
            chartConfig: sug.config,
            layout: {
              x: (idx % 2) * 6,
              y: Math.floor(idx / 2) * 4,
              w: isKpi ? 4 : 6,
              h: isKpi ? 3 : 4,
            },
            createdAt: now,
            updatedAt: now,
          });
        });
      }
    }
    const created: DashboardDetail = {
      id,
      name: payload.name.trim() || 'Untitled Dashboard',
      description: payload.description ?? null,
      globalFilters: [],
      parameters: [],
      widgets,
      createdAt: now,
      updatedAt: now,
    };
    memoryDashboards.push(created);
    persistDashboards();
    return created;
  },

  async updateDashboard(
    id: string,
    payload: {
      name?: string;
      description?: string | null;
      globalFilters?: DashboardFilterDefinition[];
      parameters?: DashboardParameterDefinition[];
    },
  ): Promise<DashboardDetail> {
    hydrateOnce();
    const idx = memoryDashboards.findIndex((d) => d.id === id);
    if (idx < 0) throw new Error('Dashboard not found.');
    const cur = memoryDashboards[idx]!;
    const updated: DashboardDetail = {
      ...cur,
      name: payload.name !== undefined ? payload.name : cur.name,
      description: payload.description !== undefined ? payload.description : cur.description,
      globalFilters: payload.globalFilters !== undefined ? payload.globalFilters : cur.globalFilters,
      parameters: payload.parameters !== undefined ? payload.parameters : cur.parameters,
      updatedAt: new Date().toISOString(),
    };
    memoryDashboards[idx] = updated;
    persistDashboards();
    return updated;
  },

  async deleteDashboard(id: string): Promise<void> {
    hydrateOnce();
    memoryDashboards = memoryDashboards.filter((d) => d.id !== id);
    persistDashboards();
  },

  async addWidget(
    dashboardId: string,
    payload: {
      datasetId: string;
      title: string;
      subtitle?: string | null;
      chartConfig: ChartConfig;
      layout?: WidgetLayout;
    },
  ): Promise<DashboardWidget> {
    hydrateOnce();
    const dash = memoryDashboards.find((d) => d.id === dashboardId);
    if (!dash) throw new Error('Dashboard not found.');
    const now = new Date().toISOString();
    const maxY = dash.widgets.reduce((m, w) => Math.max(m, w.layout.y + w.layout.h), 0);
    const widget: DashboardWidget = {
      id: uid('w'),
      dashboardId,
      datasetId: payload.datasetId,
      title: payload.title,
      subtitle: payload.subtitle ?? null,
      chartConfig: payload.chartConfig,
      layout: payload.layout ?? { x: 0, y: maxY, w: 6, h: 4 },
      createdAt: now,
      updatedAt: now,
    };
    dash.widgets.push(widget);
    dash.updatedAt = now;
    persistDashboards();
    return widget;
  },

  async updateWidget(
    dashboardId: string,
    widgetId: string,
    payload: {
      title?: string;
      subtitle?: string | null;
      chartConfig?: ChartConfig;
      layout?: WidgetLayout;
    },
  ): Promise<DashboardWidget> {
    hydrateOnce();
    const dash = memoryDashboards.find((d) => d.id === dashboardId);
    if (!dash) throw new Error('Dashboard not found.');
    const w = dash.widgets.find((item) => item.id === widgetId);
    if (!w) throw new Error('Widget not found.');
    if (payload.title !== undefined) w.title = payload.title;
    if (payload.subtitle !== undefined) w.subtitle = payload.subtitle;
    if (payload.chartConfig !== undefined) w.chartConfig = payload.chartConfig;
    if (payload.layout !== undefined) w.layout = payload.layout;
    w.updatedAt = new Date().toISOString();
    dash.updatedAt = w.updatedAt;
    persistDashboards();
    return w;
  },

  async saveDashboardLayouts(
    dashboardId: string,
    layouts: Array<{ widgetId: string; layout: WidgetLayout }>,
  ): Promise<DashboardDetail> {
    hydrateOnce();
    const dash = memoryDashboards.find((d) => d.id === dashboardId);
    if (!dash) throw new Error('Dashboard not found.');
    const map = new Map(layouts.map((l) => [l.widgetId, l.layout]));
    for (const w of dash.widgets) {
      const next = map.get(w.id);
      if (next) w.layout = next;
    }
    dash.updatedAt = new Date().toISOString();
    persistDashboards();
    return dash;
  },

  async deleteWidget(dashboardId: string, widgetId: string): Promise<void> {
    hydrateOnce();
    const dash = memoryDashboards.find((d) => d.id === dashboardId);
    if (!dash) return;
    dash.widgets = dash.widgets.filter((w) => w.id !== widgetId);
    dash.updatedAt = new Date().toISOString();
    persistDashboards();
  },

  // ---- Workspace Settings ----

  async getWorkspaceSettings(): Promise<WorkspaceSettings> {
    try {
      const raw = window.localStorage.getItem(STORAGE_SETTINGS_KEY);
      if (raw) return { ...defaultWorkspaceSettings(), ...(JSON.parse(raw) as WorkspaceSettings) };
    } catch {
      // ignore
    }
    return defaultWorkspaceSettings();
  },

  async updateWorkspaceSettings(payload: WorkspaceSettingsUpdateInput): Promise<WorkspaceSettings> {
    const current = await this.getWorkspaceSettings();
    const next: WorkspaceSettings = {
      ...current,
      ...payload,
      updatedAt: new Date().toISOString(),
    };
    try {
      window.localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
    return next;
  },
};
