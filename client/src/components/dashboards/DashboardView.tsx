import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  GridLayout,
  useContainerWidth,
  type Layout,
  type LayoutItem,
} from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import {
  Check,
  Copy,
  Download,
  Filter,
  GripVertical,
  LayoutGrid,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import type {
  ChartConfig,
  ChartQueryResult,
  DashboardDetail,
  DashboardFilterDefinition,
  DashboardSummary,
  DashboardWidget,
  DatasetDetail,
  DatasetSummary,
  FilterCondition,
} from '@prism/shared';
import { api } from '../../api/client';
import { ChartRenderer, type ChartRendererHandle } from '../charts/ChartRenderer';
import { ChartEditorModal } from '../charts/ChartEditorModal';
import {
  GlobalFilterBar,
  buildActiveFilterConditions,
  type ActiveGlobalFilterMap,
} from './GlobalFilterBar';
import { AddWidgetModal } from './AddWidgetModal';

interface DashboardViewProps {
  dashboardId: string;
  datasets: DatasetSummary[];
  dashboards: DashboardSummary[];
  theme: 'light' | 'dark';
  onDashboardsChanged: () => Promise<void>;
  onDashboardDeleted: () => Promise<void>;
  onOpenConnectData: () => void;
  onNotify: (msg: string) => void;
}

function DashboardWidgetCard({
  widget,
  datasetName,
  globalFilters,
  refreshVersion,
  editMode,
  theme,
  onEdit,
  onDuplicate,
  onDelete,
}: {
  widget: DashboardWidget;
  datasetName: string;
  globalFilters: FilterCondition[];
  refreshVersion: number;
  editMode: boolean;
  theme: 'light' | 'dark';
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}) {
  const rendererRef = useRef<ChartRendererHandle | null>(null);
  const [data, setData] = useState<ChartQueryResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tablePage, setTablePage] = useState(1);

  const filterKey = JSON.stringify(globalFilters);
  const configKey = JSON.stringify(widget.chartConfig);

  useEffect(() => {
    setTablePage(1);
  }, [filterKey, configKey]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .queryDataset(widget.datasetId, {
        config: widget.chartConfig,
        filters: globalFilters,
        page: tablePage,
        pageSize: 15,
      })
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Query error');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [widget.datasetId, configKey, filterKey, refreshVersion, tablePage]);

  const isKpi = widget.chartConfig.chartType === 'kpi';
  const isTable = widget.chartConfig.chartType === 'table';

  return (
    <div
      className={`prism-card flex h-full w-full flex-col overflow-hidden rounded-2xl border bg-white transition dark:bg-slate-900 ${
        editMode
          ? 'border-indigo-400/90 ring-2 ring-indigo-500/15 dark:border-indigo-600/70'
          : 'border-slate-200/90 dark:border-slate-800'
      }`}
    >
      {/* Widget Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 px-3.5 py-2.5 dark:border-slate-800/80">
        <div className="flex min-w-0 items-center gap-1.5">
          {editMode && (
            <span
              className="widget-drag-handle cursor-grab rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-indigo-600 active:cursor-grabbing dark:hover:bg-slate-800"
              title="Drag to move"
            >
              <GripVertical className="h-4 w-4" />
            </span>
          )}
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-slate-900 dark:text-white">
              {widget.title}
            </h3>
            {!isKpi && widget.subtitle && (
              <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                {widget.subtitle}
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {data && data.appliedFilterCount > 0 && (
            <span
              className="inline-flex items-center gap-0.5 rounded-full bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300"
              title="Global or widget filters active"
            >
              <Filter className="h-2.5 w-2.5" />
              {data.appliedFilterCount}
            </span>
          )}
          <span
            className="hidden max-w-[110px] truncate rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 sm:inline-block dark:bg-slate-800 dark:text-slate-400"
            title={`Dataset: ${datasetName}`}
          >
            {datasetName}
          </span>
          {!isKpi && !isTable && (
            <button
              type="button"
              onClick={() => rendererRef.current?.exportPng(widget.title)}
              title="Export PNG"
              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <Download className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onEdit}
            title="Edit chart"
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </button>
          {editMode && (
            <>
              <button
                type="button"
                onClick={onDuplicate}
                title="Duplicate widget"
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={onDelete}
                title="Remove widget"
                className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/60"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Chart Area */}
      <div className="min-h-0 flex-1 p-3">
        <ChartRenderer
          ref={rendererRef}
          config={widget.chartConfig}
          data={data}
          loading={loading}
          error={error}
          theme={theme}
          onTablePageChange={setTablePage}
        />
      </div>
    </div>
  );
}

function DashboardGridCanvas({
  dashboard,
  datasetDetails,
  activeFilterValues,
  refreshVersion,
  editMode,
  theme,
  onPersistLayout,
  onEditWidget,
  onDuplicateWidget,
  onDeleteWidget,
}: {
  dashboard: DashboardDetail;
  datasetDetails: Record<string, DatasetDetail>;
  activeFilterValues: ActiveGlobalFilterMap;
  refreshVersion: number;
  editMode: boolean;
  theme: 'light' | 'dark';
  onPersistLayout: (layout: Layout) => void;
  onEditWidget: (widget: DashboardWidget) => void;
  onDuplicateWidget: (widget: DashboardWidget) => void;
  onDeleteWidget: (widget: DashboardWidget) => void;
}) {
  const { width, containerRef, mounted } = useContainerWidth({
    measureBeforeMount: true,
    initialWidth: 960,
  });

  const gridLayout: Layout = useMemo(
    () =>
      dashboard.widgets.map((w) => ({
        i: w.id,
        x: w.layout.x,
        y: w.layout.y,
        w: w.layout.w,
        h: w.layout.h,
        minW: w.layout.minW ?? (w.chartConfig.chartType === 'kpi' ? 3 : 4),
        minH: w.layout.minH ?? (w.chartConfig.chartType === 'kpi' ? 2 : 4),
      })),
    [dashboard.widgets],
  );

  return (
    <div ref={containerRef} className="w-full min-w-0">
      {mounted && width > 0 && (
        <GridLayout
          width={width}
          layout={gridLayout}
          gridConfig={{
            cols: 12,
            rowHeight: 54,
            margin: [16, 16],
            containerPadding: [0, 0],
          }}
          dragConfig={{
            enabled: editMode,
            handle: '.widget-drag-handle',
          }}
          resizeConfig={{
            enabled: editMode,
            handles: ['se'],
          }}
          onDragStop={onPersistLayout}
          onResizeStop={onPersistLayout}
        >
          {dashboard.widgets.map((widget) => {
            const ds = datasetDetails[widget.datasetId];
            const activeFiltersForWidget = buildActiveFilterConditions(
              dashboard.globalFilters,
              activeFilterValues,
              widget.datasetId,
            );
            return (
              <div key={widget.id}>
                <DashboardWidgetCard
                  widget={widget}
                  datasetName={ds?.name ?? 'Dataset'}
                  globalFilters={activeFiltersForWidget}
                  refreshVersion={refreshVersion}
                  editMode={editMode}
                  theme={theme}
                  onEdit={() => onEditWidget(widget)}
                  onDuplicate={() => onDuplicateWidget(widget)}
                  onDelete={() => onDeleteWidget(widget)}
                />
              </div>
            );
          })}
        </GridLayout>
      )}
    </div>
  );
}

export function DashboardView({
  dashboardId,
  datasets,
  dashboards,
  theme,
  onDashboardsChanged,
  onDashboardDeleted,
  onOpenConnectData,
  onNotify,
}: DashboardViewProps) {
  const [dashboard, setDashboard] = useState<DashboardDetail | null>(null);
  const [datasetDetails, setDatasetDetails] = useState<Record<string, DatasetDetail>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [editMode, setEditMode] = useState(false);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [refreshingLive, setRefreshingLive] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);

  // Active global filter values (session state)
  const [activeFilterValues, setActiveFilterValues] = useState<ActiveGlobalFilterMap>({});

  // Modals
  const [addWidgetOpen, setAddWidgetOpen] = useState(false);
  const [editingWidget, setEditingWidget] = useState<DashboardWidget | null>(null);
  const [customBuilderDataset, setCustomBuilderDataset] = useState<DatasetDetail | null>(null);
  const [customBuilderConfig, setCustomBuilderConfig] = useState<ChartConfig | undefined>(undefined);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const detail = await api.getDashboard(dashboardId);
      setDashboard(detail);
      setTitleDraft(detail.name);

      const uniqueDsIds = Array.from(new Set(detail.widgets.map((w) => w.datasetId)));
      const loaded = await Promise.all(
        uniqueDsIds.map((id) => api.getDataset(id).catch(() => null)),
      );
      const map: Record<string, DatasetDetail> = {};
      for (const ds of loaded) {
        if (ds) map[ds.id] = ds;
      }
      setDatasetDetails(map);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load dashboard.');
    } finally {
      setLoading(false);
    }
  }, [dashboardId]);

  useEffect(() => {
    setActiveFilterValues({});
    setEditMode(false);
    void loadDashboard();
  }, [loadDashboard]);

  const loadedDatasetList = useMemo(() => Object.values(datasetDetails), [datasetDetails]);
  const hasLiveDatasets = useMemo(
    () => loadedDatasetList.some((ds) => ds.sourceType !== 'file'),
    [loadedDatasetList],
  );

  async function persistLayout(nextLayout: Layout) {
    if (!dashboard) return;
    const payload = nextLayout.map((item: LayoutItem) => ({
      widgetId: item.i,
      layout: {
        x: item.x,
        y: item.y,
        w: item.w,
        h: item.h,
        minW: item.minW,
        minH: item.minH,
      },
    }));
    try {
      const updated = await api.saveDashboardLayouts(dashboard.id, payload);
      setDashboard(updated);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save layout.');
    }
  }

  async function handleSaveTitle() {
    if (!dashboard || !titleDraft.trim() || titleDraft.trim() === dashboard.name) {
      setEditingTitle(false);
      return;
    }
    try {
      const updated = await api.updateDashboard(dashboard.id, { name: titleDraft.trim() });
      setDashboard(updated);
      setEditingTitle(false);
      await onDashboardsChanged();
      onNotify(`Renamed dashboard to "${updated.name}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to rename dashboard.');
    }
  }

  async function handleAddGlobalFilter(def: DashboardFilterDefinition) {
    if (!dashboard) return;
    const updated = await api.updateDashboard(dashboard.id, {
      globalFilters: [...dashboard.globalFilters, def],
    });
    setDashboard(updated);
    await onDashboardsChanged();
    onNotify(`Added global filter "${def.label}"`);
  }

  async function handleRemoveGlobalFilter(filterId: string) {
    if (!dashboard) return;
    const updated = await api.updateDashboard(dashboard.id, {
      globalFilters: dashboard.globalFilters.filter((f) => f.id !== filterId),
    });
    setDashboard(updated);
    setActiveFilterValues((prev) => {
      const next = { ...prev };
      delete next[filterId];
      return next;
    });
    await onDashboardsChanged();
  }

  async function handleAddQuickWidget(datasetId: string, config: ChartConfig, subtitle?: string) {
    if (!dashboard) return;
    await api.addWidget(dashboard.id, {
      datasetId,
      title: config.title,
      subtitle: subtitle ?? config.subtitle ?? null,
      chartConfig: config,
    });
    await loadDashboard();
    await onDashboardsChanged();
    onNotify(`Added "${config.title}" to dashboard`);
  }

  async function handleDuplicateWidget(widget: DashboardWidget) {
    if (!dashboard) return;
    await api.addWidget(dashboard.id, {
      datasetId: widget.datasetId,
      title: `${widget.title} (Copy)`,
      subtitle: widget.subtitle,
      chartConfig: { ...widget.chartConfig, title: `${widget.title} (Copy)` },
    });
    await loadDashboard();
    await onDashboardsChanged();
    onNotify(`Duplicated "${widget.title}"`);
  }

  async function handleDeleteWidget(widget: DashboardWidget) {
    if (!dashboard) return;
    await api.deleteWidget(dashboard.id, widget.id);
    await loadDashboard();
    await onDashboardsChanged();
    onNotify(`Removed "${widget.title}"`);
  }

  async function handleRefreshLiveData() {
    setRefreshingLive(true);
    try {
      const liveIds = loadedDatasetList
        .filter((ds) => ds.sourceType !== 'file')
        .map((ds) => ds.id);
      if (liveIds.length > 0) {
        await Promise.all(liveIds.map((id) => api.refreshDataset(id)));
      }
      setRefreshVersion((v) => v + 1);
      onNotify(
        liveIds.length > 0
          ? `Refreshed ${liveIds.length} live data source${liveIds.length > 1 ? 's' : ''}`
          : 'Re-queried all dashboard visualizations',
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Refresh failed.');
    } finally {
      setRefreshingLive(false);
    }
  }

  async function handleDeleteDashboard() {
    if (!dashboard) return;
    if (!window.confirm(`Delete dashboard "${dashboard.name}"?`)) return;
    await api.deleteDashboard(dashboard.id);
    onNotify(`Deleted dashboard "${dashboard.name}"`);
    await onDashboardDeleted();
  }

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-sm text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
        <span>Loading dashboard...</span>
      </div>
    );
  }

  if (error || !dashboard) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-rose-600">
        {error ?? 'Dashboard not found.'}
      </div>
    );
  }

  const editingWidgetDataset = editingWidget ? datasetDetails[editingWidget.datasetId] : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Header */}
      <header className="shrink-0 border-b border-slate-200 bg-white px-6 py-3.5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            {editingTitle ? (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleSaveTitle();
                    if (e.key === 'Escape') setEditingTitle(false);
                  }}
                  className="rounded-lg border border-indigo-400 bg-white px-2.5 py-1 text-lg font-bold focus:outline-none dark:bg-slate-950"
                />
                <button
                  type="button"
                  onClick={() => void handleSaveTitle()}
                  className="rounded-lg bg-indigo-600 p-1.5 text-white hover:bg-indigo-700"
                >
                  <Check className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <>
                <h1 className="truncate text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                  {dashboard.name}
                </h1>
                <button
                  type="button"
                  onClick={() => {
                    setTitleDraft(dashboard.name);
                    setEditingTitle(true);
                  }}
                  className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
                  title="Rename dashboard"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              </>
            )}
            <span className="tabular-nums rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              {dashboard.widgets.length} widgets
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleRefreshLiveData()}
              disabled={refreshingLive}
              title={hasLiveDatasets ? 'Sync live URL/SQL datasets and refresh charts' : 'Re-query all charts'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshingLive ? 'animate-spin' : ''}`} />
              <span>{hasLiveDatasets ? 'Sync Live Data' : 'Refresh'}</span>
            </button>

            <button
              type="button"
              onClick={() => setEditMode((e) => !e)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                editMode
                  ? 'border-indigo-600 bg-indigo-600 text-white shadow-xs hover:bg-indigo-700'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
              }`}
            >
              {editMode ? <Lock className="h-3.5 w-3.5" /> : <LayoutGrid className="h-3.5 w-3.5" />}
              <span>{editMode ? 'Done Editing' : 'Edit Layout'}</span>
            </button>

            <button
              type="button"
              onClick={() => setAddWidgetOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Chart / KPI</span>
            </button>

            <button
              type="button"
              onClick={() => void handleDeleteDashboard()}
              title="Delete dashboard"
              className="rounded-lg border border-slate-200 p-1.5 text-slate-400 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600 dark:border-slate-700 dark:hover:bg-rose-950/60"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Global Filter Bar */}
      <GlobalFilterBar
        filters={dashboard.globalFilters}
        values={activeFilterValues}
        datasets={loadedDatasetList}
        editMode={editMode}
        onChangeValue={(id, val) =>
          setActiveFilterValues((prev) => ({ ...prev, [id]: val }))
        }
        onClearAllValues={() => setActiveFilterValues({})}
        onAddFilter={handleAddGlobalFilter}
        onRemoveFilter={handleRemoveGlobalFilter}
      />

      {/* Dashboard Grid Canvas */}
      <div
        className={`flex-1 overflow-y-auto p-6 ${editMode ? 'dashboard-canvas-bg' : 'bg-slate-50 dark:bg-slate-950'}`}
      >
        {dashboard.widgets.length === 0 ? (
          <div className="mx-auto mt-12 max-w-lg rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
            <LayoutGrid className="mx-auto mb-3 h-8 w-8 text-indigo-500" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              This dashboard is ready for visualizations
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Add KPI cards, smart chart suggestions, or custom visualizations from any connected
              dataset.
            </p>
            <div className="mt-5 flex justify-center gap-2.5">
              <button
                type="button"
                onClick={() => setAddWidgetOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                <Plus className="h-4 w-4" />
                <span>Add Chart / KPI</span>
              </button>
            </div>
          </div>
        ) : (
          <DashboardGridCanvas
            dashboard={dashboard}
            datasetDetails={datasetDetails}
            activeFilterValues={activeFilterValues}
            refreshVersion={refreshVersion}
            editMode={editMode}
            theme={theme}
            onPersistLayout={(layout) => void persistLayout(layout)}
            onEditWidget={(w) => setEditingWidget(w)}
            onDuplicateWidget={(w) => void handleDuplicateWidget(w)}
            onDeleteWidget={(w) => void handleDeleteWidget(w)}
          />
        )}
      </div>

      {/* Add Widget Modal */}
      <AddWidgetModal
        open={addWidgetOpen}
        datasets={datasets}
        onClose={() => setAddWidgetOpen(false)}
        onAddQuickWidget={handleAddQuickWidget}
        onOpenCustomBuilder={(ds, initialCfg) => {
          setCustomBuilderDataset(ds);
          setCustomBuilderConfig(initialCfg);
        }}
        onOpenConnectData={onOpenConnectData}
      />

      {/* Edit Existing Widget Modal */}
      {editingWidget && editingWidgetDataset && (
        <ChartEditorModal
          open={Boolean(editingWidget)}
          dataset={editingWidgetDataset}
          initialConfig={editingWidget.chartConfig}
          dashboards={dashboards}
          mode="edit-widget"
          targetDashboardId={dashboard.id}
          theme={theme}
          onClose={() => setEditingWidget(null)}
          onSaveWidget={async ({ title, subtitle, config }) => {
            await api.updateWidget(dashboard.id, editingWidget.id, {
              title,
              subtitle: subtitle ?? null,
              chartConfig: config,
            });
            await loadDashboard();
            onNotify(`Updated "${title}"`);
          }}
        />
      )}

      {/* Custom Builder from Add Widget */}
      {customBuilderDataset && (
        <ChartEditorModal
          open={Boolean(customBuilderDataset)}
          dataset={customBuilderDataset}
          initialConfig={customBuilderConfig}
          dashboards={dashboards}
          mode="pin"
          targetDashboardId={dashboard.id}
          theme={theme}
          onClose={() => {
            setCustomBuilderDataset(null);
            setCustomBuilderConfig(undefined);
          }}
          onSaveWidget={async ({ datasetId, title, subtitle, config }) => {
            await api.addWidget(dashboard.id, {
              datasetId,
              title,
              subtitle: subtitle ?? null,
              chartConfig: config,
            });
            await loadDashboard();
            await onDashboardsChanged();
            onNotify(`Added "${title}" to "${dashboard.name}"`);
          }}
        />
      )}
    </div>
  );
}
