import { useEffect, useMemo, useRef, useState } from 'react';
import * as echarts from 'echarts';
import type { EChartsOption } from 'echarts';
import {
  Activity,
  AlertTriangle,
  GitBranch,
  Grid3x3,
  Loader2,
  Play,
  TrendingUp,
} from 'lucide-react';
import type {
  AggregationType,
  AnomalyDetectionResult,
  CorrelationMatrixResult,
  CorrelationMethod,
  DatasetDetail,
  DateGranularity,
  ForecastResult,
  KeyDriversResult,
} from '@prism/shared';
import { api } from '../../api/client';

interface AnalyzePanelProps {
  dataset: DatasetDetail;
  theme: 'light' | 'dark';
}

type AnalyzeSubTab = 'forecast' | 'drivers' | 'correlations' | 'anomalies';

function EChartsBox({
  option,
  height = 360,
}: {
  option: EChartsOption;
  height?: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const instanceRef = useRef<echarts.ECharts | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const chart = echarts.init(el);
    instanceRef.current = chart;
    const ro = new ResizeObserver(() => chart.resize());
    ro.observe(el);
    return () => {
      ro.disconnect();
      chart.dispose();
      instanceRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (instanceRef.current) {
      instanceRef.current.setOption(option, { notMerge: true });
    }
  }, [option]);

  return <div ref={containerRef} style={{ height }} className="w-full" />;
}

