import { useEffect, useRef } from 'react';
import * as echarts from 'echarts';
import type { ChartConfig, KpiResult } from '@prism/shared';
import { formatMetricValue, getPaletteColors, hexToRgba } from './formatters';

interface KpiCardProps {
  config: ChartConfig;
  kpi: KpiResult;
  theme: 'light' | 'dark';
}

const AGG_TEXT: Record<KpiResult['aggregation'], string> = {
  sum: 'Sum',
  avg: 'Average',
  count: 'Count',
  count_distinct: 'Distinct Count',
  min: 'Minimum',
  max: 'Maximum',
  median: 'Median (P50)',
  p90: '90th Pct (P90)',
  p95: '95th Pct (P95)',
  p99: '99th Pct (P99)',
  stddev: 'Std Dev',
};

export function KpiCard({ config, kpi, theme }: KpiCardProps) {
  const sparkRef = useRef<HTMLDivElement | null>(null);
  const palette = getPaletteColors(config.colorPalette, theme);
  const accent = palette[0]!;
  const sparkline = kpi.sparkline ?? [];
  const hasSparkline = sparkline.length >= 2;

  useEffect(() => {
    const el = sparkRef.current;
    if (!el || !hasSparkline) return;

    const isDark = theme === 'dark';
    const chart = echarts.init(el);

    let peakIdx = 0;
    for (let i = 1; i < sparkline.length; i++) {
      if (sparkline[i]!.y > sparkline[peakIdx]!.y) peakIdx = i;
    }

    const pointData = sparkline.map((pt, idx) =>
      idx === peakIdx
        ? {
            value: pt.y,
            symbol: 'circle',
            symbolSize: 7,
            itemStyle: {
              color: accent,
              borderColor: isDark ? '#121824' : '#ffffff',
              borderWidth: 2,
            },
          }
        : pt.y,
    );

    chart.setOption({
      grid: { left: 4, right: 4, top: 8, bottom: 2 },
      tooltip: {
        trigger: 'axis',
        confine: true,
        backgroundColor: isDark ? 'rgba(18, 24, 36, 0.96)' : 'rgba(255, 255, 255, 0.96)',
        borderColor: isDark ? '#273349' : '#e5eaf2',
        borderRadius: 10,
        padding: [6, 10],
        textStyle: { color: isDark ? '#f8fafc' : '#111827', fontSize: 11 },
        extraCssText: 'box-shadow: 0 6px 18px rgba(15, 23, 42, 0.08);',
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [params];
          const p = arr[0] as { name: string; value: number } | undefined;
          if (!p) return '';
          return `${p.name}: <b>${formatMetricValue(p.value, kpi.numberFormat, kpi.currencySymbol, false)}</b>`;
        },
      },
      xAxis: { type: 'category', show: false, data: sparkline.map((s) => s.x) },
      yAxis: { type: 'value', show: false, scale: true },
      series: [
        {
          type: 'line',
          smooth: 0.38,
          showSymbol: true,
          symbolSize: 0,
          lineStyle: { width: 2.6, color: accent },
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: hexToRgba(accent, isDark ? 0.42 : 0.34) },
              { offset: 1, color: hexToRgba(accent, 0.04) },
            ]),
          },
          data: pointData,
        },
      ],
    });

    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(el);

    return () => {
      observer.disconnect();
      chart.dispose();
    };
  }, [accent, hasSparkline, kpi.currencySymbol, kpi.numberFormat, sparkline, theme]);

  const formattedHeadline = formatMetricValue(
    kpi.value,
    kpi.numberFormat,
    kpi.currencySymbol,
    true,
  );
  const formattedExact = formatMetricValue(
    kpi.value,
    kpi.numberFormat,
    kpi.currencySymbol,
    false,
  );

  return (
    <div className="flex h-full flex-col justify-between gap-2 px-1 py-1">
      <div className="space-y-1.5">
        <div className="flex items-baseline gap-2.5">
          <div
            className="tabular-nums text-3xl font-bold tracking-tight text-slate-900 dark:text-white"
            title={formattedExact}
          >
            {formattedHeadline}
          </div>
          <span
            className="h-2 w-2 rounded-full"
            style={{ backgroundColor: accent }}
            aria-hidden="true"
          />
          {kpi.comparison && (
            <span
              className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
                kpi.comparison.delta > 0
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : kpi.comparison.delta < 0
                    ? 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                    : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
              }`}
              title={`${kpi.comparison.currentPeriod}: ${formatMetricValue(kpi.comparison.currentValue, kpi.numberFormat, kpi.currencySymbol, false)} vs ${kpi.comparison.previousPeriod}: ${formatMetricValue(kpi.comparison.previousValue, kpi.numberFormat, kpi.currencySymbol, false)}`}
            >
              {kpi.comparison.deltaPct !== null
                ? `${kpi.comparison.deltaPct > 0 ? '+' : ''}${kpi.comparison.deltaPct.toFixed(1)}%`
                : `${kpi.comparison.delta > 0 ? '+' : ''}${formatMetricValue(kpi.comparison.delta, kpi.numberFormat, kpi.currencySymbol, true)}`}{' '}
              {kpi.comparison.mode === 'previous_year' ? 'YoY' : `vs ${kpi.comparison.previousPeriod}`}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
          <span className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-[11px] font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
            {AGG_TEXT[kpi.aggregation]}
            {kpi.columnName ? ` of ${kpi.columnName}` : ''}
          </span>
          <span className="tabular-nums text-[11px] font-medium text-slate-500 dark:text-slate-400">
            {kpi.rowCount.toLocaleString()} records
          </span>
        </div>
      </div>

      {hasSparkline && <div ref={sparkRef} className="h-14 w-full shrink-0" />}
    </div>
  );
}
