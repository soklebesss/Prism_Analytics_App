import type { SQLInputValue } from 'node:sqlite';
import type {
  ColumnProfile,
  DateGranularity,
  NumberFormatHint,
  SemanticColumnType,
} from '@prism/shared';
import { detectPiiTypeTs } from '../utils/piiMask.js';

export interface ProfiledDataset {
  columns: ColumnProfile[];
  normalizedRows: Record<string, SQLInputValue>[];
}

const CURRENCY_SYMBOLS = ['$', '€', '£', '¥', '₹'];
const BOOLEAN_TRUE = new Set(['true', 'yes', 'y', 't']);
const BOOLEAN_FALSE = new Set(['false', 'no', 'n', 'f']);

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const SLASH_DATE_YMD_RE = /^\d{4}\/\d{1,2}\/\d{1,2}(?: \d{1,2}:\d{2}(?::\d{2})?)?$/;
const SLASH_DATE_MDY_RE = /^\d{1,2}\/\d{1,2}\/\d{4}(?: \d{1,2}:\d{2}(?::\d{2})?)?$/;
const MONTH_NAME_DATE_RE =
  /^(?:[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}[\s-][A-Za-z]{3,9}[\s-]\d{4})$/;

const LIKELY_ID_NAME_RE = /(^id$|_id$|Id$|uuid|guid)/i;

function isEmptyValue(val: unknown): boolean {
  if (val === null || val === undefined) return true;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    return trimmed === '' || trimmed.toLowerCase() === 'null' || trimmed.toLowerCase() === 'n/a';
  }
  return false;
}

interface ParsedNumber {
  value: number;
  format: NumberFormatHint;
  currencySymbol?: string;
}

function tryParseNumber(val: unknown): ParsedNumber | null {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? { value: val, format: 'plain' } : null;
  }
  if (typeof val === 'bigint') {
    return { value: Number(val), format: 'plain' };
  }
  if (typeof val !== 'string') return null;

  let raw = val.trim();
  if (!raw) return null;

  // Reject leading-zero code strings like "02138" or "0012"
  if (/^0\d+$/.test(raw)) return null;

  let negative = false;
  if (raw.startsWith('(') && raw.endsWith(')')) {
    negative = true;
    raw = raw.slice(1, -1).trim();
  }

  let format: NumberFormatHint = 'plain';
  let currencySymbol: string | undefined;

  if (raw.startsWith('-')) {
    negative = !negative;
    raw = raw.slice(1).trim();
  } else if (raw.startsWith('+')) {
    raw = raw.slice(1).trim();
  }

  for (const sym of CURRENCY_SYMBOLS) {
    if (raw.startsWith(sym)) {
      currencySymbol = sym;
      format = 'currency';
      raw = raw.slice(sym.length).trim();
      break;
    } else if (raw.endsWith(sym)) {
      currencySymbol = sym;
      format = 'currency';
      raw = raw.slice(0, -sym.length).trim();
      break;
    }
  }

  if (raw.endsWith('%')) {
    format = 'percent';
    raw = raw.slice(0, -1).trim();
  }

  if (raw.startsWith('-')) {
    negative = !negative;
    raw = raw.slice(1).trim();
  }

  // Validate numeric shape with optional thousand commas
  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(raw)) {
    return null;
  }

  const num = Number(raw.replace(/,/g, ''));
  if (!Number.isFinite(num)) return null;

  return {
    value: negative ? -num : num,
    format,
    currencySymbol,
  };
}

function tryParseBoolean(val: unknown): boolean | null {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const lower = val.trim().toLowerCase();
    if (BOOLEAN_TRUE.has(lower)) return true;
    if (BOOLEAN_FALSE.has(lower)) return false;
  }
  return null;
}

