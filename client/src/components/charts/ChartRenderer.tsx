import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import * as echarts from 'echarts';
import { AlertCircle, BarChart3, Loader2 } from 'lucide-react';
import type { ChartConfig, ChartQueryResult } from '@prism/shared';
import { buildEChartsOption } from './chartOptionBuilder';
import { KpiCard } from './KpiCard';
import { DataTableWidget } from './DataTableWidget';

export interface ChartRendererHandle {
  exportPng: (fileName?: string) => void;
  exportSvg: (fileName?: string) => void;
}

interface ChartRendererProps {
  config: ChartConfig;
  data: ChartQueryResult | null;
  loading?: boolean;
  error?: string | null;
  theme: 'light' | 'dark';
  onTablePageChange?: (page: number) => void;
}

function hasRenderableChartData(data: ChartQueryResult): boolean {
  if (data.chartType === 'kpi') return Boolean(data.kpi);
  if (data.chartType === 'table') return Boolean(data.table && data.table.rows.length > 0);
  if (data.chartType === 'pie' || data.chartType === 'donut') {
    return (data.pieData?.length ?? 0) > 0;
  }
  if (data.chartType === 'scatter') return (data.scatterPoints?.length ?? 0) > 0;
  if (data.chartType === 'histogram') return (data.histogramBins?.length ?? 0) > 0;
  if (data.chartType === 'heatmap') return (data.heatmapCells?.length ?? 0) > 0;
  if (data.chartType === 'funnel') return (data.funnelSteps?.length ?? 0) > 0;
  if (data.chartType === 'cohort') return (data.cohortData?.cohorts.length ?? 0) > 0;
  return (data.categories?.length ?? 0) > 0 && (data.series?.length ?? 0) > 0;
}

export const ChartRenderer = forwardRef<ChartRendererHandle, ChartRendererProps>(
  function ChartRenderer({ config, data, loading, error, theme, onTablePageChange }, ref) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const chartInstanceRef = useRef<echarts.ECharts | null>(null);

    const isEChartsType = config.chartType !== 'kpi' && config.chartType !== 'table';
    const hasData = data ? hasRenderableChartData(data) : false;

    useImperativeHandle(
      ref,
      () => ({
        exportPng(fileName?: string) {
          const instance = chartInstanceRef.current;
          if (!instance) return;
          const url = instance.getDataURL({
            type: 'png',
            pixelRatio: 2,
            backgroundColor: theme === 'dark' ? '#121824' : '#ffffff',
          });
          const a = document.createElement('a');
          a.href = url;
          const safeName = (fileName || config.title || 'chart')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '');
          a.download = `${safeName || 'chart'}.png`;
          a.click();
        },
        exportSvg(fileName?: string) {
          if (!data || !isEChartsType) return;
          const width = containerRef.current?.clientWidth || 720;
          const height = containerRef.current?.clientHeight || 420;
          const tmp = document.createElement('div');
          tmp.style.width = `${width}px`;
          tmp.style.height = `${height}px`;
          const svgChart = echarts.init(tmp, undefined, { renderer: 'svg', width, height });
          try {
            const option = buildEChartsOption(config, data, theme);
            svgChart.setOption({ ...option, animation: false });
            const svgStr = svgChart.renderToSVGString();
            const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            const safeName = (fileName || config.title || 'chart')
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '-')
              .replace(/^-|-$/g, '');
            a.download = `${safeName || 'chart'}.svg`;
            a.click();
            URL.revokeObjectURL(url);
          } finally {
            svgChart.dispose();
          }
        },
      }),
      [config, data, isEChartsType, theme],
    );

    useEffect(() => {
      const el = containerRef.current;
      if (!isEChartsType || !el || !data || !hasData) {
        if (chartInstanceRef.current) {
          chartInstanceRef.current.dispose();
          chartInstanceRef.current = null;
        }
        return;
      }

      if (!chartInstanceRef.current) {
        chartInstanceRef.current = echarts.init(el, undefined, { renderer: 'canvas' });
      }
      const instance = chartInstanceRef.current;
      const option = buildEChartsOption(config, data, theme);
      instance.setOption(option, { notMerge: true });

      const observer = new ResizeObserver(() => {
        if (chartInstanceRef.current && !chartInstanceRef.current.isDisposed()) {
          chartInstanceRef.current.resize();
        }
      });
      observer.observe(el);

      return () => {
        observer.disconnect();
      };
    }, [config, data, hasData, isEChartsType, theme]);

    useEffect(() => {
      return () => {
        if (chartInstanceRef.current) {
          chartInstanceRef.current.dispose();
          chartInstanceRef.current = null;
        }
      };
    }, []);

    if (loading && !data) {
      return (
        <div className="flex h-full min-h-[120px] items-center justify-center gap-2 text-xs text-slate-400">
          <Loader2 className="h-4 w-4 animate-spin text-indigo-500" />
          <span>Rendering visualization...</span>
        </div>
      );
    }

    if (error) {
      return (
        <div className="flex h-full min-h-[120px] flex-col items-center justify-center gap-1.5 px-4 text-center text-xs text-rose-600 dark:text-rose-400">
          <AlertCircle className="h-5 w-5" />
          <span>{error}</span>
        </div>
      );
    }

    if (!data || !hasData) {
      return (
        <div className="flex h-full min-h-[120px] flex-col items-center justify-center gap-1.5 px-4 text-center text-xs text-slate-400">
          <BarChart3 className="h-5 w-5 opacity-60" />
          <span>No matching data for the current configuration or filters.</span>
        </div>
      );
    }

    if (config.chartType === 'kpi' && data.kpi) {
      return <KpiCard config={config} kpi={data.kpi} theme={theme} />;
    }

    if (config.chartType === 'table' && data.table) {
      return <DataTableWidget table={data.table} onPageChange={onTablePageChange} />;
    }

    return (
      <div className="relative h-full w-full min-h-[180px]">
        <div ref={containerRef} className="h-full w-full" />
        {loading && (
          <div className="pointer-events-none absolute top-2 right-2 rounded-full bg-white/80 p-1 shadow-xs dark:bg-slate-900/80">
            <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />
          </div>
        )}
        {data.scatterTruncated && (
          <div className="pointer-events-none absolute bottom-1 right-2 rounded bg-slate-900/75 px-1.5 py-0.5 text-[10px] text-white">
            Showing first 2,000 points
          </div>
        )}
      </div>
    );
  },
);
