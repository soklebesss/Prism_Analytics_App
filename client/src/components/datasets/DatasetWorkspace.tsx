import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Database,
  Download,
  FileSpreadsheet,
  Globe,
  History,
  Layers,
  LayoutDashboard,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Sparkles,
  Table2,
  Trash2,
  TrendingUp,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import type {
  ChartConfig,
  CurationAuditReport,
  CurationJobEvent,
  CurationRecipe,
  DashboardDetail,
  DashboardSummary,
  DatasetDetail,
  DatasetExportFormat,
} from '@prism/shared';
import { api, browserApi, isBrowserMode } from '../../api/client';
import { ChartSuggestionsGrid } from './ChartSuggestionsGrid';
import { SchemaProfileGrid } from './SchemaProfileGrid';
import { DataPreviewTable } from './DataPreviewTable';
import { DataDictionaryEditor } from './DataDictionaryEditor';
import { CalculatedMetricsPanel } from './CalculatedMetricsPanel';
import { DatasetVersionsPanel } from './DatasetVersionsPanel';
import { AnalyzePanel } from './AnalyzePanel';
import { QualityScanPanel } from './QualityScanPanel';
import { ChartEditorModal } from '../charts/ChartEditorModal';
import { CurationAuditPanel } from '../curation/CurationAuditPanel';

interface DatasetWorkspaceProps {
  datasetId: string;
  dashboards: DashboardSummary[];
  theme: 'light' | 'dark';
  onDatasetChanged: () => Promise<void>;
  onDatasetCreated?: (dataset: DatasetDetail) => Promise<void>;
  onDatasetDeleted: () => Promise<void>;
  onDashboardCreatedOrUpdated: (dashboard: DashboardDetail) => Promise<void>;
  onNotify: (message: string) => void;
}

type StudioTab = 'charts' | 'analyze' | 'data' | 'quality' | 'versions' | 'audit' | 'source';

