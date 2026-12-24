import * as echarts from 'echarts';
import type { EChartsOption, SeriesOption } from 'echarts';
import type { ChartConfig, ChartQueryResult } from '@prism/shared';
import {
  formatAxisTick,
  formatMetricValue,
  getPaletteColors,
  getWorkspaceFormatting,
  hexToRgba,
} from './formatters';

function buildBarGradient(hex: string, isHorizontal: boolean, isDark: boolean) {
  return new echarts.graphic.LinearGradient(
    isHorizontal ? 1 : 0,
    0,
    0,
    isHorizontal ? 0 : 1,
    [
      { offset: 0, color: hex },
      { offset: 0.68, color: hexToRgba(hex, isDark ? 0.9 : 0.88) },
      { offset: 1, color: hexToRgba(hex, isDark ? 0.55 : 0.52) },
    ],
  );
}

function buildAreaGradient(hex: string, isDark: boolean, stacked: boolean) {
  return new echarts.graphic.LinearGradient(0, 0, 0, 1, [
    { offset: 0, color: hexToRgba(hex, stacked ? 0.5 : isDark ? 0.42 : 0.36) },
    { offset: 0.78, color: hexToRgba(hex, stacked ? 0.2 : 0.12) },
    { offset: 1, color: hexToRgba(hex, 0.03) },
  ]);
}

