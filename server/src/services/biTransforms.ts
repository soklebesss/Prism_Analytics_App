import type {
  AggregationType,
  ChartConfig,
  ChartQueryResult,
  CohortResult,
  CohortRow,
  FunnelStep,
  KpiComparisonPeriod,
  KpiComparisonResult,
} from '@prism/shared';

function round4(n: number): number {
  return Number.isFinite(n) ? Number(n.toFixed(4)) : 0;
}

export function isExtendedNumericAgg(
  agg: AggregationType,
): agg is 'median' | 'p90' | 'p95' | 'p99' | 'stddev' {
  return (
    agg === 'median' ||
    agg === 'p90' ||
    agg === 'p95' ||
    agg === 'p99' ||
    agg === 'stddev'
  );
}

/**
 * Exact linear-interpolated quantile matching DuckDB's `quantile_cont(x, p)`.
 */
export function computeQuantileCont(sortedAsc: number[], p: number): number | null {
  const n = sortedAsc.length;
  if (n === 0) return null;
  if (n === 1) return sortedAsc[0]!;
  const pos = Math.max(0, Math.min(1, p)) * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sortedAsc[lo]!;
  const frac = pos - lo;
  return sortedAsc[lo]! + frac * (sortedAsc[hi]! - sortedAsc[lo]!);
}

export function computePopulationStdDev(values: number[]): number | null {
  const n = values.length;
  if (n === 0) return null;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / n;
  return Math.sqrt(variance);
}

export function computeExtendedAgg(
  values: number[],
  agg: 'median' | 'p90' | 'p95' | 'p99' | 'stddev',
): number | null {
  if (values.length === 0) return null;
  if (agg === 'stddev') {
    const sd = computePopulationStdDev(values);
    return sd === null ? null : round4(sd);
  }
  const sorted = [...values].sort((a, b) => a - b);
  const p = agg === 'median' ? 0.5 : agg === 'p90' ? 0.9 : agg === 'p95' ? 0.95 : 0.99;
  const q = computeQuantileCont(sorted, p);
  return q === null ? null : round4(q);
}

/**
 * Deterministic post-aggregation window transforms shared identically across SQLite and DuckDB.
 */
export function applyWindowTransform(
  result: ChartQueryResult,
  config: ChartConfig,
): ChartQueryResult {
  const transform = config.windowTransform ?? 'none';
  if (transform === 'none' || !result.series || result.series.length === 0) {
    return result;
  }

  const windowSize = Math.max(2, Math.min(30, config.movingAvgWindow ?? 7));

  const nextSeries = result.series.map((s) => {
    const vals = s.values;
    if (transform === 'running_total') {
      let acc = 0;
      return {
        ...s,
        values: vals.map((v) => {
          if (v === null) return round4(acc);
          acc += v;
          return round4(acc);
        }),
      };
    }

    if (transform === 'moving_avg') {
      return {
        ...s,
        values: vals.map((_, idx) => {
          const start = Math.max(0, idx - windowSize + 1);
          const slice = vals
            .slice(start, idx + 1)
            .filter((x): x is number => x !== null && Number.isFinite(x));
          if (slice.length === 0) return null;
          return round4(slice.reduce((a, b) => a + b, 0) / slice.length);
        }),
      };
    }

    if (transform === 'pct_of_total') {
      const total = vals.reduce<number>(
        (sum, v) => sum + (v !== null && Number.isFinite(v) ? v : 0),
        0,
      );
      return {
        ...s,
        values: vals.map((v) => {
          if (v === null || total === 0) return null;
          return round4((v / total) * 100);
        }),
      };
    }

    if (transform === 'period_change') {
      return {
        ...s,
        values: vals.map((v, idx) => {
          if (idx === 0 || v === null || vals[idx - 1] === null) return null;
          return round4(v - vals[idx - 1]!);
        }),
      };
    }

    // period_pct_change
    return {
      ...s,
      values: vals.map((v, idx) => {
        if (idx === 0 || v === null) return null;
        const prev = vals[idx - 1];
        if (prev === null || prev === undefined || prev === 0) return null;
        return round4(((v - prev) / Math.abs(prev)) * 100);
      }),
    };
  });

  const isPercentOut = transform === 'pct_of_total' || transform === 'period_pct_change';
  return {
    ...result,
    series: nextSeries,
    yNumberFormat: isPercentOut ? 'percent' : result.yNumberFormat,
    yCurrencySymbol: isPercentOut ? undefined : result.yCurrencySymbol,
  };
}

function shiftYearPeriodKey(periodKey: string): string | null {
  const m = periodKey.match(/^(\d{4})(.*)$/);
  if (!m) return null;
  const prevYear = Number(m[1]) - 1;
  return `${prevYear}${m[2]}`;
}

export function computeKpiComparison(
  sparkline: Array<{ x: string; y: number }> | undefined,
  mode: KpiComparisonPeriod | undefined,
): KpiComparisonResult | undefined {
  if (!mode || mode === 'none' || !sparkline || sparkline.length < 2) {
    return undefined;
  }

  const current = sparkline[sparkline.length - 1]!;
  let previous: { x: string; y: number } | undefined;

  if (mode === 'previous_period') {
    previous = sparkline[sparkline.length - 2];
  } else {
    const targetPrevKey = shiftYearPeriodKey(current.x);
    if (targetPrevKey) {
      previous = sparkline.find((pt) => pt.x === targetPrevKey);
    }
  }

  if (!previous) return undefined;
  const delta = round4(current.y - previous.y);
  const deltaPct = previous.y !== 0 ? round4(((current.y - previous.y) / Math.abs(previous.y)) * 100) : null;

  return {
    mode,
    currentPeriod: current.x,
    previousPeriod: previous.x,
    currentValue: current.y,
    previousValue: previous.y,
    delta,
    deltaPct,
  };
}