export function DatasetWorkspace({
  datasetId,
  dashboards,
  theme,
  onDatasetChanged,
  onDatasetCreated,
  onDatasetDeleted,
  onDashboardCreatedOrUpdated,
  onNotify,
}: DatasetWorkspaceProps) {
  const replaceFileInputRef = useRef<HTMLInputElement | null>(null);
  const [dataset, setDataset] = useState<DatasetDetail | null>(null);
  const [auditReport, setAuditReport] = useState<CurationAuditReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<StudioTab>('charts');

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [creatingDash, setCreatingDash] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);

  // Chart Studio modal state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorConfig, setEditorConfig] = useState<ChartConfig | undefined>(undefined);

  // Curate Existing Dataset modal state (Phase 6: Curate Any Source)
  const [curateOpen, setCurateOpen] = useState(false);
  const [curateMode, setCurateMode] = useState<'ai' | 'recipe'>('ai');
  const [curateRecipes, setCurateRecipes] = useState<CurationRecipe[]>([]);
  const [curateRecipeId, setCurateRecipeId] = useState('');
  const [curateName, setCurateName] = useState('');
  const [curateHints, setCurateHints] = useState('');
  const [curating, setCurating] = useState(false);
  const [curateEvent, setCurateEvent] = useState<CurationJobEvent | null>(null);
  const [curateError, setCurateError] = useState<string | null>(null);

  const loadDataset = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [detail, audit] = await Promise.all([
        api.getDataset(datasetId),
        api.getDatasetCurationAudit(datasetId).catch(() => null),
      ]);
      setDataset(detail);
      setAuditReport(audit);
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

  async function handleOpenCurateModal() {
    if (!dataset) return;
    setCurateName(`${dataset.name} (Curated)`);
    setCurateHints('');
    setCurateEvent(null);
    setCurateError(null);
    setCurateOpen(true);
    try {
      const list = await api.listRecipes();
      setCurateRecipes(list);
      if (list[0]) setCurateRecipeId(list[0].id);
    } catch {
      setCurateRecipes([]);
    }
  }

  async function handleRunCurateFromDataset() {
    if (!dataset) return;
    setCurating(true);
    setCurateError(null);
    setCurateEvent(null);

    if (curateMode === 'recipe') {
      if (!curateRecipeId) {
        setCurateError('Select a saved recipe first.');
        setCurating(false);
        return;
      }
      try {
        const res = await api.curateFromDatasetWithRecipe(
          dataset.id,
          curateRecipeId,
          curateName.trim() || undefined,
        );
        if (res.audit_report.status === 'failed' || !res.dataset) {
          setCurateError(res.audit_report.error_summary || 'Recipe curation failed.');
          return;
        }
        setCurateOpen(false);
        onNotify(`Curated "${res.dataset.name}" with 0 LLM tokens`);
        if (onDatasetCreated) await onDatasetCreated(res.dataset);
        else await onDatasetChanged();
      } catch (err) {
        setCurateError(err instanceof Error ? err.message : 'Recipe curation failed.');
      } finally {
        setCurating(false);
      }
      return;
    }

    try {
      const started = await api.curateFromDatasetAsync(dataset.id, {
        name: curateName.trim() || undefined,
        userInstructions: curateHints.trim() || undefined,
      });
      api.subscribeCurationEvents(
        started.job_id,
        async (evt) => {
          setCurateEvent(evt);
          if (evt.stage === 'done') {
            setCurating(false);
            setCurateOpen(false);
            if (evt.dataset_id) {
              const ds = await api.getDataset(evt.dataset_id);
              onNotify(`Curated "${ds.name}" (${ds.rowCount.toLocaleString()} rows)`);
              if (onDatasetCreated) await onDatasetCreated(ds);
              else await onDatasetChanged();
            }
          } else if (evt.stage === 'failed' || evt.stage === 'cancelled') {
            setCurating(false);
            setCurateError(evt.error || evt.message || 'Curation failed.');
          }
        },
        () => {
          setCurating(false);
          setCurateError('Lost connection to curation progress stream.');
        },
      );
    } catch (err) {
      setCurateError(err instanceof Error ? err.message : 'Failed to start curation.');
      setCurating(false);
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
        : dataset.sourceType === 'virtual'
          ? Layers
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
              {dataset.storageFormat === 'parquet' && (
                <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                  Parquet · DuckDB
                </span>
              )}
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

            {/* Universal Export Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setExportMenuOpen((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Export</span>
              </button>
              {exportMenuOpen && (
                <div
                  onMouseLeave={() => setExportMenuOpen(false)}
                  className="absolute right-0 z-30 mt-1.5 w-44 rounded-xl border border-slate-200 bg-white p-1 shadow-lg dark:border-slate-700 dark:bg-slate-900"
                >
                  {(
                    [
                      { fmt: 'csv', label: 'Download CSV (.csv)' },
                      { fmt: 'parquet', label: 'Download Parquet (.parquet)' },
                      { fmt: 'xlsx', label: 'Download Excel (.xlsx)' },
                      { fmt: 'json', label: 'Download JSON (.json)' },
                    ] as Array<{ fmt: DatasetExportFormat; label: string }>
                  ).map((item) => (
                    <a
                      key={item.fmt}
                      href={isBrowserMode() ? '#' : api.getDatasetExportUrl(dataset.id, item.fmt)}
                      onClick={(e) => {
                        setExportMenuOpen(false);
                        if (isBrowserMode()) {
                          e.preventDefault();
                          try {
                            browserApi.downloadDatasetExport(dataset.id, item.fmt);
                            onNotify(`Downloaded "${dataset.name}.${item.fmt}"`);
                          } catch (err) {
                            onNotify(err instanceof Error ? err.message : 'Export failed.');
                          }
                          return;
                        }
                        onNotify(`Exporting "${dataset.name}" as ${item.fmt.toUpperCase()}...`);
                      }}
                      className="block rounded-lg px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 dark:text-slate-200 dark:hover:bg-indigo-950/60 dark:hover:text-indigo-300"
                    >
                      {item.label}
                    </a>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => void handleOpenCurateModal()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
              title="Clean & validate this dataset snapshot with AI or a 0-token Recipe"
            >
              <Wand2 className="h-3.5 w-3.5" />
              <span>Curate</span>
            </button>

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
          {[
            { id: 'charts' as const, label: `Smart Charts (${dataset.suggestions.length})`, icon: Sparkles },
            { id: 'analyze' as const, label: 'Analyze', icon: TrendingUp },
            { id: 'data' as const, label: 'Data & Dictionary', icon: Table2 },
            { id: 'quality' as const, label: 'Quality Scan', icon: Activity },
            { id: 'versions' as const, label: 'Versions & Diff', icon: History },
            ...(auditReport
              ? [
                  {
                    id: 'audit' as const,
                    label: `Curation Audit (${auditReport.status})`,
                    icon: ShieldCheck,
                  },
                ]
              : []),
            { id: 'source' as const, label: 'Source & Sync', icon: Settings2 },
          ].map((t) => {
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

        {tab === 'analyze' && <AnalyzePanel dataset={dataset} theme={theme} />}

        {tab === 'data' && (
          <div className="space-y-6">
            <div>
              <h2 className="mb-3 text-sm font-semibold text-slate-900 dark:text-white">
                Column Schema &amp; Statistics ({dataset.columns.length})
              </h2>
              <SchemaProfileGrid columns={dataset.columns} totalRows={dataset.rowCount} />
            </div>
            <DataDictionaryEditor
              dataset={dataset}
              onUpdated={(updated) => {
                setDataset(updated);
                void onDatasetChanged();
              }}
              onNotify={onNotify}
            />
            <CalculatedMetricsPanel
              datasetId={dataset.id}
              columns={dataset.columns}
              onNotify={onNotify}
            />
            <div>
              <h2 className="mb-3 text-sm font-semibold text-slate-900 dark:text-white">
                Raw Data Explorer
              </h2>
              <DataPreviewTable datasetId={dataset.id} refreshKey={dataset.updatedAt} />
            </div>
          </div>
        )}

        {tab === 'quality' && <QualityScanPanel datasetId={dataset.id} />}

        {tab === 'versions' && (
          <DatasetVersionsPanel
            datasetId={dataset.id}
            onRolledBack={async (updated) => {
              setDataset(updated);
              await onDatasetChanged();
            }}
            onNotify={onNotify}
          />
        )}

        {tab === 'audit' && auditReport && (
          <CurationAuditPanel report={auditReport} onNotify={onNotify} />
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
                      accept=".csv,.tsv,.xlsx,.json,.ndjson,.jsonl,.parquet,.pq"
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

      {/* Curate Existing Dataset Modal (SQL / URL / Sheets / File -> AI or 0-Token Recipe) */}
      {curateOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold">Curate Dataset Snapshot</h2>
                <p className="text-xs text-slate-500">
                  Stages &ldquo;{dataset.name}&rdquo; as an immutable raw Parquet input.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCurateOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs font-semibold dark:border-slate-800 dark:bg-slate-950">
                <button
                  type="button"
                  onClick={() => setCurateMode('ai')}
                  className={`rounded-lg py-1.5 ${
                    curateMode === 'ai'
                      ? 'bg-white text-indigo-700 shadow-xs dark:bg-slate-800 dark:text-indigo-300'
                      : 'text-slate-500'
                  }`}
                >
                  AI Planner (SSE)
                </button>
                <button
                  type="button"
                  onClick={() => setCurateMode('recipe')}
                  className={`rounded-lg py-1.5 ${
                    curateMode === 'recipe'
                      ? 'bg-white text-emerald-700 shadow-xs dark:bg-slate-800 dark:text-emerald-300'
                      : 'text-slate-500'
                  }`}
                >
                  Saved Recipe ({curateRecipes.length})
                </button>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium">New Curated Dataset Name</label>
                <input
                  type="text"
                  value={curateName}
                  onChange={(e) => setCurateName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              {curateMode === 'recipe' ? (
                <div>
                  <label className="mb-1 block text-xs font-medium">Recipe</label>
                  <select
                    value={curateRecipeId}
                    onChange={(e) => setCurateRecipeId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    {curateRecipes.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} (v{r.version})
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="mb-1 block text-xs font-medium">Cleaning Hints (optional)</label>
                  <textarea
                    rows={2}
                    value={curateHints}
                    onChange={(e) => setCurateHints(e.target.value)}
                    placeholder="e.g. Standardize dates, deduplicate by order_id, strip currency symbols"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              )}

              {curating && (
                <div className="flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs text-indigo-800 dark:border-indigo-900 dark:bg-indigo-950/40 dark:text-indigo-200">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>{curateEvent?.message || 'Running curation pipeline...'}</span>
                </div>
              )}

              {curateError && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">
                  {curateError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCurateOpen(false)}
                  className="rounded-lg px-3.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={curating || (curateMode === 'recipe' && !curateRecipeId)}
                  onClick={() => void handleRunCurateFromDataset()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {curating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{curateMode === 'recipe' ? 'Run Recipe' : 'Start AI Curation'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
