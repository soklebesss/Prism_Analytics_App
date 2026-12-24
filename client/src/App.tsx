import { useCallback, useEffect, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import type {
  AiSettingsPublic,
  DashboardDetail,
  DashboardSummary,
  DatasetDetail,
  DatasetSummary,
  WorkspaceSettings,
} from '@prism/shared';
import { api } from './api/client';
import { setWorkspaceFormatting } from './components/charts/formatters';
import { AppShell, type ActiveRoute } from './components/layout/AppShell';
import { EmptyWorkspace } from './components/layout/EmptyWorkspace';
import { ConnectDataModal, type ConnectorTab } from './components/connectors/ConnectDataModal';
import { DatasetWorkspace } from './components/datasets/DatasetWorkspace';
import { DashboardView } from './components/dashboards/DashboardView';
import { AskDataView } from './components/ai/AskDataView';
import { QueryLabView } from './components/querylab/QueryLabView';
import { RecipesView } from './components/curation/RecipesView';
import { AutomationView } from './components/automation/AutomationView';
import { SettingsView } from './components/settings/SettingsView';

function parseHashRoute(): ActiveRoute {
  const hash = window.location.hash.replace(/^#/, '');
  if (hash === '/settings' || hash.startsWith('/settings?')) return { kind: 'settings' };
  if (hash === '/ask' || hash.startsWith('/ask?')) return { kind: 'ask' };
  if (hash === '/query-lab' || hash.startsWith('/query-lab?')) return { kind: 'querylab' };
  if (hash === '/recipes' || hash.startsWith('/recipes?')) return { kind: 'recipes' };
  if (hash === '/automations' || hash.startsWith('/automations?')) return { kind: 'automations' };
  const dsMatch = hash.match(/^\/datasets\/([^/?#]+)/);
  if (dsMatch?.[1]) return { kind: 'dataset', id: decodeURIComponent(dsMatch[1]) };
  const dbMatch = hash.match(/^\/dashboards\/([^/?#]+)/);
  if (dbMatch?.[1]) return { kind: 'dashboard', id: decodeURIComponent(dbMatch[1]) };
  return { kind: 'home' };
}

function writeHashRoute(route: ActiveRoute) {
  const target =
    route.kind === 'settings'
      ? '#/settings'
      : route.kind === 'ask'
        ? '#/ask'
        : route.kind === 'querylab'
        ? '#/query-lab'
        : route.kind === 'recipes'
          ? '#/recipes'
          : route.kind === 'automations'
            ? '#/automations'
            : route.kind === 'dataset'
              ? `#/datasets/${encodeURIComponent(route.id)}`
              : route.kind === 'dashboard'
                ? `#/dashboards/${encodeURIComponent(route.id)}`
                : '#/';
  if (window.location.hash !== target) {
    window.location.hash = target;
  }
}

export function App() {
  const [datasets, setDatasets] = useState<DatasetSummary[]>([]);
  const [dashboards, setDashboards] = useState<DashboardSummary[]>([]);
  const [aiSettings, setAiSettings] = useState<AiSettingsPublic | null>(null);
  const [workspaceSettings, setWorkspaceSettings] = useState<WorkspaceSettings | null>(null);
  const [loadingWorkspace, setLoadingWorkspace] = useState(true);
  const [route, setRoute] = useState<ActiveRoute>(() => parseHashRoute());
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('prism-theme-v2');
    if (saved === 'dark' || saved === 'light') return saved;
    return 'light';
  });

  const [connectOpen, setConnectOpen] = useState(false);
  const [connectTab, setConnectTab] = useState<ConnectorTab>('file');
  const [createDashOpen, setCreateDashOpen] = useState(false);
  const [newDashName, setNewDashName] = useState('');
  const [creatingDash, setCreatingDash] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Sync dark class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    localStorage.setItem('prism-theme-v2', theme);
  }, [theme]);

  // Sync browser hash navigation
  useEffect(() => {
    const onHashChange = () => setRoute(parseHashRoute());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const showToast = useCallback((message: string) => {
    setToast(message);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const refreshLists = useCallback(async () => {
    try {
      const [dsList, dbList, aiRes, wsRes] = await Promise.all([
        api.listDatasets(),
        api.listDashboards(),
        api.getAiSettings().catch(() => null),
        api.getWorkspaceSettings().catch(() => null),
      ]);
      setDatasets(dsList);
      setDashboards(dbList);
      if (aiRes) setAiSettings(aiRes.settings);
      if (wsRes) {
        setWorkspaceSettings(wsRes);
        setWorkspaceFormatting(wsRes);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to load workspace.');
    } finally {
      setLoadingWorkspace(false);
    }
  }, [showToast]);

  useEffect(() => {
    void refreshLists();
  }, [refreshLists]);

  function navigate(next: ActiveRoute) {
    setRoute(next);
    writeHashRoute(next);
  }

  function openConnect(tab: ConnectorTab = 'file') {
    setConnectTab(tab);
    setConnectOpen(true);
  }

  async function handleDatasetConnected(dataset: DatasetDetail) {
    setConnectOpen(false);
    await refreshLists();
    navigate({ kind: 'dataset', id: dataset.id });
    showToast(`Connected "${dataset.name}" (${dataset.rowCount.toLocaleString()} rows)`);
  }

  async function handleCreateDashboardSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!newDashName.trim()) return;
    setCreatingDash(true);
    try {
      const created = await api.createDashboard({ name: newDashName.trim() });
      setCreateDashOpen(false);
      setNewDashName('');
      await refreshLists();
      navigate({ kind: 'dashboard', id: created.id });
      showToast(`Created dashboard "${created.name}"`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to create dashboard.');
    } finally {
      setCreatingDash(false);
    }
  }

  async function handleDashboardCreatedOrUpdated(dashboard: DashboardDetail) {
    await refreshLists();
    navigate({ kind: 'dashboard', id: dashboard.id });
  }

  async function handleDatasetDeleted() {
    await refreshLists();
    navigate({ kind: 'home' });
  }

  async function handleDashboardDeleted() {
    await refreshLists();
    navigate({ kind: 'home' });
  }

  return (
    <AppShell
      datasets={datasets}
      dashboards={dashboards}
      aiSettings={aiSettings}
      route={route}
      theme={theme}
      sidebarCollapsed={sidebarCollapsed}
      onToggleSidebar={() => setSidebarCollapsed((c) => !c)}
      onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
      onNavigate={navigate}
      onOpenConnect={openConnect}
      onCreateDashboard={() => setCreateDashOpen(true)}
    >
      {loadingWorkspace ? (
        <div className="flex flex-1 items-center justify-center gap-2 text-sm text-slate-500">
          <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
          <span>Loading workspace...</span>
        </div>
      ) : route.kind === 'settings' ? (
        <SettingsView
          workspaceSettings={workspaceSettings}
          onAiSettingsUpdated={(next) => setAiSettings(next)}
          onWorkspaceSettingsUpdated={(next) => {
            setWorkspaceSettings(next);
            setWorkspaceFormatting(next);
          }}
          onWorkspaceRestored={() => void refreshLists()}
          onNotify={showToast}
        />
      ) : route.kind === 'ask' ? (
        <AskDataView
          datasets={datasets}
          dashboards={dashboards}
          aiSettings={aiSettings}
          theme={theme}
          onDashboardCreatedOrUpdated={handleDashboardCreatedOrUpdated}
          onNotify={showToast}
        />
      ) : route.kind === 'querylab' ? (
        <QueryLabView
          dashboards={dashboards}
          onDatasetCreated={async (ds) => {
            await refreshLists();
            navigate({ kind: 'dataset', id: ds.id });
          }}
          onDashboardCreatedOrUpdated={handleDashboardCreatedOrUpdated}
          onNotify={showToast}
        />
      ) : route.kind === 'recipes' ? (
        <RecipesView
          datasets={datasets}
          onDatasetCreated={async (ds) => {
            await refreshLists();
            navigate({ kind: 'dataset', id: ds.id });
          }}
          onNotify={showToast}
        />
      ) : route.kind === 'automations' ? (
        <AutomationView datasets={datasets} onNotify={showToast} />
      ) : route.kind === 'home' ? (
        <EmptyWorkspace
          datasets={datasets}
          dashboards={dashboards}
          onOpenConnect={openConnect}
          onSelectDataset={(id) => navigate({ kind: 'dataset', id })}
          onSelectDashboard={(id) => navigate({ kind: 'dashboard', id })}
          onCreateDashboard={() => setCreateDashOpen(true)}
        />
      ) : route.kind === 'dataset' ? (
        <DatasetWorkspace
          datasetId={route.id}
          dashboards={dashboards}
          theme={theme}
          onDatasetChanged={refreshLists}
          onDatasetCreated={async (ds) => {
            await refreshLists();
            navigate({ kind: 'dataset', id: ds.id });
          }}
          onDatasetDeleted={handleDatasetDeleted}
          onDashboardCreatedOrUpdated={handleDashboardCreatedOrUpdated}
          onNotify={showToast}
        />
      ) : (
        <DashboardView
          dashboardId={route.id}
          datasets={datasets}
          dashboards={dashboards}
          theme={theme}
          onDashboardsChanged={refreshLists}
          onDashboardDeleted={handleDashboardDeleted}
          onOpenConnectData={() => openConnect('file')}
          onNotify={showToast}
        />
      )}

      {/* Connect Data Wizard Modal */}
      <ConnectDataModal
        open={connectOpen}
        initialTab={connectTab}
        onClose={() => setConnectOpen(false)}
        onConnected={handleDatasetConnected}
        onOpenSettings={() => {
          setConnectOpen(false);
          navigate({ kind: 'settings' });
        }}
      />

      {/* New Dashboard Modal */}
      {createDashOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-semibold">Create New Dashboard</h2>
              <button
                type="button"
                onClick={() => setCreateDashOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreateDashboardSubmit} className="space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Dashboard Name
                </label>
                <input
                  type="text"
                  autoFocus
                  required
                  value={newDashName}
                  onChange={(e) => setNewDashName(e.target.value)}
                  placeholder="e.g. Executive Sales Overview"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setCreateDashOpen(false)}
                  className="rounded-lg px-3.5 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creatingDash || !newDashName.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {creatingDash && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>Create Dashboard</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div className="fixed right-5 bottom-5 z-50 flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-900 px-4 py-2.5 text-sm font-medium text-white shadow-lg dark:border-slate-700 dark:bg-slate-800">
          <span>{toast}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-slate-400 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
    </AppShell>
  );
}
export default App;
