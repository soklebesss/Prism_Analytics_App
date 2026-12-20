import { useEffect, useRef, useState } from 'react';
import { Download, Pin, SlidersHorizontal, Sparkles } from 'lucide-react';
import type {
  ChartConfig,
  ChartQueryResult,
  ChartSuggestion,
  ChartType,
  DatasetDetail,
} from '@prism/shared';
import { api } from '../../api/client';
import { ChartRenderer, type ChartRendererHandle } from '../charts/ChartRenderer';

interface ChartSuggestionsGridProps {
  dataset: DatasetDetail;
  theme: 'light' | 'dark';
  onCustomize: (config: ChartConfig) => void;
  onQuickPin: (config: ChartConfig) => void;
}

const CATEGORY_STYLES: Record<ChartSuggestion['category'], string> = {
  kpi: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300',
  trend: 'bg-[#e7f3ff] text-[#0b63ce] dark:bg-sky-950/70 dark:text-sky-300',
  comparison: 'bg-rose-50 text-rose-600 dark:bg-rose-950/60 dark:text-rose-300',
  composition: 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300',
  distribution: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
  relationship: 'bg-rose-100/70 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
};

function quickSwitchOptionsFor(type: ChartType): Array<{ type: ChartType; label: string }> {
  if (type === 'bar' || type === 'horizontal_bar' || type === 'line' || type === 'area' || type === 'donut') {
    return [
      { type: 'bar', label: 'Bar' },
      { type: 'horizontal_bar', label: 'H-Bar' },
      { type: 'line', label: 'Line' },
      { type: 'area', label: 'Area' },
      { type: 'donut', label: 'Donut' },
    ];
  }
  if (type === 'stacked_bar' || type === 'stacked_area') {
    return [
      { type: 'stacked_bar', label: 'Stacked Bar' },
      { type: 'stacked_area', label: 'Stacked Area' },
      { type: 'line', label: 'Multi-Line' },
    ];
  }
  return [];
}

function SuggestionCard({
  datasetId,
  suggestion,
  theme,
  onCustomize,
  onQuickPin,
}: {
  datasetId: string;
  suggestion: ChartSuggestion;
  theme: 'light' | 'dark';
  onCustomize: (config: ChartConfig) => void;
  onQuickPin: (config: ChartConfig) => void;
}) {
  const rendererRef = useRef<ChartRendererHandle | null>(null);
  const [activeConfig, setActiveConfig] = useState<ChartConfig>(suggestion.config);
  const [data, setData] = useState<ChartQueryResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setActiveConfig(suggestion.config);
  }, [suggestion]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .queryDataset(datasetId, { config: activeConfig })
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Query failed');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [datasetId, activeConfig]);

  const isKpi = activeConfig.chartType === 'kpi';
  const switchers = quickSwitchOptionsFor(suggestion.config.chartType);

  return (
    <div
      className={`prism-card group flex flex-col rounded-2xl border border-slate-200/90 bg-white p-4 transition hover:border-indigo-300 hover:shadow-md dark:border-slate-800 dark:bg-slate-900 dark:hover:border-indigo-700/80 ${
        isKpi ? 'min-h-[156px]' : 'min-h-[340px]'
      }`}
    >
      {/* Header */}
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${CATEGORY_STYLES[suggestion.category]}`}
            >
              {suggestion.category}
            </span>
            <h3 className="truncate text-sm font-semibold text-slate-900 dark:text-white">
              {activeConfig.title}
            </h3>
          </div>
          <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400" title={suggestion.reason}>
            {suggestion.reason}
          </p>
        </div>

        {/* Actions */}
        <div className="flex shrink-0 items-center gap-1">
          {!isKpi && (
            <button
              type="button"
              onClick={() => rendererRef.current?.exportPng(activeConfig.title)}
              title="Export PNG"
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={() => onCustomize(activeConfig)}
            title="Customize in Chart Studio"
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onQuickPin(activeConfig)}
            title="Pin to Dashboard"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 transition hover:border-indigo-400 hover:bg-indigo-50 hover:text-indigo-700 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-indigo-950/60 dark:hover:text-indigo-300"
          >
            <Pin className="h-3 w-3" />
            <span>Pin</span>
          </button>
        </div>
      </div>

      {/* Inline quick chart-type switcher */}
      {switchers.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1">
          {switchers.map((opt) => {
            const active = activeConfig.chartType === opt.type;
            return (
              <button
                key={opt.type}
                type="button"
                onClick={() => setActiveConfig((prev) => ({ ...prev, chartType: opt.type }))}
                className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
                  active
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:hover:bg-slate-700'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      )}

      {/* Chart Canvas */}
      <div className="min-h-0 flex-1">
        <ChartRenderer
          ref={rendererRef}
          config={activeConfig}
          data={data}
          loading={loading}
          error={error}
          theme={theme}
        />
      </div>
    </div>
  );
}

export function ChartSuggestionsGrid({
  dataset,
  theme,
  onCustomize,
  onQuickPin,
}: ChartSuggestionsGridProps) {
  const kpis = dataset.suggestions.filter((s) => s.config.chartType === 'kpi');
  const charts = dataset.suggestions.filter((s) => s.config.chartType !== 'kpi');

  if (dataset.suggestions.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
        <Sparkles className="mx-auto mb-2 h-6 w-6 text-slate-400" />
        <h3 className="text-sm font-semibold">No automatic chart suggestions found</h3>
        <p className="mt-1 text-xs text-slate-500">
          Use &ldquo;Build Custom Chart&rdquo; above to visualize any columns manually.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {kpis.length > 0 && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {kpis.map((sug) => (
            <SuggestionCard
              key={`${dataset.id}-${sug.id}`}
              datasetId={dataset.id}
              suggestion={sug}
              theme={theme}
              onCustomize={onCustomize}
              onQuickPin={onQuickPin}
            />
          ))}
        </div>
      )}

      {charts.length > 0 && (
        <div className="grid gap-5 xl:grid-cols-2">
          {charts.map((sug) => (
            <SuggestionCard
              key={`${dataset.id}-${sug.id}`}
              datasetId={dataset.id}
              suggestion={sug}
              theme={theme}
              onCustomize={onCustomize}
              onQuickPin={onQuickPin}
            />
          ))}
        </div>
      )}
    </div>
  );
}
