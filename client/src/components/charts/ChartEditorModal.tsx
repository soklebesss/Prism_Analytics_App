import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  Loader2,
  Pin,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AggregationType,
  ChartConfig,
  ChartQueryResult,
  ChartType,
  ColorPaletteId,
  ColumnProfile,
  DashboardSummary,
  DatasetDetail,
  DatasetMetric,
  DateGranularity,
  FilterCondition,
  FilterOperator,
  KpiComparisonPeriod,
  WindowTransformType,
} from '@prism/shared';
import { api } from '../../api/client';
import { ChartRenderer, type ChartRendererHandle } from './ChartRenderer';
import { CHART_TYPE_META, COLOR_PALETTES, PALETTE_LABELS, getPaletteColors } from './formatters';

interface ChartEditorModalProps {
  open: boolean;
  dataset: DatasetDetail;
  initialConfig?: ChartConfig;
  dashboards: DashboardSummary[];
  mode: 'pin' | 'edit-widget';
  targetDashboardId?: string;
  theme: 'light' | 'dark';
  onClose: () => void;
  onSaveWidget?: (payload: {
    datasetId: string;
    title: string;
    subtitle?: string;
    config: ChartConfig;
    dashboardId?: string;
    newDashboardName?: string;
  }) => Promise<void>;
}

function buildDefaultConfigForType(
  nextType: ChartType,
  prev: ChartConfig,
  columns: ColumnProfile[],
): ChartConfig {
  const numCols = columns.filter((c) => c.type === 'number' && !c.isLikelyId);
  const allNums = numCols.length > 0 ? numCols : columns.filter((c) => c.type === 'number');
  const dateCols = columns.filter((c) => c.type === 'date');
  const catCols = columns.filter((c) => c.type === 'category' || c.type === 'boolean');
  const fallbackCol = columns[0]?.name;

  const base: ChartConfig = { ...prev, chartType: nextType };

  if (nextType === 'kpi') {
    return {
      ...base,
      yColumn: base.yColumn && allNums.some((c) => c.name === base.yColumn)
        ? base.yColumn
        : allNums[0]?.name,
      aggregation: allNums[0] ? (base.aggregation || 'sum') : 'count',
      kpiSparklineDateColumn: base.kpiSparklineDateColumn ?? dateCols[0]?.name,
    };
  }

  if (nextType === 'table') {
    return base;
  }

  if (nextType === 'histogram') {
    const xCol =
      base.xColumn && allNums.some((c) => c.name === base.xColumn)
        ? base.xColumn
        : (allNums[0]?.name ?? fallbackCol);
    return {
      ...base,
      xColumn: xCol,
      aggregation: 'count',
      binCount: base.binCount ?? 12,
    };
  }

  if (nextType === 'scatter') {
    const xCol =
      base.xColumn && allNums.some((c) => c.name === base.xColumn)
        ? base.xColumn
        : allNums[0]?.name;
    const yCol =
      base.yColumn && allNums.some((c) => c.name === base.yColumn) && base.yColumn !== xCol
        ? base.yColumn
        : (allNums.find((c) => c.name !== xCol)?.name ?? allNums[0]?.name);
    return {
      ...base,
      xColumn: xCol,
      yColumn: yCol,
      seriesColumn:
        base.seriesColumn && catCols.some((c) => c.name === base.seriesColumn)
          ? base.seriesColumn
          : undefined,
    };
  }

  if (nextType === 'heatmap') {
    const xCol =
      base.xColumn && (catCols.some((c) => c.name === base.xColumn) || dateCols.some((c) => c.name === base.xColumn))
        ? base.xColumn
        : (catCols[0]?.name ?? dateCols[0]?.name ?? fallbackCol);
    const yCol =
      base.yColumn && catCols.some((c) => c.name === base.yColumn) && base.yColumn !== xCol
        ? base.yColumn
        : (catCols.find((c) => c.name !== xCol)?.name ?? columns[1]?.name ?? fallbackCol);
    return {
      ...base,
      xColumn: xCol,
      yColumn: yCol,
      sizeColumn: base.sizeColumn ?? allNums[0]?.name,
      aggregation: allNums[0] ? (base.aggregation || 'sum') : 'count',
    };
  }

  if (nextType === 'funnel') {
    const xCol =
      base.xColumn && catCols.some((c) => c.name === base.xColumn)
        ? base.xColumn
        : (catCols[0]?.name ?? fallbackCol);
    const yCol =
      base.yColumn && allNums.some((c) => c.name === base.yColumn)
        ? base.yColumn
        : allNums[0]?.name;
    return {
      ...base,
      xColumn: xCol,
      yColumn: yCol,
      aggregation: yCol ? (base.aggregation || 'sum') : 'count',
    };
  }

  if (nextType === 'cohort') {
    const xCol =
      base.xColumn && dateCols.some((c) => c.name === base.xColumn)
        ? base.xColumn
        : (dateCols[0]?.name ?? fallbackCol);
    const entityCandidate =
      columns.find((c) => c.isLikelyId && c.name !== xCol) ??
      columns.find((c) => (c.type === 'category' || c.type === 'text') && c.name !== xCol) ??
      columns.find((c) => c.name !== xCol);
    return {
      ...base,
      xColumn: xCol,
      cohortEntityColumn: base.cohortEntityColumn ?? entityCandidate?.name,
      dateGranularity:
        base.dateGranularity === 'day' || base.dateGranularity === 'week'
          ? base.dateGranularity
          : 'month',
      cohortMaxPeriods: base.cohortMaxPeriods ?? 12,
    };
  }

  // Bar, Line, Area, Pie, Donut
  const preferDate = nextType === 'line' || nextType === 'area' || nextType === 'stacked_area';
  const xCol =
    base.xColumn && columns.some((c) => c.name === base.xColumn)
      ? base.xColumn
      : preferDate
        ? (dateCols[0]?.name ?? catCols[0]?.name ?? fallbackCol)
        : (catCols[0]?.name ?? dateCols[0]?.name ?? fallbackCol);
  const yCol =
    base.yColumn && allNums.some((c) => c.name === base.yColumn)
      ? base.yColumn
      : allNums[0]?.name;
  const xProfile = columns.find((c) => c.name === xCol);

  return {
    ...base,
    xColumn: xCol,
    yColumn: yCol,
    aggregation: yCol ? (base.aggregation || 'sum') : 'count',
    dateGranularity: xProfile?.type === 'date' ? (base.dateGranularity ?? xProfile.dateGranularity ?? 'month') : undefined,
    sortBy: xProfile?.type === 'date' ? 'x_asc' : (base.sortBy ?? 'y_desc'),
  };
}