interface ParsedDate {
  iso: string;
  hasTime: boolean;
  ms: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function tryParseDate(val: unknown): ParsedDate | null {
  if (val instanceof Date) {
    const ms = val.getTime();
    if (Number.isNaN(ms)) return null;
    const hasTime =
      val.getUTCHours() !== 0 || val.getUTCMinutes() !== 0 || val.getUTCSeconds() !== 0;
    const iso = hasTime ? val.toISOString() : val.toISOString().slice(0, 10);
    return { iso, hasTime, ms };
  }

  if (typeof val !== 'string') return null;
  const raw = val.trim();
  if (!raw || raw.length < 6 || raw.length > 40) return null;

  let dateObj: Date | null = null;
  let hasTime = false;

  if (ISO_DATE_RE.test(raw)) {
    hasTime = raw.includes('T') || raw.includes(' ');
    const normalized = raw.includes(' ') ? raw.replace(' ', 'T') : raw;
    dateObj = new Date(hasTime ? normalized : `${normalized}T00:00:00.000Z`);
  } else if (SLASH_DATE_YMD_RE.test(raw)) {
    hasTime = raw.includes(':');
    const [datePart, timePart] = raw.split(' ');
    const [y, m, d] = datePart!.split('/').map(Number);
    if (m! >= 1 && m! <= 12 && d! >= 1 && d! <= 31) {
      const isoBase = `${y}-${pad2(m!)}-${pad2(d!)}`;
      dateObj = new Date(timePart ? `${isoBase}T${timePart}Z` : `${isoBase}T00:00:00.000Z`);
    }
  } else if (SLASH_DATE_MDY_RE.test(raw)) {
    hasTime = raw.includes(':');
    const [datePart, timePart] = raw.split(' ');
    const [m, d, y] = datePart!.split('/').map(Number);
    if (m! >= 1 && m! <= 12 && d! >= 1 && d! <= 31) {
      const isoBase = `${y}-${pad2(m!)}-${pad2(d!)}`;
      dateObj = new Date(timePart ? `${isoBase}T${timePart}Z` : `${isoBase}T00:00:00.000Z`);
    }
  } else if (MONTH_NAME_DATE_RE.test(raw)) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      dateObj = new Date(
        Date.UTC(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()),
      );
    }
  }

  if (!dateObj || Number.isNaN(dateObj.getTime())) return null;
  const year = dateObj.getUTCFullYear();
  if (year < 1900 || year > 2200) return null;

  const ms = dateObj.getTime();
  const iso = hasTime ? dateObj.toISOString() : dateObj.toISOString().slice(0, 10);
  return { iso, hasTime, ms };
}

function chooseDateGranularity(minMs: number, maxMs: number): DateGranularity {
  const spanDays = Math.max(0, (maxMs - minMs) / (1000 * 60 * 60 * 24));
  if (spanDays <= 60) return 'day';
  if (spanDays <= 180) return 'week';
  if (spanDays <= 1095) return 'month';
  if (spanDays <= 2555) return 'quarter';
  return 'year';
}

function cleanHeaders(rawRows: Record<string, unknown>[]): Array<{ rawKey: string; name: string; storageName: string }> {
  const keyOrder: string[] = [];
  const seenKeys = new Set<string>();
  const scanLimit = Math.min(rawRows.length, 200);

  for (let i = 0; i < scanLimit; i++) {
    const row = rawRows[i];
    if (!row) continue;
    for (const key of Object.keys(row)) {
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        keyOrder.push(key);
      }
    }
  }

  const usedNames = new Map<string, number>();
  return keyOrder.map((rawKey, index) => {
    const trimmed = rawKey.trim() || `Column ${index + 1}`;
    const prevCount = usedNames.get(trimmed) ?? 0;
    usedNames.set(trimmed, prevCount + 1);
    const name = prevCount === 0 ? trimmed : `${trimmed} (${prevCount + 1})`;
    return {
      rawKey,
      name,
      storageName: `c_${index}`,
    };
  });
}