export function computeFunnelSteps(
  rawStages: Array<{ stage: string; value: number }>,
  explicitStages?: string[],
): FunnelStep[] {
  let ordered: Array<{ stage: string; value: number }>;
  if (explicitStages && explicitStages.length > 0) {
    const valMap = new Map(rawStages.map((s) => [s.stage.toLowerCase(), s.value]));
    ordered = explicitStages.map((stage) => ({
      stage,
      value: round4(valMap.get(stage.toLowerCase()) ?? 0),
    }));
  } else {
    ordered = [...rawStages]
      .sort((a, b) => b.value - a.value)
      .slice(0, 15)
      .map((s) => ({ stage: s.stage, value: round4(s.value) }));
  }

  if (ordered.length === 0) return [];
  const firstVal = ordered[0]!.value;

  return ordered.map((step, idx) => {
    const prevVal = idx === 0 ? step.value : ordered[idx - 1]!.value;
    const convPrev = idx === 0 ? 100 : prevVal > 0 ? round4((step.value / prevVal) * 100) : 0;
    const convFirst = firstVal > 0 ? round4((step.value / firstVal) * 100) : 0;
    const dropOff = idx === 0 ? 0 : round4(Math.max(0, 100 - convPrev));
    return {
      stage: step.stage,
      value: step.value,
      conversionFromPrevPct: convPrev,
      conversionFromFirstPct: convFirst,
      dropOffPct: dropOff,
    };
  });
}

function periodKeyToIndex(key: string, unit: 'day' | 'week' | 'month'): number | null {
  if (unit === 'month') {
    const m = key.match(/^(\d{4})-(\d{2})/);
    if (!m) return null;
    return Number(m[1]) * 12 + (Number(m[2]) - 1);
  }
  if (unit === 'day') {
    const m = key.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    return Math.floor(ms / 86_400_000);
  }
  // week: YYYY-W##
  const w = key.match(/^(\d{4})-W(\d{2})/);
  if (w) {
    return Number(w[1]) * 53 + Number(w[2]);
  }
  const d = key.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (d) {
    const ms = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]));
    return Math.floor(ms / (7 * 86_400_000));
  }
  return null;
}

export function computeCohortRetention(
  pairs: Array<{ entity: string; period: string }>,
  periodUnit: 'day' | 'week' | 'month',
  maxPeriods = 12,
): CohortResult {
  const entityPeriods = new Map<string, Map<number, string>>();
  let globalMaxIdx = -Infinity;

  for (const { entity, period } of pairs) {
    const idx = periodKeyToIndex(period, periodUnit);
    if (idx === null || !entity) continue;
    if (idx > globalMaxIdx) globalMaxIdx = idx;
    let map = entityPeriods.get(entity);
    if (!map) {
      map = new Map<number, string>();
      entityPeriods.set(entity, map);
    }
    map.set(idx, period);
  }

  if (entityPeriods.size === 0) {
    return { cohorts: [], maxPeriod: 0, periodUnit };
  }

  // Group entities by their first-seen cohort index
  const cohortBuckets = new Map<
    number,
    { label: string; size: number; activeByOffset: Map<number, number> }
  >();

  for (const periodsMap of entityPeriods.values()) {
    let minIdx = Infinity;
    let cohortLabel = '';
    for (const [idx, label] of periodsMap.entries()) {
      if (idx < minIdx) {
        minIdx = idx;
        cohortLabel = label;
      }
    }
    let bucket = cohortBuckets.get(minIdx);
    if (!bucket) {
      bucket = { label: cohortLabel, size: 0, activeByOffset: new Map() };
      cohortBuckets.set(minIdx, bucket);
    }
    bucket.size++;
    for (const idx of periodsMap.keys()) {
      const offset = idx - minIdx;
      if (offset >= 0 && offset <= maxPeriods) {
        bucket.activeByOffset.set(offset, (bucket.activeByOffset.get(offset) ?? 0) + 1);
      }
    }
  }

  const sortedCohorts = Array.from(cohortBuckets.entries())
    .sort((a, b) => a[0] - b[0])
    .slice(-18);

  let observedMaxOffset = 0;
  for (const [cohortIdx] of sortedCohorts) {
    const span = Math.min(maxPeriods, Math.max(0, globalMaxIdx - cohortIdx));
    if (span > observedMaxOffset) observedMaxOffset = span;
  }

  const cohorts: CohortRow[] = sortedCohorts.map(([cohortIdx, bucket]) => {
    const retentionPct: Array<number | null> = [];
    const retentionCounts: Array<number | null> = [];
    const maxReachable = globalMaxIdx - cohortIdx;
    for (let offset = 0; offset <= observedMaxOffset; offset++) {
      if (offset > maxReachable) {
        retentionPct.push(null);
        retentionCounts.push(null);
      } else {
        const cnt = bucket.activeByOffset.get(offset) ?? 0;
        retentionCounts.push(cnt);
        retentionPct.push(bucket.size > 0 ? round4((cnt / bucket.size) * 100) : 0);
      }
    }
    return {
      cohort: bucket.label,
      size: bucket.size,
      retentionPct,
      retentionCounts,
    };
  });

  return {
    cohorts,
    maxPeriod: observedMaxOffset,
    periodUnit,
  };
}