export function AnalyzePanel({ dataset, theme }: AnalyzePanelProps) {
  const isDark = theme === 'dark';
  const dateCols = useMemo(
    () => dataset.columns.filter((c) => c.type === 'date'),
    [dataset.columns],
  );
  const numericCols = useMemo(
    () => dataset.columns.filter((c) => c.type === 'number'),
    [dataset.columns],
  );
  const catCols = useMemo(
    () =>
      dataset.columns.filter(
        (c) =>
          (c.type === 'category' || c.type === 'boolean' || c.type === 'text') &&
          c.distinctCount >= 2 &&
          c.distinctCount <= 200,
      ),
    [dataset.columns],
  );

  const [subTab, setSubTab] = useState<AnalyzeSubTab>(
    dateCols.length > 0 ? 'forecast' : numericCols.length >= 2 ? 'correlations' : 'drivers',
  );

  // ---- Forecast State ----
  const [fcDateCol, setFcDateCol] = useState(dateCols[0]?.name ?? '');
  const [fcValCol, setFcValCol] = useState(numericCols[0]?.name ?? '');
  const [fcAgg, setFcAgg] = useState<AggregationType>('sum');
  const [fcGran, setFcGran] = useState<DateGranularity>(dateCols[0]?.dateGranularity ?? 'month');
  const [fcHorizon, setFcHorizon] = useState(6);
  const [fcSeason, setFcSeason] = useState<string>('');
  const [fcLoading, setFcLoading] = useState(false);
  const [fcError, setFcError] = useState<string | null>(null);
  const [fcResult, setFcResult] = useState<ForecastResult | null>(null);

  // ---- Key Drivers State ----
  const [drvMode, setDrvMode] = useState<'period' | 'segment'>(
    dateCols.length > 0 ? 'period' : 'segment',
  );
  const [drvMetric, setDrvMetric] = useState(numericCols[0]?.name ?? '');
  const [drvAgg, setDrvAgg] = useState<'sum' | 'count' | 'avg'>('sum');
  const [drvDateCol, setDrvDateCol] = useState(dateCols[0]?.name ?? '');
  const [drvGran, setDrvGran] = useState<DateGranularity>(dateCols[0]?.dateGranularity ?? 'month');
  const [drvSegCol, setDrvSegCol] = useState(catCols[0]?.name ?? '');
  const [drvBase, setDrvBase] = useState('');
  const [drvComp, setDrvComp] = useState('');
  const [drvLoading, setDrvLoading] = useState(false);
  const [drvError, setDrvError] = useState<string | null>(null);
  const [drvResult, setDrvResult] = useState<KeyDriversResult | null>(null);
  const [activeDimIdx, setActiveDimIdx] = useState(0);

  // ---- Correlations State ----
  const [corrMethod, setCorrMethod] = useState<CorrelationMethod>('pearson');
  const [corrX, setCorrX] = useState(numericCols[0]?.name ?? '');
  const [corrY, setCorrY] = useState(numericCols[1]?.name ?? '');
  const [corrLoading, setCorrLoading] = useState(false);
  const [corrError, setCorrError] = useState<string | null>(null);
  const [corrResult, setCorrResult] = useState<CorrelationMatrixResult | null>(null);

  // ---- Anomalies State ----
  const [anDateCol, setAnDateCol] = useState(dateCols[0]?.name ?? '');
  const [anValCol, setAnValCol] = useState(numericCols[0]?.name ?? '');
  const [anAgg, setAnAgg] = useState<AggregationType>('sum');
  const [anGran, setAnGran] = useState<DateGranularity>(dateCols[0]?.dateGranularity ?? 'day');
  const [anWin, setAnWin] = useState(7);
  const [anZ, setAnZ] = useState(2.5);
  const [anIqr, setAnIqr] = useState(1.5);
  const [anLoading, setAnLoading] = useState(false);
  const [anError, setAnError] = useState<string | null>(null);
  const [anResult, setAnResult] = useState<AnomalyDetectionResult | null>(null);

  // Reset defaults when dataset changes
  useEffect(() => {
    setFcDateCol(dateCols[0]?.name ?? '');
    setFcValCol(numericCols[0]?.name ?? '');
    setFcGran(dateCols[0]?.dateGranularity ?? 'month');
    setFcResult(null);
    setFcError(null);

    setDrvMode(dateCols.length > 0 ? 'period' : 'segment');
    setDrvMetric(numericCols[0]?.name ?? '');
    setDrvDateCol(dateCols[0]?.name ?? '');
    setDrvGran(dateCols[0]?.dateGranularity ?? 'month');
    setDrvSegCol(catCols[0]?.name ?? '');
    setDrvBase('');
    setDrvComp('');
    setDrvResult(null);
    setDrvError(null);

    setCorrX(numericCols[0]?.name ?? '');
    setCorrY(numericCols[1]?.name ?? '');
    setCorrResult(null);
    setCorrError(null);

    setAnDateCol(dateCols[0]?.name ?? '');
    setAnValCol(numericCols[0]?.name ?? '');
    setAnGran(dateCols[0]?.dateGranularity ?? 'day');
    setAnResult(null);
    setAnError(null);
  }, [dataset.id, dateCols, numericCols, catCols]);

  const textColor = isDark ? '#e2eaf6' : '#1b2434';
  const mutedText = isDark ? '#9fb0c9' : '#475569';
  const splitLineColor = isDark ? 'rgba(148, 163, 184, 0.2)' : 'rgba(100, 116, 139, 0.2)';

  async function runForecast() {
    if (!fcDateCol) {
      setFcError('Select a date column to run forecasting.');
      return;
    }
    setFcLoading(true);
    setFcError(null);
    try {
      const res = await api.analyzeForecast(dataset.id, {
        dateColumn: fcDateCol,
        valueColumn: fcValCol || undefined,
        aggregation: fcAgg,
        dateGranularity: fcGran,
        horizon: fcHorizon,
        seasonalPeriod: fcSeason.trim() ? Number(fcSeason) : null,
      });
      setFcResult(res);
    } catch (err) {
      setFcError(err instanceof Error ? err.message : 'Forecast failed.');
    } finally {
      setFcLoading(false);
    }
  }

  async function runDrivers(overrideBase?: string, overrideComp?: string) {
    setDrvLoading(true);
    setDrvError(null);
    try {
      const res = await api.analyzeDrivers(dataset.id, {
        metricColumn: drvMetric || undefined,
        aggregation: drvAgg,
        dateColumn: drvMode === 'period' ? drvDateCol || undefined : undefined,
        dateGranularity: drvGran,
        baselinePeriod: drvMode === 'period' ? (overrideBase ?? (drvBase || undefined)) : undefined,
        comparisonPeriod: drvMode === 'period' ? (overrideComp ?? (drvComp || undefined)) : undefined,
        segmentColumn: drvMode === 'segment' ? drvSegCol || undefined : undefined,
        baselineSegment: drvMode === 'segment' ? (overrideBase ?? (drvBase || undefined)) : undefined,
        comparisonSegment: drvMode === 'segment' ? (overrideComp ?? (drvComp || undefined)) : undefined,
      });
      setDrvResult(res);
      setDrvBase(res.baselineLabel);
      setDrvComp(res.comparisonLabel);
      setActiveDimIdx(0);
    } catch (err) {
      setDrvError(err instanceof Error ? err.message : 'Key Driver analysis failed.');
    } finally {
      setDrvLoading(false);
    }
  }

  async function runCorrelations(overrideX?: string, overrideY?: string) {
    setCorrLoading(true);
    setCorrError(null);
    try {
      const res = await api.analyzeCorrelations(dataset.id, {
        method: corrMethod,
        xColumn: overrideX ?? (corrX || undefined),
        yColumn: overrideY ?? (corrY || undefined),
      });
      setCorrResult(res);
      if (res.regression) {
        setCorrX(res.regression.xColumn);
        setCorrY(res.regression.yColumn);
      }
    } catch (err) {
      setCorrError(err instanceof Error ? err.message : 'Correlation analysis failed.');
    } finally {
      setCorrLoading(false);
    }
  }

  async function runAnomalies() {
    if (!anDateCol) {
      setAnError('Select a date column to detect anomalies.');
      return;
    }
    setAnLoading(true);
    setAnError(null);
    try {
      const res = await api.analyzeAnomalies(dataset.id, {
        dateColumn: anDateCol,
        valueColumn: anValCol || undefined,
        aggregation: anAgg,
        dateGranularity: anGran,
        windowSize: anWin,
        zThreshold: anZ,
        iqrMultiplier: anIqr,
      });
      setAnResult(res);
    } catch (err) {
      setAnError(err instanceof Error ? err.message : 'Anomaly detection failed.');
    } finally {
      setAnLoading(false);
    }
  }

  // ---- ECharts Options ----
  const forecastChartOption = useMemo<EChartsOption>(() => {
    if (!fcResult) return {};
    const histPeriods = fcResult.history.map((h) => h.period);
    const fcPeriods = fcResult.forecast.map((f) => f.period);
    const allPeriods = [...histPeriods, ...fcPeriods];
    const hLen = histPeriods.length;
    const fLen = fcPeriods.length;

    const actualSeries = [
      ...fcResult.history.map((h) => h.value),
      ...new Array<null>(fLen).fill(null),
    ];
    const fittedSeries = [
      ...fcResult.history.map((h) => h.fitted),
      ...new Array<null>(fLen).fill(null),
    ];
    const lastActual = fcResult.history[hLen - 1]?.value ?? null;
    const forecastSeries = [
      ...new Array<null>(Math.max(0, hLen - 1)).fill(null),
      lastActual,
      ...fcResult.forecast.map((f) => f.value),
    ];
    const lower95 = [...new Array<null>(hLen).fill(null), ...fcResult.forecast.map((f) => f.lower95)];
    const span95 = [
      ...new Array<null>(hLen).fill(null),
      ...fcResult.forecast.map((f) => Number((f.upper95 - f.lower95).toFixed(4))),
    ];
    const lower80 = [...new Array<null>(hLen).fill(null), ...fcResult.forecast.map((f) => f.lower80)];
    const span80 = [
      ...new Array<null>(hLen).fill(null),
      ...fcResult.forecast.map((f) => Number((f.upper80 - f.lower80).toFixed(4))),
    ];

    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: isDark ? '#0f172a' : '#ffffff',
        borderColor: isDark ? '#334155' : '#cbd5e1',
        textStyle: { color: textColor, fontSize: 12 },
        formatter: (params: unknown) => {
          const items = (Array.isArray(params) ? params : [params]).filter(
            (i) => !String((i as { seriesName?: string }).seriesName ?? '').startsWith('_'),
          );
          if (items.length === 0) return '';
          const idx = (items[0] as { dataIndex?: number }).dataIndex ?? 0;
          const label = allPeriods[idx] ?? '';
          const lines = items
            .filter((i) => (i as { value?: unknown }).value !== null && (i as { value?: unknown }).value !== undefined)
            .map((i) => {
              const p = i as { marker: string; seriesName: string; value: number };
              return `${p.marker} ${p.seriesName}: <b>${Number(p.value).toLocaleString()}</b>`;
            });
          if (idx >= hLen) {
            const fp = fcResult.forecast[idx - hLen];
            if (fp) {
              lines.push(
                `<span style="opacity:0.75">80% CI: ${fp.lower80.toLocaleString()} – ${fp.upper80.toLocaleString()}</span>`,
              );
              lines.push(
                `<span style="opacity:0.75">95% CI: ${fp.lower95.toLocaleString()} – ${fp.upper95.toLocaleString()}</span>`,
              );
            }
          }
          return `<div style="font-weight:600;margin-bottom:4px">${label}</div>${lines.join('<br/>')}`;
        },
      },
      legend: {
        bottom: 0,
        data: ['Actual', 'Fitted', 'Forecast'],
        textStyle: { color: textColor, fontSize: 11 },
      },
      grid: { left: 20, right: 20, top: 20, bottom: 40, containLabel: true },
      xAxis: {
        type: 'category',
        data: allPeriods,
        axisLabel: { color: mutedText, fontSize: 11, rotate: allPeriods.length > 10 ? 28 : 0 },
      },
      yAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: splitLineColor, type: 'dashed' } },
        axisLabel: { color: mutedText, fontSize: 11 },
      },
      series: [
        {
          name: '_l95',
          type: 'line',
          stack: 'b95',
          symbol: 'none',
          silent: true,
          lineStyle: { opacity: 0 },
          data: lower95,
        },
        {
          name: '_s95',
          type: 'line',
          stack: 'b95',
          symbol: 'none',
          silent: true,
          lineStyle: { opacity: 0 },
          areaStyle: { color: isDark ? 'rgba(99, 102, 241, 0.16)' : 'rgba(79, 70, 229, 0.12)' },
          data: span95,
        },
        {
          name: '_l80',
          type: 'line',
          stack: 'b80',
          symbol: 'none',
          silent: true,
          lineStyle: { opacity: 0 },
          data: lower80,
        },
        {
          name: '_s80',
          type: 'line',
          stack: 'b80',
          symbol: 'none',
          silent: true,
          lineStyle: { opacity: 0 },
          areaStyle: { color: isDark ? 'rgba(99, 102, 241, 0.28)' : 'rgba(79, 70, 229, 0.24)' },
          data: span80,
        },
        {
          name: 'Actual',
          type: 'line',
          smooth: 0.25,
          symbolSize: 6,
          lineStyle: { width: 2.5, color: '#2563eb' },
          itemStyle: { color: '#2563eb' },
          data: actualSeries,
        },
        {
          name: 'Fitted',
          type: 'line',
          smooth: 0.25,
          showSymbol: false,
          lineStyle: { width: 1.5, type: 'dotted', color: '#94a3b8' },
          itemStyle: { color: '#94a3b8' },
          data: fittedSeries,
        },
        {
          name: 'Forecast',
          type: 'line',
          smooth: 0.25,
          symbolSize: 6,
          lineStyle: { width: 2.5, type: 'dashed', color: '#10b981' },
          itemStyle: { color: '#10b981' },
          data: forecastSeries,
        },
      ],
    };
  }, [fcResult, isDark, textColor, mutedText, splitLineColor]);

  const activeDim = drvResult?.dimensions[activeDimIdx] ?? null;

  const driversChartOption = useMemo<EChartsOption>(() => {
    if (!activeDim) return {};
    const rows = [...activeDim.contributors].reverse();
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: isDark ? '#0f172a' : '#ffffff',
        borderColor: isDark ? '#334155' : '#cbd5e1',
        textStyle: { color: textColor, fontSize: 12 },
      },
      grid: { left: 16, right: 28, top: 16, bottom: 20, containLabel: true },
      xAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: splitLineColor, type: 'dashed' } },
        axisLabel: { color: mutedText, fontSize: 11 },
      },
      yAxis: {
        type: 'category',
        data: rows.map((r) => r.value),
        axisLabel: { color: textColor, fontSize: 11, width: 140, overflow: 'truncate' },
      },
      series: [
        {
          name: 'Contribution (Delta)',
          type: 'bar',
          barMaxWidth: 28,
          data: rows.map((r) => ({
            value: r.delta,
            itemStyle: {
              color: r.delta >= 0 ? '#10b981' : '#f43f5e',
              borderRadius: r.delta >= 0 ? [0, 6, 6, 0] : [6, 0, 0, 6],
            },
          })),
        },
      ],
    };
  }, [activeDim, isDark, textColor, mutedText, splitLineColor]);

  const corrHeatmapOption = useMemo<EChartsOption>(() => {
    if (!corrResult) return {};
    const cols = corrResult.columns;
    const cells: Array<[number, number, number]> = [];
    for (let i = 0; i < cols.length; i++) {
      for (let j = 0; j < cols.length; j++) {
        const v = corrResult.matrix[i]?.[j];
        if (v !== null && v !== undefined) {
          cells.push([j, i, v]);
        }
      }
    }
    return {
      tooltip: {
        position: 'top',
        backgroundColor: isDark ? '#0f172a' : '#ffffff',
        borderColor: isDark ? '#334155' : '#cbd5e1',
        textStyle: { color: textColor, fontSize: 12 },
        formatter: (params: unknown) => {
          const p = params as { value: [number, number, number] };
          const [xi, yi, val] = p.value;
          const cnt = corrResult.sampleCounts[yi]?.[xi] ?? 0;
          return `<b>${cols[yi]}</b> × <b>${cols[xi]}</b><br/>${corrResult.method === 'spearman' ? 'Spearman ρ' : 'Pearson r'}: <b>${val.toFixed(3)}</b> (n=${cnt.toLocaleString()})`;
        },
      },
      grid: { left: 100, right: 20, top: 20, bottom: 85, containLabel: true },
      xAxis: {
        type: 'category',
        data: cols,
        axisLabel: { color: mutedText, fontSize: 10, rotate: 32 },
      },
      yAxis: {
        type: 'category',
        data: cols,
        inverse: true,
        axisLabel: { color: mutedText, fontSize: 10 },
      },
      visualMap: {
        min: -1,
        max: 1,
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        itemWidth: 12,
        itemHeight: 140,
        text: ['+1.0', '-1.0'],
        textStyle: { color: mutedText, fontSize: 10 },
        inRange: {
          color: isDark
            ? ['#e11d48', '#475569', '#2563eb']
            : ['#e11d48', '#f1f5f9', '#2563eb'],
        },
      },
      series: [
        {
          type: 'heatmap',
          data: cells,
          label: {
            show: cols.length <= 10,
            fontSize: 10,
            color: isDark ? '#f8fafc' : '#0f172a',
            formatter: (params: unknown) => {
              const p = params as { value: [number, number, number] };
              return p.value[2].toFixed(2);
            },
          },
          itemStyle: {
            borderColor: isDark ? '#0f172a' : '#ffffff',
            borderWidth: 2,
            borderRadius: 4,
          },
        },
      ],
    };
  }, [corrResult, isDark, textColor, mutedText]);

  const regressionChartOption = useMemo<EChartsOption>(() => {
    const reg = corrResult?.regression;
    if (!reg) return {};
    return {
      tooltip: {
        trigger: 'item',
        backgroundColor: isDark ? '#0f172a' : '#ffffff',
        borderColor: isDark ? '#334155' : '#cbd5e1',
        textStyle: { color: textColor, fontSize: 12 },
      },
      grid: { left: 52, right: 20, top: 24, bottom: 44, containLabel: true },
      xAxis: {
        type: 'value',
        name: reg.xColumn,
        nameLocation: 'middle',
        nameGap: 26,
        scale: true,
        axisLabel: { color: mutedText, fontSize: 11 },
        splitLine: { lineStyle: { color: splitLineColor, type: 'dashed' } },
      },
      yAxis: {
        type: 'value',
        name: reg.yColumn,
        scale: true,
        axisLabel: { color: mutedText, fontSize: 11 },
        splitLine: { lineStyle: { color: splitLineColor, type: 'dashed' } },
      },
      series: [
        {
          name: 'Observations',
          type: 'scatter',
          symbolSize: 7,
          itemStyle: { color: 'rgba(37, 99, 235, 0.72)' },
          data: reg.samplePoints,
        },
        {
          name: `OLS Fit (${reg.equation})`,
          type: 'line',
          showSymbol: false,
          lineStyle: { color: '#f59e0b', width: 2.5, type: 'dashed' },
          data: reg.linePoints,
        },
      ],
    };
  }, [corrResult, isDark, textColor, mutedText, splitLineColor]);

  const anomalyChartOption = useMemo<EChartsOption>(() => {
    if (!anResult) return {};
    const periods = anResult.points.map((p) => p.period);
    const vals = anResult.points.map((p) => p.value);
    const means = anResult.points.map((p) => p.rollingMean);
    return {
      tooltip: {
        trigger: 'axis',
        backgroundColor: isDark ? '#0f172a' : '#ffffff',
        borderColor: isDark ? '#334155' : '#cbd5e1',
        textStyle: { color: textColor, fontSize: 12 },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params];
          const idx = (list[0] as { dataIndex?: number } | undefined)?.dataIndex ?? 0;
          const pt = anResult.points[idx];
          if (!pt) return '';
          const badge = pt.isAnomaly
            ? `<div style="color:#f43f5e;font-weight:600;margin-top:4px">⚠ ${pt.severity.toUpperCase()} ${pt.direction.toUpperCase()} (${pt.method}, score ${pt.severityScore})</div>`
            : '';
          return [
            `<div style="font-weight:600;margin-bottom:3px">${pt.period}</div>`,
            `Value: <b>${pt.value.toLocaleString()}</b>`,
            pt.rollingMean !== null ? `Rolling Mean: <b>${pt.rollingMean.toLocaleString()}</b>` : '',
            pt.zScore !== null ? `Z-Score: <b>${pt.zScore}</b>` : '',
            badge,
          ]
            .filter(Boolean)
            .join('<br/>');
        },
      },
      legend: {
        bottom: 0,
        data: ['Observed', 'Rolling Baseline'],
        textStyle: { color: textColor, fontSize: 11 },
      },
      grid: { left: 20, right: 24, top: 24, bottom: 40, containLabel: true },
      xAxis: {
        type: 'category',
        data: periods,
        axisLabel: { color: mutedText, fontSize: 11, rotate: periods.length > 10 ? 28 : 0 },
      },
      yAxis: {
        type: 'value',
        splitLine: { lineStyle: { color: splitLineColor, type: 'dashed' } },
        axisLabel: { color: mutedText, fontSize: 11 },
      },
      series: [
        {
          name: 'Observed',
          type: 'line',
          smooth: 0.2,
          symbolSize: 6,
          lineStyle: { width: 2.5, color: '#2563eb' },
          itemStyle: { color: '#2563eb' },
          markLine: {
            silent: true,
            symbol: 'none',
            lineStyle: { type: 'dashed', color: '#94a3b8', width: 1 },
            label: { color: mutedText, fontSize: 10 },
            data: [
              { yAxis: anResult.iqrUpper, name: 'IQR Upper' },
              { yAxis: anResult.iqrLower, name: 'IQR Lower' },
            ],
          },
          markPoint: {
            symbol: 'pin',
            symbolSize: 36,
            label: { show: false },
            data: anResult.anomalies.map((a) => ({
              name: `${a.direction} (${a.period})`,
              coord: [a.index, a.value],
              value: a.value,
              itemStyle: { color: a.severity === 'high' ? '#e11d48' : '#f59e0b' },
            })),
          },
          data: vals,
        },
        {
          name: 'Rolling Baseline',
          type: 'line',
          showSymbol: false,
          lineStyle: { width: 1.5, type: 'dotted', color: '#10b981' },
          itemStyle: { color: '#10b981' },
          data: means,
        },
      ],
    };
  }, [anResult, isDark, textColor, mutedText, splitLineColor]);

  return (
    <div className="space-y-6">
      {/* Sub-tab Selector */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Diagnostic &amp; Predictive Analytics
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            100% deterministic Python/DuckDB statistical engine — zero LLM tokens.
          </p>
        </div>

        <div className="inline-flex flex-wrap gap-1.5 rounded-2xl border border-slate-200 bg-white p-1 dark:border-slate-800 dark:bg-slate-900">
          {[
            { id: 'forecast' as const, label: 'Forecasting', icon: TrendingUp },
            { id: 'drivers' as const, label: 'Key Drivers', icon: GitBranch },
            { id: 'correlations' as const, label: 'Correlations & OLS', icon: Grid3x3 },
            { id: 'anomalies' as const, label: 'Anomalies', icon: AlertTriangle },
          ].map((t) => {
            const Icon = t.icon;
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? 'bg-indigo-600 text-white shadow-xs'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 1. FORECASTING */}
      {subTab === 'forecast' && (
        <div className="space-y-5">
          <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Date Column
                </label>
                <select
                  value={fcDateCol}
                  onChange={(e) => setFcDateCol(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  {dateCols.length === 0 && <option value="">No date columns</option>}
                  {dateCols.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Metric
                </label>
                <select
                  value={fcValCol}
                  onChange={(e) => setFcValCol(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="">(Record Count)</option>
                  {numericCols.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Aggregation
                </label>
                <select
                  value={fcAgg}
                  onChange={(e) => setFcAgg(e.target.value as AggregationType)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="sum">Sum</option>
                  <option value="avg">Average</option>
                  <option value="count">Count</option>
                  <option value="median">Median</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Granularity
                </label>
                <select
                  value={fcGran}
                  onChange={(e) => setFcGran(e.target.value as DateGranularity)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="day">Daily</option>
                  <option value="week">Weekly</option>
                  <option value="month">Monthly</option>
                  <option value="quarter">Quarterly</option>
                  <option value="year">Yearly</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Horizon / Season (opt)
                </label>
                <div className="flex gap-1.5">
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={fcHorizon}
                    onChange={(e) => setFcHorizon(Math.max(1, Math.min(60, Number(e.target.value) || 6)))}
                    className="w-1/2 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    title="Forecast horizon periods"
                  />
                  <input
                    type="number"
                    min={2}
                    max={52}
                    placeholder="Auto"
                    value={fcSeason}
                    onChange={(e) => setFcSeason(e.target.value)}
                    className="w-1/2 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    title="Seasonal period (blank = auto)"
                  />
                </div>
              </div>
              <div className="flex items-end">
                <button
                  type="button"
                  disabled={fcLoading || !fcDateCol}
                  onClick={() => void runForecast()}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {fcLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                  <span>Run Forecast</span>
                </button>
              </div>
            </div>
            {fcError && (
              <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300">
                {fcError}
              </div>
            )}
          </div>

          {fcResult && (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="prism-card rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] font-medium uppercase text-slate-400">Model</div>
                  <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">
                    {fcResult.method.replace(/_/g, ' ')}
                    {fcResult.seasonalPeriod ? ` (m=${fcResult.seasonalPeriod})` : ''}
                  </div>
                </div>
                <div className="prism-card rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] font-medium uppercase text-slate-400">RMSE</div>
                  <div className="mt-1 text-lg font-bold text-slate-900 dark:text-white">
                    {fcResult.rmse.toLocaleString()}
                  </div>
                </div>
                <div className="prism-card rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] font-medium uppercase text-slate-400">MAPE</div>
                  <div className="mt-1 text-lg font-bold text-slate-900 dark:text-white">
                    {fcResult.mape !== null ? `${fcResult.mape.toFixed(2)}%` : 'N/A'}
                  </div>
                </div>
                <div className="prism-card rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] font-medium uppercase text-slate-400">Smoothing α / β / γ</div>
                  <div className="mt-1 font-mono text-xs font-semibold text-slate-800 dark:text-slate-200">
                    {fcResult.alpha} / {fcResult.beta ?? '—'} / {fcResult.gamma ?? '—'}
                  </div>
                </div>
              </div>

              <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <p className="mb-3 text-xs font-medium text-slate-600 dark:text-slate-300">
                  {fcResult.summary}
                </p>
                <EChartsBox option={forecastChartOption} height={360} />
              </div>

              <div className="prism-card overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
                <div className="border-b border-slate-200 px-5 py-3 text-xs font-semibold text-slate-700 dark:border-slate-800 dark:text-slate-200">
                  Projected Values &amp; Confidence Intervals ({fcResult.horizon} periods)
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-950/60">
                      <tr>
                        <th className="px-4 py-2.5">Period</th>
                        <th className="px-4 py-2.5 text-right">Forecast</th>
                        <th className="px-4 py-2.5 text-right">80% Band</th>
                        <th className="px-4 py-2.5 text-right">95% Band</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {fcResult.forecast.map((f) => (
                        <tr key={f.period}>
                          <td className="px-4 py-2 font-mono font-medium">{f.period}</td>
                          <td className="px-4 py-2 text-right font-semibold text-emerald-600 dark:text-emerald-400">
                            {f.value.toLocaleString()}
                          </td>
                          <td className="px-4 py-2 text-right text-slate-600 dark:text-slate-300">
                            {f.lower80.toLocaleString()} – {f.upper80.toLocaleString()}
                          </td>
                          <td className="px-4 py-2 text-right text-slate-500">
                            {f.lower95.toLocaleString()} – {f.upper95.toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* 2. KEY DRIVERS / ROOT-CAUSE DECOMPOSITION */}
      {subTab === 'drivers' && (
        <div className="space-y-5">
          <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Compare By
                </label>
                <select
                  value={drvMode}
                  onChange={(e) => {
                    setDrvMode(e.target.value as 'period' | 'segment');
                    setDrvBase('');
                    setDrvComp('');
                  }}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  {dateCols.length > 0 && <option value="period">Time Periods</option>}
                  <option value="segment">Segments / Cohorts</option>
                </select>
              </div>

              {drvMode === 'period' ? (
                <>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                      Date Column
                    </label>
                    <select
                      value={drvDateCol}
                      onChange={(e) => setDrvDateCol(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    >
                      {dateCols.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                      Granularity
                    </label>
                    <select
                      value={drvGran}
                      onChange={(e) => {
                        setDrvGran(e.target.value as DateGranularity);
                        setDrvBase('');
                        setDrvComp('');
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value="day">Daily</option>
                      <option value="week">Weekly</option>
                      <option value="month">Monthly</option>
                      <option value="quarter">Quarterly</option>
                      <option value="year">Yearly</option>
                    </select>
                  </div>
                </>
              ) : (
                <div className="lg:col-span-2">
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                    Cohort / Segment Column
                  </label>
                  <select
                    value={drvSegCol}
                    onChange={(e) => {
                      setDrvSegCol(e.target.value);
                      setDrvBase('');
                      setDrvComp('');
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    {catCols.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.name} ({c.distinctCount})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Target Metric
                </label>
                <select
                  value={drvMetric}
                  onChange={(e) => setDrvMetric(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="">(Record Count)</option>
                  {numericCols.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Aggregation
                </label>
                <select
                  value={drvAgg}
                  onChange={(e) => setDrvAgg(e.target.value as 'sum' | 'count' | 'avg')}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="sum">Sum</option>
                  <option value="avg">Average (Mix+Rate)</option>
                  <option value="count">Count</option>
                </select>
              </div>
              <div className="flex items-end">
                <button
                  type="button"
                  disabled={drvLoading}
                  onClick={() => void runDrivers()}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {drvLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                  <span>Explain Delta</span>
                </button>
              </div>
            </div>

            {drvResult && drvResult.availableValues.length >= 2 && (
              <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
                <span className="font-medium text-slate-500">Comparing:</span>
                <select
                  value={drvBase}
                  onChange={(e) => {
                    setDrvBase(e.target.value);
                    void runDrivers(e.target.value, drvComp);
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  {drvResult.availableValues.map((v) => (
                    <option key={v} value={v}>
                      Baseline: {v}
                    </option>
                  ))}
                </select>
                <span className="text-slate-400">→</span>
                <select
                  value={drvComp}
                  onChange={(e) => {
                    setDrvComp(e.target.value);
                    void runDrivers(drvBase, e.target.value);
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  {drvResult.availableValues.map((v) => (
                    <option key={v} value={v}>
                      Comparison: {v}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {drvError && (
              <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300">
                {drvError}
              </div>
            )}
          </div>

          {drvResult && (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="prism-card rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] uppercase text-slate-400">
                    Baseline ({drvResult.baselineLabel})
                  </div>
                  <div className="mt-1 text-lg font-bold text-slate-900 dark:text-white">
                    {drvResult.baselineTotal.toLocaleString()}
                  </div>
                </div>
                <div className="prism-card rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] uppercase text-slate-400">
                    Comparison ({drvResult.comparisonLabel})
                  </div>
                  <div className="mt-1 text-lg font-bold text-slate-900 dark:text-white">
                    {drvResult.comparisonTotal.toLocaleString()}
                  </div>
                </div>
                <div className="prism-card rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-[11px] uppercase text-slate-400">Total Variance (Delta)</div>
                  <div
                    className={`mt-1 text-lg font-bold ${
                      drvResult.totalDelta >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {drvResult.totalDelta >= 0 ? '+' : ''}
                    {drvResult.totalDelta.toLocaleString()}
                    {drvResult.totalDeltaPct !== null && (
                      <span className="ml-1.5 text-xs font-semibold">
                        ({drvResult.totalDeltaPct >= 0 ? '+' : ''}
                        {drvResult.totalDeltaPct.toFixed(1)}%)
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {drvResult.dimensions.length > 0 && activeDim && (
                <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
                      {drvResult.summary}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {drvResult.dimensions.map((d, idx) => (
                        <button
                          key={d.dimension}
                          type="button"
                          onClick={() => setActiveDimIdx(idx)}
                          className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                            idx === activeDimIdx
                              ? 'bg-indigo-600 text-white'
                              : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
                          }`}
                        >
                          {d.dimension}
                        </button>
                      ))}
                    </div>
                  </div>

                  <EChartsBox option={driversChartOption} height={300} />

                  <div className="mt-4 overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-950/60">
                        <tr>
                          <th className="px-3 py-2">{activeDim.dimension}</th>
                          <th className="px-3 py-2 text-right">Baseline</th>
                          <th className="px-3 py-2 text-right">Comparison</th>
                          <th className="px-3 py-2 text-right">Delta</th>
                          <th className="px-3 py-2 text-right">Share of Change</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {activeDim.contributors.map((c) => (
                          <tr key={c.value}>
                            <td className="px-3 py-2 font-medium">{c.value}</td>
                            <td className="px-3 py-2 text-right">{c.baselineValue.toLocaleString()}</td>
                            <td className="px-3 py-2 text-right">{c.comparisonValue.toLocaleString()}</td>
                            <td
                              className={`px-3 py-2 text-right font-semibold ${
                                c.delta >= 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {c.delta >= 0 ? '+' : ''}
                              {c.delta.toLocaleString()}
                            </td>
                            <td className="px-3 py-2 text-right text-slate-600 dark:text-slate-300">
                              {c.shareOfChangePct !== null ? `${c.shareOfChangePct.toFixed(1)}%` : '—'}
                            </td>
                          </tr>
                        ))}
                        {Math.abs(activeDim.otherDelta) > 0.0001 && (
                          <tr className="italic text-slate-500">
                            <td className="px-3 py-2">All Other Values</td>
                            <td className="px-3 py-2 text-right">—</td>
                            <td className="px-3 py-2 text-right">—</td>
                            <td className="px-3 py-2 text-right font-semibold">
                              {activeDim.otherDelta >= 0 ? '+' : ''}
                              {activeDim.otherDelta.toLocaleString()}
                            </td>
                            <td className="px-3 py-2 text-right">—</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* 3. CORRELATIONS & OLS LINEAR REGRESSION */}
      {subTab === 'correlations' && (
        <div className="space-y-5">
          <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Method
                </label>
                <select
                  value={corrMethod}
                  onChange={(e) => setCorrMethod(e.target.value as CorrelationMethod)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="pearson">Pearson (Linear r)</option>
                  <option value="spearman">Spearman (Rank ρ)</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Regression X Column
                </label>
                <select
                  value={corrX}
                  onChange={(e) => setCorrX(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  {numericCols.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Regression Y Column
                </label>
                <select
                  value={corrY}
                  onChange={(e) => setCorrY(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  {numericCols.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex items-end">
                <button
                  type="button"
                  disabled={corrLoading || numericCols.length < 2}
                  onClick={() => void runCorrelations()}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {corrLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                  <span>Compute Matrix</span>
                </button>
              </div>
            </div>
            {corrError && (
              <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300">
                {corrError}
              </div>
            )}
          </div>

          {corrResult && (
            <div className="grid gap-5 lg:grid-cols-2">
              <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <h3 className="mb-2 text-sm font-semibold text-slate-900 dark:text-white">
                  {corrResult.method === 'spearman' ? 'Spearman Rank' : 'Pearson'} Correlation Matrix
                </h3>
                <EChartsBox option={corrHeatmapOption} height={360} />
              </div>

              {corrResult.regression && (
                <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                      OLS Regression: {corrResult.regression.yColumn} vs {corrResult.regression.xColumn}
                    </h3>
                    <span className="rounded-lg bg-amber-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                      R² = {corrResult.regression.rSquared.toFixed(4)}
                    </span>
                  </div>
                  <p className="mb-2 font-mono text-xs text-slate-500 dark:text-slate-400">
                    {corrResult.regression.equation} · r = {corrResult.regression.pearsonR.toFixed(3)} · ρ ={' '}
                    {corrResult.regression.spearmanRho?.toFixed(3) ?? 'n/a'} · n ={' '}
                    {corrResult.regression.n.toLocaleString()}
                  </p>
                  <EChartsBox option={regressionChartOption} height={330} />
                </div>
              )}

              {corrResult.topPairs.length > 0 && (
                <div className="prism-card overflow-hidden rounded-2xl border border-slate-200 bg-white lg:col-span-2 dark:border-slate-800 dark:bg-slate-900">
                  <div className="border-b border-slate-200 px-5 py-3 text-xs font-semibold text-slate-700 dark:border-slate-800 dark:text-slate-200">
                    Top Numeric Relationships (click any pair to fit OLS regression)
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-950/60">
                        <tr>
                          <th className="px-4 py-2">Pair</th>
                          <th className="px-4 py-2 text-right">Coefficient</th>
                          <th className="px-4 py-2">Strength</th>
                          <th className="px-4 py-2 text-right">Samples</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {corrResult.topPairs.slice(0, 12).map((p) => (
                          <tr
                            key={`${p.colA}:${p.colB}`}
                            onClick={() => void runCorrelations(p.colA, p.colB)}
                            className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/60"
                          >
                            <td className="px-4 py-2 font-medium">
                              {p.colA} ↔ {p.colB}
                            </td>
                            <td
                              className={`px-4 py-2 text-right font-mono font-semibold ${
                                p.r >= 0
                                  ? 'text-indigo-600 dark:text-indigo-400'
                                  : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {p.r >= 0 ? '+' : ''}
                              {p.r.toFixed(4)}
                            </td>
                            <td className="px-4 py-2 capitalize">{p.strength.replace('_', ' ')}</td>
                            <td className="px-4 py-2 text-right text-slate-500">
                              {p.n.toLocaleString()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* 4. AUTOMATED ANOMALY DETECTION */}
      {subTab === 'anomalies' && (
        <div className="space-y-5">
          <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-7">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Date Column
                </label>
                <select
                  value={anDateCol}
                  onChange={(e) => setAnDateCol(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  {dateCols.length === 0 && <option value="">No date columns</option>}
                  {dateCols.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Metric
                </label>
                <select
                  value={anValCol}
                  onChange={(e) => setAnValCol(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="">(Record Count)</option>
                  {numericCols.map((c) => (
                    <option key={c.name} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Agg / Bucket
                </label>
                <div className="flex gap-1">
                  <select
                    value={anAgg}
                    onChange={(e) => setAnAgg(e.target.value as AggregationType)}
                    className="w-1/2 rounded-lg border border-slate-300 bg-white px-1.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="sum">Sum</option>
                    <option value="avg">Avg</option>
                    <option value="count">Cnt</option>
                  </select>
                  <select
                    value={anGran}
                    onChange={(e) => setAnGran(e.target.value as DateGranularity)}
                    className="w-1/2 rounded-lg border border-slate-300 bg-white px-1.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="day">Day</option>
                    <option value="week">Wk</option>
                    <option value="month">Mo</option>
                    <option value="quarter">Qtr</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Rolling Window
                </label>
                <input
                  type="number"
                  min={3}
                  max={60}
                  value={anWin}
                  onChange={(e) => setAnWin(Math.max(3, Math.min(60, Number(e.target.value) || 7)))}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  Z-Threshold
                </label>
                <input
                  type="number"
                  step={0.1}
                  min={1.2}
                  max={6}
                  value={anZ}
                  onChange={(e) => setAnZ(Number(e.target.value) || 2.5)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                  IQR Multiplier
                </label>
                <input
                  type="number"
                  step={0.1}
                  min={0.8}
                  max={4.5}
                  value={anIqr}
                  onChange={(e) => setAnIqr(Number(e.target.value) || 1.5)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="flex items-end">
                <button
                  type="button"
                  disabled={anLoading || !anDateCol}
                  onClick={() => void runAnomalies()}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {anLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5" />}
                  <span>Scan</span>
                </button>
              </div>
            </div>
            {anError && (
              <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300">
                {anError}
              </div>
            )}
          </div>

          {anResult && (
            <>
              <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
                <p className="mb-3 text-xs font-medium text-slate-600 dark:text-slate-300">
                  {anResult.summary}
                </p>
                <EChartsBox option={anomalyChartOption} height={340} />
              </div>

              <div className="prism-card overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
                <div className="border-b border-slate-200 px-5 py-3 text-xs font-semibold text-slate-700 dark:border-slate-800 dark:text-slate-200">
                  Flagged Anomalies ({anResult.anomalyCount} of {anResult.totalPoints} periods)
                </div>
                {anResult.anomalies.length === 0 ? (
                  <div className="px-5 py-6 text-center text-xs text-slate-500">
                    No anomalies detected under current thresholds.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-950/60">
                        <tr>
                          <th className="px-4 py-2">Period</th>
                          <th className="px-4 py-2 text-right">Observed</th>
                          <th className="px-4 py-2 text-right">Baseline Mean</th>
                          <th className="px-4 py-2 text-right">Z-Score</th>
                          <th className="px-4 py-2">Trigger</th>
                          <th className="px-4 py-2">Severity</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {anResult.anomalies.map((a) => (
                          <tr key={a.period}>
                            <td className="px-4 py-2 font-mono font-medium">{a.period}</td>
                            <td className="px-4 py-2 text-right font-semibold">
                              {a.value.toLocaleString()}
                            </td>
                            <td className="px-4 py-2 text-right text-slate-500">
                              {a.rollingMean !== null ? a.rollingMean.toLocaleString() : '—'}
                            </td>
                            <td className="px-4 py-2 text-right font-mono">
                              {a.zScore !== null ? a.zScore.toFixed(2) : '—'}
                            </td>
                            <td className="px-4 py-2 uppercase text-slate-600 dark:text-slate-300">
                              {a.method} ({a.direction})
                            </td>
                            <td className="px-4 py-2">
                              <span
                                className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                                  a.severity === 'high'
                                    ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                                    : 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                                }`}
                              >
                                {a.severity} ({a.severityScore})
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