export function profileAndNormalizeRows(rawRows: Record<string, unknown>[]): ProfiledDataset {
  if (!rawRows || rawRows.length === 0) {
    throw new Error('Dataset contains no rows to import.');
  }

  const headerMap = cleanHeaders(rawRows);
  if (headerMap.length === 0) {
    throw new Error('Dataset contains no columns.');
  }

  const sampleSize = Math.min(rawRows.length, 2000);
  const columnTypes: Array<{
    type: SemanticColumnType;
    numberFormat?: NumberFormatHint;
    currencySymbol?: string;
  }> = [];

  // Phase 1: Infer semantic type per column from sample
  for (const h of headerMap) {
    let nonEmpty = 0;
    let boolMatches = 0;
    let numMatches = 0;
    let dateMatches = 0;
    let currencyCount = 0;
    let percentCount = 0;
    const currencyCounts = new Map<string, number>();

    for (let i = 0; i < sampleSize; i++) {
      const val = rawRows[i]?.[h.rawKey];
      if (isEmptyValue(val)) continue;
      nonEmpty++;

      if (tryParseBoolean(val) !== null) boolMatches++;
      const parsedNum = tryParseNumber(val);
      if (parsedNum !== null) {
        numMatches++;
        if (parsedNum.format === 'currency' && parsedNum.currencySymbol) {
          currencyCount++;
          currencyCounts.set(
            parsedNum.currencySymbol,
            (currencyCounts.get(parsedNum.currencySymbol) ?? 0) + 1,
          );
        } else if (parsedNum.format === 'percent') {
          percentCount++;
        }
      }
      if (tryParseDate(val) !== null) dateMatches++;
    }

    if (nonEmpty === 0) {
      columnTypes.push({ type: 'text' });
      continue;
    }

    if (boolMatches / nonEmpty >= 0.95) {
      columnTypes.push({ type: 'boolean' });
    } else if (numMatches / nonEmpty >= 0.92) {
      let numberFormat: NumberFormatHint = 'plain';
      let currencySymbol: string | undefined;
      if (currencyCount / numMatches >= 0.5) {
        numberFormat = 'currency';
        let bestSym = '$';
        let bestCount = 0;
        for (const [sym, cnt] of currencyCounts) {
          if (cnt > bestCount) {
            bestSym = sym;
            bestCount = cnt;
          }
        }
        currencySymbol = bestSym;
      } else if (percentCount / numMatches >= 0.5) {
        numberFormat = 'percent';
      }
      columnTypes.push({ type: 'number', numberFormat, currencySymbol });
    } else if (dateMatches / nonEmpty >= 0.9) {
      columnTypes.push({ type: 'date' });
    } else {
      // Distinguish category vs text after full normalization pass
      columnTypes.push({ type: 'text' });
    }
  }

  // Phase 2: Normalize all rows & compute exact stats
  const normalizedRows: Record<string, SQLInputValue>[] = new Array(rawRows.length);
  for (let i = 0; i < rawRows.length; i++) {
    normalizedRows[i] = {};
  }

  const columns: ColumnProfile[] = [];

  for (let colIdx = 0; colIdx < headerMap.length; colIdx++) {
    const h = headerMap[colIdx]!;
    const inferred = columnTypes[colIdx]!;

    let nonNullCount = 0;
    let nullCount = 0;
    const valueFreq = new Map<string, number>();
    const samples: Array<string | number | boolean> = [];
    const sampleSeen = new Set<string>();

    const numbers: number[] = [];
    let allIntegers = true;
    let minDateIso: string | null = null;
    let maxDateIso: string | null = null;
    let minDateMs = Infinity;
    let maxDateMs = -Infinity;

    for (let i = 0; i < rawRows.length; i++) {
      const rawVal = rawRows[i]?.[h.rawKey];
      const targetRow = normalizedRows[i]!;

      if (isEmptyValue(rawVal)) {
        targetRow[h.storageName] = null;
        nullCount++;
        continue;
      }

      if (inferred.type === 'number') {
        const parsed = tryParseNumber(rawVal);
        if (parsed === null) {
          targetRow[h.storageName] = null;
          nullCount++;
          continue;
        }
        targetRow[h.storageName] = parsed.value;
        nonNullCount++;
        numbers.push(parsed.value);
        if (!Number.isInteger(parsed.value)) allIntegers = false;
        const strKey = String(parsed.value);
        valueFreq.set(strKey, (valueFreq.get(strKey) ?? 0) + 1);
        if (samples.length < 5 && !sampleSeen.has(strKey)) {
          sampleSeen.add(strKey);
          samples.push(parsed.value);
        }
      } else if (inferred.type === 'date') {
        const parsed = tryParseDate(rawVal);
        if (parsed === null) {
          targetRow[h.storageName] = null;
          nullCount++;
          continue;
        }
        targetRow[h.storageName] = parsed.iso;
        nonNullCount++;
        if (parsed.ms < minDateMs) {
          minDateMs = parsed.ms;
          minDateIso = parsed.iso;
        }
        if (parsed.ms > maxDateMs) {
          maxDateMs = parsed.ms;
          maxDateIso = parsed.iso;
        }
        valueFreq.set(parsed.iso, (valueFreq.get(parsed.iso) ?? 0) + 1);
        if (samples.length < 5 && !sampleSeen.has(parsed.iso)) {
          sampleSeen.add(parsed.iso);
          samples.push(parsed.iso);
        }
      } else if (inferred.type === 'boolean') {
        const parsed = tryParseBoolean(rawVal);
        if (parsed === null) {
          targetRow[h.storageName] = null;
          nullCount++;
          continue;
        }
        const label = parsed ? 'true' : 'false';
        targetRow[h.storageName] = label;
        nonNullCount++;
        valueFreq.set(label, (valueFreq.get(label) ?? 0) + 1);
        if (samples.length < 5 && !sampleSeen.has(label)) {
          sampleSeen.add(label);
          samples.push(parsed);
        }
      } else {
        const text =
          typeof rawVal === 'object' ? JSON.stringify(rawVal) : String(rawVal).trim();
        targetRow[h.storageName] = text;
        nonNullCount++;
        valueFreq.set(text, (valueFreq.get(text) ?? 0) + 1);
        if (samples.length < 5 && !sampleSeen.has(text)) {
          sampleSeen.add(text);
          samples.push(text);
        }
      }
    }

    const distinctCount = valueFreq.size;
    let finalType: SemanticColumnType = inferred.type;

    if (finalType === 'text' && nonNullCount > 0) {
      const ratio = distinctCount / nonNullCount;
      if (distinctCount >= 2 && (distinctCount <= 50 || ratio <= 0.35)) {
        finalType = 'category';
      }
    }

    const piiDetected = detectPiiTypeTs(h.name, samples);
    const profile: ColumnProfile = {
      name: h.name,
      storageName: h.storageName,
      type: finalType,
      nonNullCount,
      nullCount,
      distinctCount,
      sampleValues: samples,
      ...(piiDetected ? { isPii: true, piiType: piiDetected } : {}),
    };

    if (finalType === 'number' && numbers.length > 0) {
      numbers.sort((a, b) => a - b);
      const min = numbers[0]!;
      const max = numbers[numbers.length - 1]!;
      const sum = numbers.reduce((acc, v) => acc + v, 0);
      const mean = sum / numbers.length;
      const mid = Math.floor(numbers.length / 2);
      const median =
        numbers.length % 2 === 0
          ? (numbers[mid - 1]! + numbers[mid]!) / 2
          : numbers[mid]!;
      const variance =
        numbers.reduce((acc, v) => acc + (v - mean) ** 2, 0) / numbers.length;

      profile.numberFormat = inferred.numberFormat ?? 'plain';
      if (inferred.currencySymbol) profile.currencySymbol = inferred.currencySymbol;
      profile.min = min;
      profile.max = max;
      profile.sum = Number(sum.toFixed(6));
      profile.mean = Number(mean.toFixed(6));
      profile.median = Number(median.toFixed(6));
      profile.stdDev = Number(Math.sqrt(variance).toFixed(6));

      const uniqueness = distinctCount / nonNullCount;
      const nameLooksLikeId = LIKELY_ID_NAME_RE.test(h.name);
      const sequentialIds =
        allIntegers &&
        nonNullCount >= 10 &&
        uniqueness >= 0.98 &&
        (nameLooksLikeId || (min >= 0 && max - min === nonNullCount - 1));
      profile.isLikelyId = nameLooksLikeId && allIntegers && uniqueness >= 0.8 ? true : sequentialIds;
    } else if (finalType === 'date' && minDateIso && maxDateIso) {
      profile.min = minDateIso;
      profile.max = maxDateIso;
      profile.dateGranularity = chooseDateGranularity(minDateMs, maxDateMs);
    } else if (finalType === 'category' || finalType === 'boolean') {
      profile.topValues = Array.from(valueFreq.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([value, count]) => ({ value, count }));
    }

    columns.push(profile);
  }

  return { columns, normalizedRows };
}