export function ChartEditorModal({
  open,
  dataset,
  initialConfig,
  dashboards,
  mode,
  targetDashboardId,
  theme,
  onClose,
  onSaveWidget,
}: ChartEditorModalProps) {
  const rendererRef = useRef<ChartRendererHandle | null>(null);

  const defaultConfig = useMemo<ChartConfig>(() => {
    if (initialConfig) return { ...initialConfig, filters: [...(initialConfig.filters ?? [])] };
    const firstNonKpi = dataset.suggestions.find((s) => s.config.chartType !== 'kpi');
    if (firstNonKpi) return { ...firstNonKpi.config };
    return buildDefaultConfigForType(
      'bar',
      {
        chartType: 'bar',
        title: `${dataset.name} Chart`,
        aggregation: 'count',
        colorPalette: 'indigo',
      },
      dataset.columns,
    );
  }, [dataset, initialConfig]);

  const [config, setConfig] = useState<ChartConfig>(defaultConfig);
  const [metrics, setMetrics] = useState<DatasetMetric[]>([]);
  const [previewData, setPreviewData] = useState<ChartQueryResult | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [tablePage, setTablePage] = useState(1);

  const [selectedDashId, setSelectedDashId] = useState<string>(
    targetDashboardId || dashboards[0]?.id || '__new__',
  );
  const [newDashName, setNewDashName] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setConfig(defaultConfig);
      setTablePage(1);
      setSelectedDashId(targetDashboardId || dashboards[0]?.id || '__new__');
      setNewDashName('');
      void api
        .listDatasetMetrics(dataset.id)
        .then(setMetrics)
        .catch(() => setMetrics([]));
    }
  }, [open, defaultConfig, targetDashboardId, dashboards, dataset.id]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoadingPreview(true);
      setPreviewError(null);
      try {
        const res = await api.queryDataset(dataset.id, {
          config,
          page: tablePage,
          pageSize: 15,
        });
        if (!cancelled) setPreviewData(res);
      } catch (err) {
        if (!cancelled) {
          setPreviewError(err instanceof Error ? err.message : 'Query error');
        }
      } finally {
        if (!cancelled) setLoadingPreview(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, dataset.id, config, tablePage]);

  if (!open) return null;

  const numericCols = dataset.columns.filter((c) => c.type === 'number');
  const dateCols = dataset.columns.filter((c) => c.type === 'date');
  const xProfile = dataset.columns.find((c) => c.name === config.xColumn);

  const updateConfig = (patch: Partial<ChartConfig>) => {
    setConfig((prev) => ({ ...prev, ...patch }));
  };

  const handleTypeChange = (nextType: ChartType) => {
    setConfig((prev) => buildDefaultConfigForType(nextType, prev, dataset.columns));
  };

  const addFilter = () => {
    const firstCol = dataset.columns[0];
    if (!firstCol) return;
    const nextFilter: FilterCondition = {
      column: firstCol.name,
      operator: firstCol.type === 'number' ? 'gte' : 'contains',
      value: '',
    };
    updateConfig({ filters: [...(config.filters ?? []), nextFilter] });
  };

  const updateFilter = (idx: number, patch: Partial<FilterCondition>) => {
    const list = [...(config.filters ?? [])];
    list[idx] = { ...list[idx]!, ...patch };
    updateConfig({ filters: list });
  };

  const removeFilter = (idx: number) => {
    updateConfig({ filters: (config.filters ?? []).filter((_, i) => i !== idx) });
  };

  async function handleSave() {
    if (!onSaveWidget) return;
    if (mode === 'pin' && selectedDashId === '__new__' && !newDashName.trim()) return;
    setSaving(true);
    try {
      await onSaveWidget({
        datasetId: dataset.id,
        title: config.title.trim() || 'Untitled Chart',
        subtitle: config.subtitle?.trim() || undefined,
        config: {
          ...config,
          title: config.title.trim() || 'Untitled Chart',
        },
        dashboardId: selectedDashId !== '__new__' ? selectedDashId : undefined,
        newDashboardName: selectedDashId === '__new__' ? newDashName.trim() : undefined,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-xs">
      <div className="flex h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        {/* Top Bar */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              {mode === 'edit-widget' ? 'Edit Visualization' : 'Chart Studio'}
            </h2>
            <p className="text-xs text-slate-500">Dataset: {dataset.name}</p>
          </div>
          <div className="flex items-center gap-2">
            {config.chartType !== 'kpi' && config.chartType !== 'table' && (
              <button
                type="button"
                onClick={() => rendererRef.current?.exportPng(config.title)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export PNG</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
              aria-label="Close chart studio"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Split Pane */}
        <div className="grid min-h-0 flex-1 lg:grid-cols-12">
          {/* Left: Controls */}
          <div className="space-y-5 overflow-y-auto border-b border-slate-200 p-5 dark:border-slate-800 lg:col-span-5 lg:border-r lg:border-b-0">
            {/* Title */}
            <div className="space-y-2.5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Chart Title
                </label>
                <input
                  type="text"
                  value={config.title}
                  onChange={(e) => updateConfig({ title: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
                  Subtitle (optional)
                </label>
                <input
                  type="text"
                  value={config.subtitle ?? ''}
                  onChange={(e) => updateConfig({ subtitle: e.target.value || undefined })}
                  placeholder="Short insight or context"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>

            {/* Chart Type Grid */}
            <div>
              <label className="mb-2 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                Visualization Type
              </label>
              <div className="grid grid-cols-3 gap-1.5">
                {CHART_TYPE_META.map((item) => {
                  const active = config.chartType === item.type;
                  return (
                    <button
                      key={item.type}
                      type="button"
                      onClick={() => handleTypeChange(item.type)}
                      title={item.shortDesc}
                      className={`rounded-lg border px-2 py-2 text-left text-xs font-medium transition ${
                        active
                          ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Data Mapping */}
            {config.chartType !== 'table' && (
              <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/50">
                <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Data Mapping
                </div>

                {/* X Column (everything except KPI) */}
                {config.chartType !== 'kpi' && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                      {config.chartType === 'histogram'
                        ? 'Numeric Column'
                        : config.chartType === 'funnel'
                          ? 'Funnel Stage Column'
                          : config.chartType === 'cohort'
                            ? 'Event Date Column'
                            : config.chartType === 'pie' || config.chartType === 'donut'
                              ? 'Category / Slice Column'
                              : 'X-Axis Column'}
                    </label>
                    <select
                      value={config.xColumn ?? ''}
                      onChange={(e) => {
                        const colName = e.target.value || undefined;
                        const prof = dataset.columns.find((c) => c.name === colName);
                        updateConfig({
                          xColumn: colName,
                          dateGranularity:
                            prof?.type === 'date' ? (prof.dateGranularity ?? 'month') : undefined,
                          sortBy: prof?.type === 'date' ? 'x_asc' : config.sortBy,
                        });
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
                    >
                      {(config.chartType === 'histogram' || config.chartType === 'scatter'
                        ? numericCols
                        : config.chartType === 'cohort' && dateCols.length > 0
                          ? dateCols
                          : dataset.columns
                      ).map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name} ({c.type})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Cohort Entity + Max Periods */}
                {config.chartType === 'cohort' && (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Entity / User ID Column
                      </label>
                      <select
                        value={config.cohortEntityColumn ?? ''}
                        onChange={(e) =>
                          updateConfig({ cohortEntityColumn: e.target.value || undefined })
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
                      >
                        {dataset.columns.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name} ({c.type})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Max Retention Periods
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={24}
                        value={config.cohortMaxPeriods ?? 12}
                        onChange={(e) =>
                          updateConfig({
                            cohortMaxPeriods: Math.max(1, Math.min(24, Number(e.target.value) || 12)),
                          })
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
                      />
                    </div>
                  </div>
                )}

                {/* Date Granularity */}
                {(xProfile?.type === 'date' || config.chartType === 'cohort') &&
                  config.chartType !== 'kpi' && (
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                        {config.chartType === 'cohort' ? 'Cohort Period Unit' : 'Date Grouping'}
                      </label>
                      <select
                        value={config.dateGranularity ?? 'month'}
                        onChange={(e) =>
                          updateConfig({ dateGranularity: e.target.value as DateGranularity })
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
                      >
                        <option value="day">Daily</option>
                        <option value="week">Weekly</option>
                        <option value="month">Monthly</option>
                        {config.chartType !== 'cohort' && (
                          <>
                            <option value="quarter">Quarterly</option>
                            <option value="year">Yearly</option>
                          </>
                        )}
                      </select>
                    </div>
                  )}

                {/* Y Column */}
                {config.chartType !== 'histogram' && config.chartType !== 'cohort' && (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                        {config.chartType === 'heatmap'
                          ? 'Y-Axis Column'
                          : config.chartType === 'kpi'
                            ? 'Metric / Formula'
                            : 'Y-Axis / Measure'}
                      </label>
                      <select
                        value={config.yColumn ?? ''}
                        onChange={(e) => updateConfig({ yColumn: e.target.value || undefined })}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
                      >
                        {config.chartType !== 'scatter' && config.chartType !== 'heatmap' && (
                          <option value="">(Record Count)</option>
                        )}
                        {config.chartType !== 'scatter' &&
                          config.chartType !== 'heatmap' &&
                          metrics.length > 0 && (
                            <optgroup label="Calculated Metrics">
                              {metrics.map((m) => (
                                <option key={m.id} value={m.name}>
                                  ƒ {m.label}
                                </option>
                              ))}
                            </optgroup>
                          )}
                        <optgroup label="Dataset Columns">
                          {(config.chartType === 'scatter' ? numericCols : dataset.columns).map(
                            (c) => (
                              <option key={c.name} value={c.name}>
                                {c.name} ({c.type})
                              </option>
                            ),
                          )}
                        </optgroup>
                      </select>
                    </div>

                    {config.chartType !== 'scatter' && (
                      <div>
                        <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                          Aggregation
                        </label>
                        <select
                          value={config.aggregation}
                          onChange={(e) =>
                            updateConfig({ aggregation: e.target.value as AggregationType })
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
                        >
                          <option value="sum">Sum</option>
                          <option value="avg">Average</option>
                          <option value="median">Median (P50)</option>
                          <option value="p90">90th Percentile (P90)</option>
                          <option value="p95">95th Percentile (P95)</option>
                          <option value="p99">99th Percentile (P99)</option>
                          <option value="stddev">Std Dev</option>
                          <option value="count">Count</option>
                          <option value="count_distinct">Count Distinct</option>
                          <option value="min">Minimum</option>
                          <option value="max">Maximum</option>
                        </select>
                      </div>
                    )}
                  </div>
                )}

                {/* Funnel Stage Order (optional) */}
                {config.chartType === 'funnel' && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Stage Order (optional, comma-separated)
                    </label>
                    <input
                      type="text"
                      value={(config.funnelStages ?? []).join(', ')}
                      onChange={(e) => {
                        const raw = e.target.value
                          .split(',')
                          .map((s) => s.trim())
                          .filter(Boolean);
                        updateConfig({ funnelStages: raw.length > 0 ? raw : undefined });
                      }}
                      placeholder="e.g. Visit, Signup, Trial, Purchase (blank = sort by value)"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                    />
                  </div>
                )}

                {/* Heatmap intensity metric */}
                {config.chartType === 'heatmap' && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Cell Value Column or Metric (blank = count)
                    </label>
                    <select
                      value={config.sizeColumn ?? ''}
                      onChange={(e) => updateConfig({ sizeColumn: e.target.value || undefined })}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
                    >
                      <option value="">(Record Count)</option>
                      {metrics.length > 0 && (
                        <optgroup label="Calculated Metrics">
                          {metrics.map((m) => (
                            <option key={m.id} value={m.name}>
                              ƒ {m.label}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      <optgroup label="Numeric Columns">
                        {numericCols.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </div>
                )}

                {/* Series / Breakdown column */}
                {(config.chartType === 'bar' ||
                  config.chartType === 'horizontal_bar' ||
                  config.chartType === 'stacked_bar' ||
                  config.chartType === 'line' ||
                  config.chartType === 'area' ||
                  config.chartType === 'stacked_area' ||
                  config.chartType === 'scatter') && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Split / Color By Series (optional)
                    </label>
                    <select
                      value={config.seriesColumn ?? ''}
                      onChange={(e) => updateConfig({ seriesColumn: e.target.value || undefined })}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
                    >
                      <option value="">None</option>
                      {dataset.columns
                        .filter((c) => c.type === 'category' || c.type === 'boolean')
                        .map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name} ({c.distinctCount} values)
                          </option>
                        ))}
                    </select>
                  </div>
                )}

                {/* Scatter bubble size */}
                {config.chartType === 'scatter' && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Bubble Size Column (optional)
                    </label>
                    <select
                      value={config.sizeColumn ?? ''}
                      onChange={(e) => updateConfig({ sizeColumn: e.target.value || undefined })}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
                    >
                      <option value="">Uniform dot size</option>
                      {numericCols.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Histogram bins */}
                {config.chartType === 'histogram' && (
                  <div>
                    <div className="mb-1 flex justify-between text-xs">
                      <span className="font-medium text-slate-700 dark:text-slate-300">Bins</span>
                      <span className="tabular-nums font-semibold">{config.binCount ?? 12}</span>
                    </div>
                    <input
                      type="range"
                      min={4}
                      max={30}
                      value={config.binCount ?? 12}
                      onChange={(e) => updateConfig({ binCount: Number(e.target.value) })}
                      className="w-full accent-indigo-600"
                    />
                  </div>
                )}

                {/* KPI Sparkline Date & Period Comparison */}
                {config.chartType === 'kpi' && dateCols.length > 0 && (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Sparkline Date Column
                      </label>
                      <select
                        value={config.kpiSparklineDateColumn ?? ''}
                        onChange={(e) =>
                          updateConfig({ kpiSparklineDateColumn: e.target.value || undefined })
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
                      >
                        <option value="">No sparkline</option>
                        {dateCols.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Period Comparison
                      </label>
                      <select
                        value={config.comparisonPeriod ?? 'none'}
                        onChange={(e) =>
                          updateConfig({
                            comparisonPeriod: e.target.value as KpiComparisonPeriod,
                          })
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
                      >
                        <option value="none">None</option>
                        <option value="previous_period">Previous Period (MoM/WoW)</option>
                        <option value="previous_year">Year-over-Year (YoY)</option>
                      </select>
                    </div>
                  </div>
                )}

                {/* Window Transform for Bar / Line / Area */}
                {(config.chartType === 'bar' ||
                  config.chartType === 'horizontal_bar' ||
                  config.chartType === 'stacked_bar' ||
                  config.chartType === 'line' ||
                  config.chartType === 'area' ||
                  config.chartType === 'stacked_area') && (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Window Transform
                      </label>
                      <select
                        value={config.windowTransform ?? 'none'}
                        onChange={(e) =>
                          updateConfig({
                            windowTransform: e.target.value as WindowTransformType,
                          })
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
                      >
                        <option value="none">None (Raw Aggregate)</option>
                        <option value="running_total">Running Total (Cumulative)</option>
                        <option value="moving_avg">Moving Average</option>
                        <option value="pct_of_total">% of Total</option>
                        <option value="period_change">Period-over-Period Delta</option>
                        <option value="period_pct_change">Period-over-Period % Change</option>
                      </select>
                    </div>
                    {config.windowTransform === 'moving_avg' && (
                      <div>
                        <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                          Moving Avg Window
                        </label>
                        <input
                          type="number"
                          min={2}
                          max={30}
                          value={config.movingAvgWindow ?? 7}
                          onChange={(e) =>
                            updateConfig({
                              movingAvgWindow: Math.max(2, Math.min(30, Number(e.target.value) || 7)),
                            })
                          }
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
                        />
                      </div>
                    )}
                  </div>
                )}

                {/* Sort & Limit for grouped charts */}
                {(config.chartType === 'bar' ||
                  config.chartType === 'horizontal_bar' ||
                  config.chartType === 'stacked_bar' ||
                  config.chartType === 'line' ||
                  config.chartType === 'area' ||
                  config.chartType === 'stacked_area' ||
                  config.chartType === 'pie' ||
                  config.chartType === 'donut') && (
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Sort Order
                      </label>
                      <select
                        value={config.sortBy ?? 'y_desc'}
                        onChange={(e) =>
                          updateConfig({
                            sortBy: e.target.value as ChartConfig['sortBy'],
                          })
                        }
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
                      >
                        <option value="y_desc">Value (High → Low)</option>
                        <option value="y_asc">Value (Low → High)</option>
                        <option value="x_asc">X-Axis (A → Z / Old → New)</option>
                        <option value="x_desc">X-Axis (Z → A / New → Old)</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Max Categories
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={200}
                        value={config.limit ?? 15}
                        onChange={(e) => updateConfig({ limit: Number(e.target.value) || 15 })}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-900"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Appearance */}
            <div className="space-y-3 rounded-2xl border border-slate-200 p-3.5 dark:border-slate-800">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Style &amp; Palette
              </div>
              <div className="flex flex-wrap gap-2">
                {(Object.keys(COLOR_PALETTES) as ColorPaletteId[]).map((pal) => {
                  const active = (config.colorPalette ?? 'indigo') === pal;
                  return (
                    <button
                      key={pal}
                      type="button"
                      onClick={() => updateConfig({ colorPalette: pal })}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                        active
                          ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                          : 'border-slate-200 hover:border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      <span className="flex gap-0.5">
                        {getPaletteColors(pal, theme).slice(0, 4).map((hex) => (
                          <span
                            key={hex}
                            className="h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                      </span>
                      <span>{PALETTE_LABELS[pal]}</span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap gap-4 pt-1 text-xs text-slate-700 dark:text-slate-300">
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={config.showLegend !== false}
                    onChange={(e) => updateConfig({ showLegend: e.target.checked })}
                  />
                  <span>Show Legend</span>
                </label>
                <label className="flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={Boolean(config.showLabels)}
                    onChange={(e) => updateConfig({ showLabels: e.target.checked })}
                  />
                  <span>Data Labels</span>
                </label>
                {(config.chartType === 'line' ||
                  config.chartType === 'area' ||
                  config.chartType === 'stacked_area') && (
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={config.smoothLine !== false}
                      onChange={(e) => updateConfig({ smoothLine: e.target.checked })}
                    />
                    <span>Smooth Curve</span>
                  </label>
                )}
              </div>

              {/* Phase 8: Deterministic Statistical Overlays */}
              {(config.chartType === 'line' ||
                config.chartType === 'area' ||
                config.chartType === 'bar' ||
                config.chartType === 'scatter') && (
                <div className="mt-2 space-y-2 border-t border-slate-200 pt-2.5 dark:border-slate-800">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Statistical Overlays (Deterministic)
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-xs text-slate-700 dark:text-slate-300">
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={Boolean(config.showTrendline)}
                        onChange={(e) => updateConfig({ showTrendline: e.target.checked })}
                      />
                      <span>Linear Trendline (R²)</span>
                    </label>
                    {config.chartType !== 'scatter' && (
                      <label className="flex cursor-pointer items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={Boolean(config.showAnomalies)}
                          onChange={(e) => updateConfig({ showAnomalies: e.target.checked })}
                        />
                        <span>Anomaly Markers</span>
                      </label>
                    )}
                    {(config.chartType === 'line' || config.chartType === 'area') && (
                      <label className="flex items-center gap-1.5">
                        <span>Forecast:</span>
                        <select
                          value={config.forecastHorizon ?? 0}
                          onChange={(e) =>
                            updateConfig({ forecastHorizon: Number(e.target.value) || 0 })
                          }
                          className="rounded-md border border-slate-300 bg-white px-2 py-0.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                        >
                          <option value={0}>Off</option>
                          <option value={3}>+3 periods</option>
                          <option value={6}>+6 periods</option>
                          <option value={12}>+12 periods</option>
                          <option value={24}>+24 periods</option>
                        </select>
                      </label>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Widget-level Filters */}
            <div className="space-y-2.5 rounded-2xl border border-slate-200 p-3.5 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Chart Filters ({config.filters?.length ?? 0})
                </span>
                <button
                  type="button"
                  onClick={addFilter}
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/60"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Filter
                </button>
              </div>

              {(config.filters ?? []).map((f, idx) => (
                <div key={idx} className="grid grid-cols-12 items-center gap-1.5">
                  <select
                    value={f.column}
                    onChange={(e) => updateFilter(idx, { column: e.target.value })}
                    className="col-span-4 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    {dataset.columns.map((c) => (
                      <option key={c.name} value={c.name}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={f.operator}
                    onChange={(e) =>
                      updateFilter(idx, { operator: e.target.value as FilterOperator })
                    }
                    className="col-span-3 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="eq">=</option>
                    <option value="neq">!=</option>
                    <option value="contains">contains</option>
                    <option value="gt">&gt;</option>
                    <option value="gte">&gt;=</option>
                    <option value="lt">&lt;</option>
                    <option value="lte">&lt;=</option>
                  </select>
                  <input
                    type="text"
                    value={String(f.value ?? '')}
                    onChange={(e) => updateFilter(idx, { value: e.target.value })}
                    placeholder="Value"
                    className="col-span-4 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                  <button
                    type="button"
                    onClick={() => removeFilter(idx)}
                    className="col-span-1 flex justify-center text-slate-400 hover:text-rose-500"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Right: Live Preview */}
          <div className="flex min-h-[340px] flex-col bg-slate-50/70 p-6 dark:bg-slate-950/60 lg:col-span-7">
            <div className="flex min-h-0 flex-1 flex-col rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-3 flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    {config.title || 'Untitled Chart'}
                  </h3>
                  {config.subtitle && (
                    <p className="text-xs text-slate-500 dark:text-slate-400">{config.subtitle}</p>
                  )}
                </div>
                {previewData && (
                  <span className="tabular-nums rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {previewData.filteredRowCount.toLocaleString()} rows
                  </span>
                )}
              </div>

              <div className="min-h-0 flex-1">
                <ChartRenderer
                  ref={rendererRef}
                  config={config}
                  data={previewData}
                  loading={loadingPreview}
                  error={previewError}
                  theme={theme}
                  onTablePageChange={setTablePage}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Footer Save / Pin bar */}
        {onSaveWidget && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3.5 dark:border-slate-800 dark:bg-slate-950">
            {mode === 'pin' ? (
              <div className="flex flex-wrap items-center gap-2.5">
                <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Target Dashboard:
                </span>
                <select
                  value={selectedDashId}
                  onChange={(e) => setSelectedDashId(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium dark:border-slate-700 dark:bg-slate-900"
                >
                  {dashboards.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({d.widgetCount} widgets)
                    </option>
                  ))}
                  <option value="__new__">+ Create New Dashboard...</option>
                </select>
                {selectedDashId === '__new__' && (
                  <input
                    type="text"
                    value={newDashName}
                    onChange={(e) => setNewDashName(e.target.value)}
                    placeholder="New dashboard name"
                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                )}
              </div>
            ) : (
              <div className="text-xs text-slate-500">
                Changes update this widget live on your dashboard.
              </div>
            )}

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={
                  saving ||
                  (mode === 'pin' && selectedDashId === '__new__' && !newDashName.trim())
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : mode === 'pin' ? (
                  <Pin className="h-3.5 w-3.5" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                <span>{mode === 'pin' ? 'Pin to Dashboard' : 'Save Widget'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