export function buildEChartsOption(
  config: ChartConfig,
  data: ChartQueryResult,
  theme: 'light' | 'dark',
): EChartsOption {
  const isDark = theme === 'dark';
  const ws = getWorkspaceFormatting();
  const showGridlines = ws?.defaultShowGridlines ?? true;
  const showLabels = config.showLabels ?? ws?.defaultShowLabels ?? false;
  const smoothLine = config.smoothLine ?? ws?.defaultSmoothLine ?? true;
  const palette = getPaletteColors(config.colorPalette, theme);
  const textColor = isDark ? '#e2eaf6' : '#1b2434';
  const mutedText = isDark ? '#b8c6dc' : '#3a4659';
  const axisLineColor = isDark ? '#3a4b68' : '#b8c5d9';
  const splitLineColor = isDark ? 'rgba(148, 163, 184, 0.22)' : 'rgba(100, 116, 139, 0.24)';
  const tooltipBg = isDark ? 'rgba(15, 23, 38, 0.98)' : 'rgba(255, 255, 255, 0.98)';
  const tooltipBorder = isDark ? '#425577' : '#b8c5d9';
  const tooltipText = isDark ? '#ffffff' : '#0b111c';

  const baseTooltip = {
    backgroundColor: tooltipBg,
    borderColor: tooltipBorder,
    borderWidth: 1,
    borderRadius: 12,
    padding: [9, 13],
    textStyle: { color: tooltipText, fontSize: 12 },
    extraCssText: isDark
      ? 'box-shadow: 0 12px 30px rgba(0, 0, 0, 0.6); backdrop-filter: blur(8px);'
      : 'box-shadow: 0 10px 26px rgba(11, 17, 28, 0.14); backdrop-filter: blur(8px);',
    confine: true,
  };

  const fmtVal = (v: number | null | undefined) =>
    formatMetricValue(v, data.yNumberFormat, data.yCurrencySymbol, false);

  // 1. Pie / Donut
  if (config.chartType === 'pie' || config.chartType === 'donut') {
    const pieData = data.pieData ?? [];
    const isDonut = config.chartType === 'donut';
    return {
      color: palette,
      tooltip: {
        ...baseTooltip,
        trigger: 'item',
        formatter: (params: unknown) => {
          const p = params as { name: string; value: number; percent: number; marker: string };
          return `<div style="font-weight:600;margin-bottom:2px">${p.name}</div>${p.marker} ${fmtVal(p.value)} <span style="opacity:0.65">(${p.percent}%)</span>`;
        },
      },
      legend:
        config.showLegend !== false
          ? {
              type: 'scroll',
              bottom: 0,
              textStyle: { color: textColor, fontSize: 11 },
              itemWidth: 10,
              itemHeight: 10,
              icon: 'circle',
            }
          : undefined,
      series: [
        {
          type: 'pie',
          radius: isDonut ? ['48%', '75%'] : ['0%', '74%'],
          center: ['50%', config.showLegend !== false ? '44%' : '50%'],
          itemStyle: {
            borderRadius: isDonut ? 8 : 4,
            borderColor: isDark ? '#121824' : '#ffffff',
            borderWidth: 2.5,
          },
          label: {
            show: Boolean(showLabels),
            color: textColor,
            fontSize: 11,
            formatter: '{b}: {d}%',
          },
          emphasis: {
            scaleSize: 6,
            label: { show: true, fontWeight: 600, color: tooltipText },
          },
          data: pieData,
        },
      ],
    };
  }

  // 2. Histogram
  if (config.chartType === 'histogram') {
    const bins = data.histogramBins ?? [];
    const primaryHex = palette[0]!;
    return {
      color: palette,
      tooltip: {
        ...baseTooltip,
        trigger: 'axis',
        axisPointer: {
          type: 'shadow',
          shadowStyle: { color: hexToRgba(primaryHex, isDark ? 0.08 : 0.06) },
        },
        formatter: (params: unknown) => {
          const arr = Array.isArray(params) ? params : [params];
          const p = arr[0] as { name: string; value: number; marker: string } | undefined;
          if (!p) return '';
          return `<div style="font-weight:600;margin-bottom:2px">Range: ${p.name}</div>${p.marker} Count: <b>${Number(p.value).toLocaleString()}</b>`;
        },
      },
      grid: { left: 48, right: 20, top: 20, bottom: 48, containLabel: true },
      xAxis: {
        type: 'category',
        data: bins.map((b) => b.label),
        axisLine: { lineStyle: { color: axisLineColor } },
        axisTick: { show: false },
        axisLabel: { color: mutedText, fontSize: 11, rotate: bins.length > 8 ? 30 : 0 },
      },
      yAxis: {
        type: 'value',
        name: 'Count',
        nameTextStyle: { color: mutedText, fontSize: 11 },
        splitLine: { show: showGridlines, lineStyle: { color: splitLineColor, type: 'dashed' } },
        axisLabel: { color: mutedText, fontSize: 11 },
      },
      series: [
        {
          name: 'Frequency',
          type: 'bar',
          barCategoryGap: '12%',
          itemStyle: {
            color: buildBarGradient(primaryHex, false, isDark),
            borderRadius: [6, 6, 0, 0],
          },
          label: showLabels
            ? { show: true, position: 'top', color: textColor, fontSize: 10 }
            : undefined,
          data: bins.map((b) => b.count),
        },
      ],
    };
  }

  // 3. Scatter Plot
  if (config.chartType === 'scatter') {
    const points = data.scatterPoints ?? [];
    const seriesNames = data.scatterSeriesNames ?? ['Points'];
    const grouped = new Map<string, Array<[number, number, number | null]>>();
    for (const s of seriesNames) grouped.set(s, []);
    for (const p of points) {
      const key = p.series ?? 'Points';
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key)!.push([p.x, p.y, p.size ?? null]);
    }

    const sizes = points.map((p) => p.size).filter((v): v is number => typeof v === 'number');
    const minSize = sizes.length > 0 ? Math.min(...sizes) : 0;
    const maxSize = sizes.length > 0 ? Math.max(...sizes) : 0;

    const scatterSeries: SeriesOption[] = Array.from(grouped.entries()).map(([name, pts], idx) => {
      const hex = palette[idx % palette.length]!;
      return {
        name,
        type: 'scatter',
        symbolSize: (val: unknown) => {
          const tuple = val as [number, number, number | null];
          if (tuple[2] === null || maxSize === minSize) return 10;
          const norm = (tuple[2] - minSize) / (maxSize - minSize);
          return 8 + norm * 22;
        },
        itemStyle: {
          color: hexToRgba(hex, 0.84),
          borderColor: isDark ? '#121824' : '#ffffff',
          borderWidth: 1.5,
        },
        emphasis: { scale: 1.4 },
        data: pts,
      };
    });

    const scatterTrend =
      data.trendline && data.trendline.kind === 'scatter' && data.trendline.scatterLine
        ? data.trendline
        : null;
    if (scatterTrend && scatterTrend.scatterLine) {
      scatterSeries.push({
        name: `Trend (R²=${scatterTrend.rSquared.toFixed(2)})`,
        type: 'line',
        showSymbol: false,
        smooth: false,
        lineStyle: {
          color: isDark ? '#fbbf24' : '#d97706',
          width: 2.2,
          type: 'dashed',
        },
        itemStyle: { color: isDark ? '#fbbf24' : '#d97706' },
        data: scatterTrend.scatterLine,
        z: 10,
      });
    }

    const scatterLegendCount = seriesNames.length + (scatterTrend ? 1 : 0);

    return {
      color: palette,
      tooltip: {
        ...baseTooltip,
        trigger: 'item',
        formatter: (params: unknown) => {
          const p = params as {
            seriesName: string;
            seriesType?: string;
            value: [number, number, number | null];
            marker: string;
          };
          if (p.seriesType === 'line' && scatterTrend) {
            return `${p.marker} <b>${p.seriesName}</b><br/>${scatterTrend.equation}<br/>R²: <b>${scatterTrend.rSquared.toFixed(4)}</b>`;
          }
          const [x, y, sz] = p.value;
          const sizeLine =
            sz !== null && sz !== undefined && config.sizeColumn
              ? `<br/>${config.sizeColumn}: <b>${sz.toLocaleString()}</b>`
              : '';
          return `${p.marker} <b>${p.seriesName}</b><br/>${config.xColumn ?? 'X'}: <b>${x.toLocaleString()}</b><br/>${config.yColumn ?? 'Y'}: <b>${fmtVal(y)}</b>${sizeLine}`;
        },
      },
      legend:
        config.showLegend !== false && scatterLegendCount > 1
          ? {
              type: 'scroll',
              bottom: 0,
              icon: 'circle',
              itemWidth: 9,
              itemHeight: 9,
              textStyle: { color: textColor, fontSize: 11 },
            }
          : undefined,
      grid: {
        left: 52,
        right: 24,
        top: 24,
        bottom: scatterLegendCount > 1 ? 52 : 42,
        containLabel: true,
      },
      xAxis: {
        type: 'value',
        name: config.xColumn ?? '',
        nameLocation: 'middle',
        nameGap: 26,
        nameTextStyle: { color: mutedText, fontSize: 11 },
        scale: true,
        axisLine: { lineStyle: { color: axisLineColor } },
        splitLine: { lineStyle: { color: splitLineColor, type: 'dashed' } },
        axisLabel: { color: mutedText, fontSize: 11 },
      },
      yAxis: {
        type: 'value',
        name: config.yColumn ?? '',
        nameTextStyle: { color: mutedText, fontSize: 11 },
        scale: true,
        axisLine: { lineStyle: { color: axisLineColor } },
        splitLine: { lineStyle: { color: splitLineColor, type: 'dashed' } },
        axisLabel: {
          color: mutedText,
          fontSize: 11,
          formatter: (val: number) => formatAxisTick(val, data.yNumberFormat, data.yCurrencySymbol),
        },
      },
      series: scatterSeries,
    };
  }

  // 4. Heatmap
  if (config.chartType === 'heatmap') {
    const xCats = data.heatmapX ?? [];
    const yCats = data.heatmapY ?? [];
    const cells = data.heatmapCells ?? [];
    const xIndex = new Map(xCats.map((v, i) => [v, i]));
    const yIndex = new Map(yCats.map((v, i) => [v, i]));
    const values = cells.map((c) => c.value);
    const minVal = values.length > 0 ? Math.min(...values) : 0;
    const maxVal = values.length > 0 ? Math.max(...values) : 1;

    const heatData = cells
      .filter((c) => xIndex.has(c.x) && yIndex.has(c.y))
      .map((c) => [xIndex.get(c.x)!, yIndex.get(c.y)!, c.value]);

    return {
      tooltip: {
        ...baseTooltip,
        position: 'top',
        formatter: (params: unknown) => {
          const p = params as { value: [number, number, number] };
          const [xi, yi, val] = p.value;
          return `<div style="font-weight:600">${xCats[xi] ?? ''} × ${yCats[yi] ?? ''}</div>Value: <b>${fmtVal(val)}</b>`;
        },
      },
      grid: { left: 72, right: 24, top: 16, bottom: 56, containLabel: true },
      xAxis: {
        type: 'category',
        data: xCats,
        splitArea: { show: true },
        axisLabel: { color: mutedText, fontSize: 11, rotate: xCats.length > 6 ? 28 : 0 },
        axisLine: { lineStyle: { color: axisLineColor } },
      },
      yAxis: {
        type: 'category',
        data: yCats,
        splitArea: { show: true },
        axisLabel: { color: mutedText, fontSize: 11 },
        axisLine: { lineStyle: { color: axisLineColor } },
      },
      visualMap: {
        min: minVal,
        max: maxVal === minVal ? minVal + 1 : maxVal,
        calculable: true,
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        itemWidth: 12,
        itemHeight: 110,
        textStyle: { color: mutedText, fontSize: 10 },
        inRange: {
          color: isDark
            ? ['#141d2e', '#173885', '#1f5bf5', '#5592ff', '#bed6ff']
            : ['#eef4ff', '#bed6ff', '#5592ff', '#1f5bf5', '#1337a6'],
        },
      },
      series: [
        {
          type: 'heatmap',
          data: heatData,
          itemStyle: { borderRadius: 4, borderColor: isDark ? '#121824' : '#ffffff', borderWidth: 2 },
          label: {
            show: xCats.length <= 10 && yCats.length <= 10,
            fontSize: 10,
            color: isDark ? '#f8fafc' : '#111827',
            formatter: (params: unknown) => {
              const p = params as { value: [number, number, number] };
              return formatAxisTick(p.value[2], data.yNumberFormat, data.yCurrencySymbol);
            },
          },
          emphasis: {
            itemStyle: { shadowBlur: 10, shadowColor: 'rgba(31, 91, 245, 0.25)' },
          },
        },
      ],
    };
  }

  // 4b. Funnel Chart
  if (config.chartType === 'funnel') {
    const steps = data.funnelSteps ?? [];
    const stepByName = new Map(steps.map((s) => [s.stage, s]));
    return {
      color: palette,
      tooltip: {
        ...baseTooltip,
        trigger: 'item',
        formatter: (params: unknown) => {
          const p = params as { name: string; value: number; marker: string };
          const step = stepByName.get(p.name);
          if (!step) return `${p.marker} <b>${p.name}</b>: ${fmtVal(p.value)}`;
          return [
            `<div style="font-weight:600;margin-bottom:3px">${p.marker} ${step.stage}</div>`,
            `Value: <b>${fmtVal(step.value)}</b>`,
            `Step Conversion: <b>${step.conversionFromPrevPct.toFixed(1)}%</b>`,
            `Overall Conversion: <b>${step.conversionFromFirstPct.toFixed(1)}%</b>`,
            step.dropOffPct > 0
              ? `Drop-off: <b style="color:${isDark ? '#fb7185' : '#e11d48'}">-${step.dropOffPct.toFixed(1)}%</b>`
              : '',
          ]
            .filter(Boolean)
            .join('<br/>');
        },
      },
      legend:
        config.showLegend !== false
          ? {
              type: 'scroll',
              bottom: 0,
              icon: 'circle',
              itemWidth: 9,
              itemHeight: 9,
              textStyle: { color: textColor, fontSize: 11 },
            }
          : undefined,
      series: [
        {
          name: config.title || 'Funnel',
          type: 'funnel',
          sort: 'none',
          left: '10%',
          right: '10%',
          top: 14,
          bottom: config.showLegend !== false ? 38 : 16,
          minSize: '14%',
          maxSize: '92%',
          gap: 3,
          itemStyle: {
            borderColor: isDark ? '#121824' : '#ffffff',
            borderWidth: 2,
            borderRadius: 4,
          },
          label: {
            show: true,
            position: 'inside',
            color: '#ffffff',
            fontSize: 11,
            fontWeight: 600,
            formatter: (params: unknown) => {
              const p = params as { name: string; value: number };
              const step = stepByName.get(p.name);
              const pct = step ? ` (${step.conversionFromFirstPct.toFixed(0)}%)` : '';
              return `${p.name}: ${formatAxisTick(p.value, data.yNumberFormat, data.yCurrencySymbol)}${pct}`;
            },
          },
          emphasis: {
            label: { fontSize: 12 },
          },
          data: steps.map((s) => ({ name: s.stage, value: s.value })),
        },
      ],
    };
  }

  // 4c. Cohort Retention Heatmap
  if (config.chartType === 'cohort') {
    const cohortData = data.cohortData;
    const rows = cohortData?.cohorts ?? [];
    const maxPeriod = cohortData?.maxPeriod ?? 0;
    const unitPrefix =
      cohortData?.periodUnit === 'day' ? 'D' : cohortData?.periodUnit === 'week' ? 'W' : 'M';
    const xLabels = Array.from({ length: maxPeriod + 1 }, (_, i) =>
      i === 0 ? `${unitPrefix}0` : `+${i}`,
    );
    const yLabels = rows.map((r) => `${r.cohort} (n=${r.size.toLocaleString()})`);

    const cells: Array<[number, number, number]> = [];
    rows.forEach((row, yi) => {
      row.retentionPct.forEach((pct, xi) => {
        if (pct !== null && Number.isFinite(pct)) {
          cells.push([xi, yi, pct]);
        }
      });
    });

    return {
      tooltip: {
        ...baseTooltip,
        position: 'top',
        formatter: (params: unknown) => {
          const p = params as { value: [number, number, number] };
          const [xi, yi, pct] = p.value;
          const row = rows[yi];
          if (!row) return '';
          const cnt = row.retentionCounts[xi] ?? 0;
          return [
            `<div style="font-weight:600;margin-bottom:2px">Cohort ${row.cohort} · Period ${xLabels[xi]}</div>`,
            `Retention: <b>${pct.toFixed(1)}%</b>`,
            `Active: <b>${cnt.toLocaleString()}</b> / ${row.size.toLocaleString()}`,
          ].join('<br/>');
        },
      },
      grid: { left: 108, right: 20, top: 14, bottom: 50, containLabel: true },
      xAxis: {
        type: 'category',
        data: xLabels,
        position: 'top',
        splitArea: { show: true },
        axisLabel: { color: mutedText, fontSize: 11 },
        axisLine: { lineStyle: { color: axisLineColor } },
      },
      yAxis: {
        type: 'category',
        data: yLabels,
        inverse: true,
        splitArea: { show: true },
        axisLabel: { color: mutedText, fontSize: 10 },
        axisLine: { lineStyle: { color: axisLineColor } },
      },
      visualMap: {
        min: 0,
        max: 100,
        calculable: false,
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        itemWidth: 10,
        itemHeight: 110,
        text: ['100%', '0%'],
        textStyle: { color: mutedText, fontSize: 10 },
        inRange: {
          color: isDark
            ? ['#141d2e', '#173885', '#1f5bf5', '#38bdf8', '#26d973']
            : ['#eff6ff', '#bfdbfe', '#60a5fa', '#2563eb', '#0d9445'],
        },
      },
      series: [
        {
          type: 'heatmap',
          data: cells,
          itemStyle: {
            borderRadius: 4,
            borderColor: isDark ? '#121824' : '#ffffff',
            borderWidth: 2,
          },
          label: {
            show: xLabels.length <= 13 && rows.length <= 16,
            fontSize: 10,
            color: isDark ? '#f8fafc' : '#0f172a',
            formatter: (params: unknown) => {
              const p = params as { value: [number, number, number] };
              return `${Math.round(p.value[2])}%`;
            },
          },
          emphasis: {
            itemStyle: { shadowBlur: 8, shadowColor: 'rgba(20, 73, 214, 0.25)' },
          },
        },
      ],
    };
  }

  // 5. Bar, Horizontal Bar, Stacked Bar, Line, Area, Stacked Area
  const baseCategories = data.categories ?? [];
  const rawSeries = data.series ?? [];
  const isHorizontal = config.chartType === 'horizontal_bar';
  const isStacked = config.chartType === 'stacked_bar' || config.chartType === 'stacked_area';
  const isLineFamily =
    config.chartType === 'line' ||
    config.chartType === 'area' ||
    config.chartType === 'stacked_area';
  const isArea = config.chartType === 'area' || config.chartType === 'stacked_area';

  const forecastOv =
    !isHorizontal &&
    !isStacked &&
    (config.chartType === 'line' || config.chartType === 'area') &&
    data.forecastOverlay &&
    data.forecastOverlay.periods.length > 0
      ? data.forecastOverlay
      : null;
  const forecastPadLen = forecastOv ? forecastOv.periods.length : 0;
  const categories = forecastOv
    ? [...baseCategories, ...forecastOv.periods]
    : baseCategories;
  const catTrend =
    !isHorizontal && data.trendline && data.trendline.kind === 'category' && data.trendline.values
      ? data.trendline
      : null;
  const anomalyMarkers = !isHorizontal && data.anomalies && data.anomalies.length > 0 ? data.anomalies : [];

  const needZoom = !isHorizontal && categories.length > 22;

  const echartsSeries: SeriesOption[] = rawSeries.map((s, idx) => {
    const hex = palette[idx % palette.length]!;
    const paddedValues =
      forecastPadLen > 0 ? [...s.values, ...new Array<null>(forecastPadLen).fill(null)] : s.values;

    const markPointOpt =
      idx === 0 && anomalyMarkers.length > 0
        ? {
            symbol: 'pin',
            symbolSize: 34,
            label: { show: false },
            data: anomalyMarkers.map((a) => ({
              name: `${a.direction === 'spike' ? 'Spike' : 'Drop'} (Z=${a.zScore ?? 'IQR'})`,
              coord: [a.index, a.value],
              value: a.value,
              itemStyle: {
                color: a.severity === 'high' ? '#e11d48' : '#f59e0b',
              },
            })),
          }
        : undefined;

    if (isLineFamily) {
      return {
        name: s.name,
        type: 'line',
        smooth: smoothLine ? 0.35 : false,
        stack: isStacked ? 'total' : undefined,
        showSymbol: categories.length <= 24,
        symbol: 'circle',
        symbolSize: 7,
        itemStyle: {
          color: hex,
          borderColor: isDark ? '#121824' : '#ffffff',
          borderWidth: 2,
        },
        lineStyle: { width: 2.5, color: hex },
        areaStyle: isArea
          ? {
              color: buildAreaGradient(hex, isDark, isStacked),
            }
          : undefined,
        label: showLabels
          ? {
              show: true,
              position: 'top',
              fontSize: 10,
              color: textColor,
              formatter: (p: unknown) => {
                const v = (p as { value: number }).value;
                return formatAxisTick(v, data.yNumberFormat, data.yCurrencySymbol);
              },
            }
          : undefined,
        markPoint: markPointOpt,
        data: paddedValues,
      };
    }

    return {
      name: s.name,
      type: 'bar',
      stack: isStacked ? 'total' : undefined,
      barMaxWidth: 46,
      itemStyle: {
        color: isStacked ? hex : buildBarGradient(hex, isHorizontal, isDark),
        borderRadius: isStacked
          ? 0
          : isHorizontal
            ? [0, 7, 7, 0]
            : [7, 7, 0, 0],
      },
      emphasis: {
        itemStyle: {
          color: hex,
          shadowBlur: 14,
          shadowColor: hexToRgba(hex, 0.25),
        },
      },
      label: showLabels
        ? {
            show: true,
            position: isHorizontal ? 'right' : 'top',
            fontSize: 10,
            color: textColor,
            formatter: (p: unknown) => {
              const v = (p as { value: number }).value;
              return formatAxisTick(v, data.yNumberFormat, data.yCurrencySymbol);
            },
          }
        : undefined,
      markPoint: markPointOpt,
      data: paddedValues,
    };
  });

  // Optional OLS linear trendline overlay
  if (catTrend && catTrend.values) {
    const trendData =
      forecastPadLen > 0
        ? [...catTrend.values, ...new Array<null>(forecastPadLen).fill(null)]
        : catTrend.values;
    echartsSeries.push({
      name: `Trend (R²=${catTrend.rSquared.toFixed(2)})`,
      type: 'line',
      showSymbol: false,
      smooth: false,
      lineStyle: {
        color: isDark ? '#fbbf24' : '#d97706',
        width: 2,
        type: 'dashed',
      },
      itemStyle: { color: isDark ? '#fbbf24' : '#d97706' },
      data: trendData,
      z: 8,
    });
  }

  // Optional Forecast Horizon + 95%/80% confidence band overlays
  const hiddenBandNames = new Set(['_fc_95_base', '_fc_95_span', '_fc_80_base', '_fc_80_span']);
  if (forecastOv && rawSeries.length > 0) {
    const histLen = baseCategories.length;
    const lastHistVal = rawSeries[0]!.values[histLen - 1] ?? null;
    const prefixNulls = new Array<null>(Math.max(0, histLen - 1)).fill(null);

    const lower95 = [...new Array<null>(histLen).fill(null), ...forecastOv.lower95];
    const span95 = [
      ...new Array<null>(histLen).fill(null),
      ...forecastOv.upper95.map((u, i) => Number((u - forecastOv.lower95[i]!).toFixed(4))),
    ];
    const lower80 = [...new Array<null>(histLen).fill(null), ...forecastOv.lower80];
    const span80 = [
      ...new Array<null>(histLen).fill(null),
      ...forecastOv.upper80.map((u, i) => Number((u - forecastOv.lower80[i]!).toFixed(4))),
    ];
    const forecastLine = [...prefixNulls, lastHistVal, ...forecastOv.values];

    echartsSeries.push(
      {
        name: '_fc_95_base',
        type: 'line',
        stack: 'fc95',
        symbol: 'none',
        silent: true,
        lineStyle: { opacity: 0 },
        data: lower95,
      },
      {
        name: '_fc_95_span',
        type: 'line',
        stack: 'fc95',
        symbol: 'none',
        silent: true,
        lineStyle: { opacity: 0 },
        areaStyle: { color: isDark ? 'rgba(99, 102, 241, 0.14)' : 'rgba(79, 70, 229, 0.12)' },
        data: span95,
      },
      {
        name: '_fc_80_base',
        type: 'line',
        stack: 'fc80',
        symbol: 'none',
        silent: true,
        lineStyle: { opacity: 0 },
        data: lower80,
      },
      {
        name: '_fc_80_span',
        type: 'line',
        stack: 'fc80',
        symbol: 'none',
        silent: true,
        lineStyle: { opacity: 0 },
        areaStyle: { color: isDark ? 'rgba(99, 102, 241, 0.24)' : 'rgba(79, 70, 229, 0.22)' },
        data: span80,
      },
      {
        name: 'Forecast',
        type: 'line',
        smooth: smoothLine ? 0.3 : false,
        symbol: 'circle',
        symbolSize: 6,
        itemStyle: { color: '#10b981', borderColor: isDark ? '#121824' : '#ffffff', borderWidth: 1.5 },
        lineStyle: { width: 2.5, type: 'dashed', color: '#10b981' },
        data: forecastLine,
        z: 9,
      },
    );
  }

  const visibleLegendNames = echartsSeries
    .map((s) => String(s.name ?? ''))
    .filter((n) => n && !hiddenBandNames.has(n));
  const showLegend = config.showLegend !== false && visibleLegendNames.length > 1;

  const categoryAxis = {
    type: 'category' as const,
    data: categories,
    boundaryGap: !isLineFamily,
    axisLine: { lineStyle: { color: axisLineColor } },
    axisTick: { show: false },
    axisLabel: {
      color: mutedText,
      fontSize: 11,
      width: isHorizontal ? 110 : 88,
      overflow: 'truncate' as const,
      rotate: !isHorizontal && categories.length > 9 ? 28 : 0,
    },
  };

  const valueAxis = {
    type: 'value' as const,
    splitLine: { show: showGridlines, lineStyle: { color: splitLineColor, type: 'dashed' as const } },
    axisLabel: {
      color: mutedText,
      fontSize: 11,
      formatter: (val: number) => formatAxisTick(val, data.yNumberFormat, data.yCurrencySymbol),
    },
  };

  return {
    color: palette,
    tooltip: {
      ...baseTooltip,
      trigger: 'axis',
      axisPointer: isLineFamily
        ? {
            type: 'line',
            lineStyle: { color: hexToRgba(palette[0]!, 0.35), width: 1.5, type: 'dashed' },
          }
        : {
            type: 'shadow',
            shadowStyle: { color: hexToRgba(palette[0]!, isDark ? 0.08 : 0.05) },
          },
      formatter: (params: unknown) => {
        const list = (Array.isArray(params) ? params : [params]).filter((item) => {
          const name = (item as { seriesName?: string }).seriesName ?? '';
          return !hiddenBandNames.has(name);
        });
        if (list.length === 0) return '';
        const first = list[0] as { axisValueLabel?: string; dataIndex?: number };
        const header = first.axisValueLabel ?? '';
        const idx = first.dataIndex ?? -1;
        const lines = list
          .filter((item) => {
            const v = (item as { value?: number | null }).value;
            return v !== null && v !== undefined;
          })
          .map((item) => {
            const p = item as { marker: string; seriesName: string; value: number | null };
            return `${p.marker} ${p.seriesName}: <b>${fmtVal(p.value)}</b>`;
          });
        if (forecastOv && idx >= baseCategories.length) {
          const fIdx = idx - baseCategories.length;
          const lo95 = forecastOv.lower95[fIdx];
          const hi95 = forecastOv.upper95[fIdx];
          if (lo95 !== undefined && hi95 !== undefined) {
            lines.push(`<span style="opacity:0.75">95% CI: ${fmtVal(lo95)} – ${fmtVal(hi95)}</span>`);
          }
        }
        const matchedAnom = anomalyMarkers.find((a) => a.index === idx);
        if (matchedAnom) {
          lines.push(
            `<span style="color:#f43f5e;font-weight:600">⚠ Anomaly (${matchedAnom.direction}, Z=${matchedAnom.zScore ?? 'IQR'})</span>`,
          );
        }
        return `<div style="font-weight:600;margin-bottom:4px">${header}</div>${lines.join('<br/>')}`;
      },
    },
    legend: showLegend
      ? {
          type: 'scroll',
          bottom: needZoom ? 28 : 0,
          icon: 'circle',
          itemWidth: 9,
          itemHeight: 9,
          data: visibleLegendNames,
          textStyle: { color: textColor, fontSize: 11 },
        }
      : undefined,
    dataZoom: needZoom
      ? [
          {
            type: 'slider',
            height: 16,
            bottom: 4,
            borderColor: axisLineColor,
            textStyle: { color: mutedText, fontSize: 10 },
          },
        ]
      : undefined,
    grid: {
      left: isHorizontal ? 16 : 20,
      right: 20,
      top: 18,
      bottom: (showLegend ? 32 : 12) + (needZoom ? 28 : 0),
      containLabel: true,
    },
    xAxis: isHorizontal ? valueAxis : categoryAxis,
    yAxis: isHorizontal ? { ...categoryAxis, inverse: true } : valueAxis,
    series: echartsSeries,
  };
}
