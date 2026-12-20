import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Database,
  FileSpreadsheet,
  Globe,
  LayoutDashboard,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Settings2,
  Sparkles,
  Table2,
  Trash2,
  Upload,
} from 'lucide-react';
import type { ChartConfig, DashboardDetail, DashboardSummary, DatasetDetail } from '@prism/shared';
import { api } from '../../api/client';
import { ChartSuggestionsGrid } from './ChartSuggestionsGrid';
import { SchemaProfileGrid } from './SchemaProfileGrid';
import { DataPreviewTable } from './DataPreviewTable';
import { ChartEditorModal } from '../charts/ChartEditorModal';

interface DatasetWorkspaceProps {
  datasetId: string;
  dashboards: DashboardSummary[];
  theme: 'light' | 'dark';
  onDatasetChanged: () => Promise<void>;
  onDatasetDeleted: () => Promise<void>;
  onDashboardCreatedOrUpdated: (dashboard: DashboardDetail) => Promise<void>;
  onNotify: (message: string) => void;
}

type StudioTab = 'charts' | 'data' | 'source';

export function DatasetWorkspace({
  datasetId,
  dashboards,
  theme,
  onDatasetChanged,
  onDatasetDeleted,
  onDashboardCreatedOrUpdated,
  onNotify,
}: DatasetWorkspaceProps) {
  const replaceFileInputRef = useRef<HTMLInputElement | null>(null);
  const [dataset, setDataset] = useState<DatasetDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<StudioTab>('charts');

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [creatingDash, setCreatingDash] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Chart Studio modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorConfig, setEditorConfig] = useState<ChartConfig | undefined>(undefined);

  const loadDataset = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const detail = await api.getDataset(datasetId);
      setDataset(detail);
      setNameDraft(detail.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dataset.');
    } finally {
      setLoading(false);
    }
  }, [datasetId]);

  useEffect(() => {
    setTab('charts');
    void loadDataset();
  }, [loadDataset]);

  async function handleSaveName() {
    if (!dataset || !nameDraft.trim() || nameDraft.trim() === dataset.name) {
      setEditingName(false);
      return;
    }
    try {
      const updated = await api.updateDataset(dataset.id, { name: nameDraft.trim() });
      setDataset(updated);
      setEditingName(false);
      await onDatasetChanged();
      onNotify(`Renamed dataset to "${updated.name}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Rename failed.');
    }
  }

  async function handleRefreshSource() {
    if (!dataset) return;
    setRefreshing(true);
    try {
      const updated = await api.refreshDataset(dataset.id);
      setDataset(updated);
      await onDatasetChanged();
      onNotify(`Synced fresh data (${updated.rowCount.toLocaleString()} rows)`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Refresh failed.');
    } finally {
      setRefreshing(false);
    }
  }

  async function handleReplaceFile(file: File | null) {
    if (!dataset || !file) return;
    setRefreshing(true);
    try {
      const updated = await api.replaceDatasetFile(dataset.id, file);
      setDataset(updated);
      await onDatasetChanged();
      onNotify(`Updated dataset with ${file.name} (${updated.rowCount.toLocaleString()} rows)`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'File replacement failed.');
    } finally {
      setRefreshing(false);
    }
  }

  async function handleCreateDashboardFromSuggestions() {
    if (!dataset) return;
    setCreatingDash(true);
    try {
      const created = await api.createDashboard({
        name: `${dataset.name} Dashboard`,
        description: `Auto-generated from ${dataset.name}`,
        fromDatasetId: dataset.id,
      });
      await onDashboardCreatedOrUpdated(created);
      onNotify(`Created "${created.name}" with ${created.widgets.length} visualizations`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not create dashboard.');
    } finally {
      setCreatingDash(false);
    }
  }

  async function handleDeleteDataset() {
    if (!dataset) return;
    const confirmed = window.confirm(
      `Delete dataset "${dataset.name}"? Any dashboard widgets linked to this dataset will also be removed.`,
    );
    if (!confirmed) return;
    setDeleting(true);
    try {
      await api.deleteDataset(dataset.id);
      onNotify(`Deleted dataset "${dataset.name}"`);
      await onDatasetDeleted();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to delete dataset.');
      setDeleting(false);
    }
  }

  async function handlePinWidget(payload: {
    datasetId: string;
    title: string;
    subtitle?: string;
    config: ChartConfig;
    dashboardId?: string;
    newDashboardName?: string;
  }) {
    let targetId = payload.dashboardId;
    if (!targetId && payload.newDashboardName) {
      const created = await api.createDashboard({ name: payload.newDashboardName });
      targetId = created.id;
    }
    if (!targetId) return;

    await api.addWidget(targetId, {
      datasetId: payload.datasetId,
      title: payload.title,
      subtitle: payload.subtitle ?? null,
      chartConfig: payload.config,
    });
    const fullDash = await api.getDashboard(targetId);
    await onDashboardCreatedOrUpdated(fullDash);
    onNotify(`Pinned "${payload.title}" to "${fullDash.name}"`);
  }

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-sm text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
        <span>Loading dataset...</span>
      </div>
    );
  }

  if (error || !dataset) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-rose-600">
        {error ?? 'Dataset not found.'}
      </div>
    );
  }

  const SourceIcon =
    dataset.sourceType === 'file'
      ? FileSpreadsheet
      : dataset.sourceType === 'url'
        ? Globe
        : Database;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Sticky Header */}
      <header className="shrink-0 border-b border-slate-200 bg-white px-6 py-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              {editingName ? (
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    autoFocus
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSaveName();
                      if (e.key === 'Escape') setEditingName(false);
                    }}
                    className="rounded-lg border border-indigo-400 bg-white px-2.5 py-1 text-lg font-bold focus:outline-none dark:bg-slate-950"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSaveName()}
                    className="rounded-lg bg-indigo-600 p-1.5 text-white hover:bg-indigo-700"
                  >
                    <Check className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <>
                  <h1 className="truncate text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                    {dataset.name}
                  </h1>
                  <button
                    type="button"
                    onClick={() => {
                      setNameDraft(dataset.name);
                      setEditingName(true);
                    }}
                    className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
                    title="Rename dataset"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-300">
                <SourceIcon className="h-3.5 w-3.5 text-indigo-500" />
                {dataset.sourceSummary}
              </span>
              <span className="tabular-nums">{dataset.rowCount.toLocaleString()} rows</span>
              <span className="tabular-nums">{dataset.columns.length} columns</span>
              <span>Synced {new Date(dataset.lastSyncedAt).toLocaleString()}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {dataset.sourceType !== 'file' && (
              <button
                type="button"
                onClick={() => void handleRefreshSource()}
                disabled={refreshing}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                <span>Refresh Data</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setEditorConfig(undefined);
                setEditorOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Build Custom Chart</span>
            </button>

            <button
              type="button"
              onClick={() => void handleCreateDashboardFromSuggestions()}
              disabled={creatingDash || dataset.suggestions.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-50"
            >
              {creatingDash ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <LayoutDashboard className="h-3.5 w-3.5" />
              )}
              <span>Create Dashboard from Suggestions</span>
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="mt-4 -mb-4 flex gap-5">
          {(
            [
              { id: 'charts', label: `Smart Charts (${dataset.suggestions.length})`, icon: Sparkles },
              { id: 'data', label: 'Data & Schema', icon: Table2 },
              { id: 'source', label: 'Source & Sync', icon: Settings2 },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-1.5 border-b-2 pb-3 text-sm font-medium transition ${
                  active
                    ? 'border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-400'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </header>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-6">
        {tab === 'charts' && (
          <ChartSuggestionsGrid
            dataset={dataset}
            theme={theme}
            onCustomize={(cfg) => {
              setEditorConfig(cfg);
              setEditorOpen(true);
            }}
            onQuickPin={(cfg) => {
              setEditorConfig(cfg);
              setEditorOpen(true);
            }}
          />
        )}

        {tab === 'data' && (
          <div className="space-y-6">
            <div>
              <h2 className="mb-3 text-sm font-semibold text-slate-900 dark:text-white">
                Column Schema &amp; Statistics ({dataset.columns.length})
              </h2>
              <SchemaProfileGrid columns={dataset.columns} totalRows={dataset.rowCount} />
            </div>
            <div>
              <h2 className="mb-3 text-sm font-semibold text-slate-900 dark:text-white">
                Raw Data Explorer
              </h2>
              <DataPreviewTable datasetId={dataset.id} refreshKey={dataset.lastSyncedAt} />
            </div>
          </div>
        )}

        {tab === 'source' && (
          <div className="mx-auto max-w-3xl space-y-6">
            <div className="prism-card rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Connection Details
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                Sensitive credentials and API tokens are encrypted locally and masked below.
              </p>

              <dl className="mt-4 grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-950/60">
                  <dt className="text-[11px] font-medium uppercase text-slate-400">Source Type</dt>
                  <dd className="mt-0.5 text-sm font-semibold uppercase text-slate-800 dark:text-slate-200">
                    {dataset.sourceType} ({dataset.sourceSubtype})
                  </dd>
                </div>
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-950/60">
                  <dt className="text-[11px] font-medium uppercase text-slate-400">Last Synced</dt>
                  <dd className="mt-0.5 text-sm font-medium text-slate-800 dark:text-slate-200">
                    {new Date(dataset.lastSyncedAt).toLocaleString()}
                  </dd>
                </div>
              </dl>

              <pre className="mt-4 overflow-auto rounded-xl bg-slate-950 p-4 font-mono text-xs text-slate-200">
                {JSON.stringify(dataset.sourceConfig, null, 2)}
              </pre>

              <div className="mt-5 flex flex-wrap items-center gap-3">
                {dataset.sourceType === 'file' ? (
                  <>
                    <input
                      ref={replaceFileInputRef}
                      type="file"
                      accept=".csv,.tsv,.xlsx,.json,.ndjson,.jsonl"
                      className="hidden"
                      onChange={(e) => void handleReplaceFile(e.target.files?.[0] ?? null)}
                    />
                    <button
                      type="button"
                      disabled={refreshing}
                      onClick={() => replaceFileInputRef.current?.click()}
                      className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      {refreshing ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Upload className="h-4 w-4" />
                      )}
                      <span>Upload Replacement File</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={refreshing}
                    onClick={() => void handleRefreshSource()}
                    className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
                    <span>Sync Fresh Data Now</span>
                  </button>
                )}
              </div>
            </div>

            {/* Danger Zone */}
            <div className="rounded-2xl border border-rose-200 bg-rose-50/40 p-6 dark:border-rose-900/50 dark:bg-rose-950/20">
              <h3 className="text-sm font-semibold text-rose-800 dark:text-rose-300">
                Delete Dataset
              </h3>
              <p className="mt-1 text-xs text-rose-700/80 dark:text-rose-400">
                Permanently removes this dataset, its local snapshot table, and any dashboard
                widgets connected to it.
              </p>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleDeleteDataset()}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {deleting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                <span>Delete Dataset</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Chart Editor Studio Modal */}
      <ChartEditorModal
        open={editorOpen}
        dataset={dataset}
        initialConfig={editorConfig}
        dashboards={dashboards}
        mode="pin"
        theme={theme}
        onClose={() => setEditorOpen(false)}
        onSaveWidget={handlePinWidget}
      />
    </div>
  );
}
