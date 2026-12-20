import { useEffect, useState } from 'react';
import { Loader2, Plus, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import type { ChartConfig, DatasetDetail, DatasetSummary } from '@prism/shared';
import { api } from '../../api/client';

interface AddWidgetModalProps {
  open: boolean;
  datasets: DatasetSummary[];
  onClose: () => void;
  onAddQuickWidget: (datasetId: string, config: ChartConfig, subtitle?: string) => Promise<void>;
  onOpenCustomBuilder: (dataset: DatasetDetail, initialConfig?: ChartConfig) => void;
  onOpenConnectData: () => void;
}

export function AddWidgetModal({
  open,
  datasets,
  onClose,
  onAddQuickWidget,
  onOpenCustomBuilder,
  onOpenConnectData,
}: AddWidgetModalProps) {
  const [selectedDatasetId, setSelectedDatasetId] = useState<string>('');
  const [detail, setDetail] = useState<DatasetDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [addingId, setAddingId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (datasets.length > 0 && !datasets.some((d) => d.id === selectedDatasetId)) {
      setSelectedDatasetId(datasets[0]!.id);
    }
  }, [open, datasets, selectedDatasetId]);

  useEffect(() => {
    if (!open || !selectedDatasetId) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api
      .getDataset(selectedDatasetId)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, selectedDatasetId]);

  if (!open) return null;

  async function handleAdd(suggestionId: string, config: ChartConfig, reason: string) {
    if (!detail) return;
    setAddingId(suggestionId);
    try {
      await onAddQuickWidget(detail.id, config, reason);
      onClose();
    } finally {
      setAddingId(null);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
      <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4 dark:border-slate-800">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Add Visualization to Dashboard
            </h2>
            <p className="text-xs text-slate-500">
              Mix KPI cards, smart suggestions, or custom charts from any connected dataset.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-6">
          {datasets.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-slate-300 p-8 text-center dark:border-slate-700">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                No datasets connected yet
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Connect a file, URL/Google Sheet, or SQL database first to add graphs.
              </p>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenConnectData();
                }}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                <Plus className="h-4 w-4" />
                <span>Connect Data</span>
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div className="min-w-[220px] flex-1">
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Choose Dataset
                  </label>
                  <select
                    value={selectedDatasetId}
                    onChange={(e) => setSelectedDatasetId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    {datasets.map((ds) => (
                      <option key={ds.id} value={ds.id}>
                        {ds.name} ({ds.rowCount.toLocaleString()} rows)
                      </option>
                    ))}
                  </select>
                </div>

                {detail && (
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenCustomBuilder(detail);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>Open Custom Chart Builder</span>
                  </button>
                )}
              </div>

              {loading && (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
                  <span>Loading smart suggestions...</span>
                </div>
              )}

              {detail && !loading && (
                <div className="space-y-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">
                    <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
                    <span>Smart Suggested Charts for {detail.name}</span>
                  </div>

                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {detail.suggestions.map((sug) => (
                      <div
                        key={sug.id}
                        className="flex flex-col justify-between rounded-2xl border border-slate-200 p-3.5 transition hover:border-indigo-300 dark:border-slate-800 dark:hover:border-indigo-700"
                      >
                        <div>
                          <div className="flex items-center justify-between gap-2">
                            <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300">
                              {sug.config.chartType.replace('_', ' ')}
                            </span>
                            <span className="text-[10px] uppercase text-slate-400">
                              {sug.category}
                            </span>
                          </div>
                          <h4 className="mt-1.5 text-sm font-semibold text-slate-900 dark:text-white">
                            {sug.config.title}
                          </h4>
                          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                            {sug.reason}
                          </p>
                        </div>

                        <div className="mt-3 flex items-center gap-2">
                          <button
                            type="button"
                            disabled={addingId === sug.id}
                            onClick={() => void handleAdd(sug.id, sug.config, sug.reason)}
                            className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-600 disabled:opacity-50 dark:bg-slate-800 dark:hover:bg-indigo-600"
                          >
                            {addingId === sug.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Plus className="h-3.5 w-3.5" />
                            )}
                            <span>Add Now</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onClose();
                              onOpenCustomBuilder(detail, sug.config);
                            }}
                            className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                          >
                            Customize
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
