import type { ReactNode } from 'react';
import {
  Bell,
  BookOpen,
  Database,
  FileSpreadsheet,
  Globe,
  Layers,
  LayoutDashboard,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Settings,
  Sparkles,
  Sun,
  Terminal,
} from 'lucide-react';
import type { AiSettingsPublic, DashboardSummary, DatasetSummary } from '@prism/shared';
import { isBrowserMode } from '../../api/client';

export type ActiveRoute =
  | { kind: 'home' }
  | { kind: 'dataset'; id: string }
  | { kind: 'dashboard'; id: string }
  | { kind: 'ask' }
  | { kind: 'querylab' }
  | { kind: 'recipes' }
  | { kind: 'automations' }
  | { kind: 'settings' };

interface AppShellProps {
  datasets: DatasetSummary[];
  dashboards: DashboardSummary[];
  aiSettings?: AiSettingsPublic | null;
  route: ActiveRoute;
  theme: 'light' | 'dark';
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  onToggleTheme: () => void;
  onNavigate: (route: ActiveRoute) => void;
  onOpenConnect: (tab?: 'file' | 'url' | 'sql' | 'curate') => void;
  onCreateDashboard: () => void;
  children: ReactNode;
}

function SourceIcon({ type }: { type: DatasetSummary['sourceType'] }) {
  if (type === 'file') return <FileSpreadsheet className="h-4 w-4 shrink-0 text-emerald-500" />;
  if (type === 'url') return <Globe className="h-4 w-4 shrink-0 text-rose-500" />;
  if (type === 'virtual') return <Layers className="h-4 w-4 shrink-0 text-violet-500" />;
  return <Database className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />;
}

function formatCompactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

export function AppShell({
  datasets,
  dashboards,
  aiSettings,
  route,
  theme,
  sidebarCollapsed,
  onToggleSidebar,
  onToggleTheme,
  onNavigate,
  onOpenConnect,
  onCreateDashboard,
  children,
}: AppShellProps) {
  return (
    <div className="flex h-full w-full overflow-hidden bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Sidebar */}
      <aside
        className={`flex h-full shrink-0 flex-col border-r border-slate-200/80 bg-white transition-[width] duration-200 dark:border-slate-800 dark:bg-slate-900 ${
          sidebarCollapsed ? 'w-16' : 'w-68'
        }`}
      >
        {/* Brand Header */}
        <div className="flex h-14 items-center justify-between border-b border-slate-200/80 px-3 dark:border-slate-800">
          <button
            type="button"
            onClick={() => onNavigate({ kind: 'home' })}
            className="flex items-center gap-2.5 overflow-hidden text-left focus:outline-none"
            title="Prism Analytics Home"
          >
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#1f5bf5] to-[#4b92ff] text-white shadow-sm shadow-indigo-500/25">
              <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.2">
                <polygon points="12 3 21 19 3 19 12 3" />
                <line x1="12" y1="3" x2="12" y2="19" strokeOpacity="0.6" />
              </svg>
            </div>
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold tracking-tight">Prism Analytics</div>
                <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">
                  Open Data Studio
                </div>
              </div>
            )}
          </button>

          <button
            type="button"
            onClick={onToggleSidebar}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
        </div>

        {/* Connect CTA & Query Lab */}
        <div className="space-y-1.5 p-3">
          <button
            type="button"
            onClick={() => onOpenConnect('file')}
            className={`flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#1f5bf5] to-[#2e78ff] font-medium text-white shadow-sm shadow-indigo-500/20 transition hover:from-[#1746cc] hover:to-[#1f5bf5] active:scale-[0.99] ${
              sidebarCollapsed ? 'h-9 px-0' : 'px-3 py-2 text-sm'
            }`}
            title="Connect a new dataset"
          >
            <Plus className="h-4 w-4 shrink-0" />
            {!sidebarCollapsed && <span>Connect Data</span>}
          </button>

          <button
            type="button"
            onClick={() => onNavigate({ kind: 'ask' })}
            className={`flex w-full items-center gap-2 rounded-xl border font-medium transition ${
              sidebarCollapsed ? 'h-9 justify-center px-0' : 'px-3 py-1.5 text-xs'
            } ${
              route.kind === 'ask'
                ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-500/70 dark:bg-indigo-950/60 dark:text-indigo-300'
                : 'border-slate-200 bg-slate-50/70 text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
            title="Ask Your Data Copilot (Zero-Hallucination SQL & Charts)"
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-indigo-500" />
            {!sidebarCollapsed && <span>Ask Your Data</span>}
          </button>

          <button
            type="button"
            onClick={() => onNavigate({ kind: 'querylab' })}
            className={`flex w-full items-center gap-2 rounded-xl border font-medium transition ${
              sidebarCollapsed ? 'h-9 justify-center px-0' : 'px-3 py-1.5 text-xs'
            } ${
              route.kind === 'querylab'
                ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-500/70 dark:bg-indigo-950/60 dark:text-indigo-300'
                : 'border-slate-200 bg-slate-50/70 text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
            title="SQL / DuckDB Query Lab & Multi-Dataset Joins"
          >
            <Terminal className="h-3.5 w-3.5 shrink-0" />
            {!sidebarCollapsed && <span>SQL Query Lab</span>}
          </button>

          <button
            type="button"
            onClick={() => onNavigate({ kind: 'recipes' })}
            className={`flex w-full items-center gap-2 rounded-xl border font-medium transition ${
              sidebarCollapsed ? 'h-9 justify-center px-0' : 'px-3 py-1.5 text-xs'
            } ${
              route.kind === 'recipes'
                ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-500/70 dark:bg-indigo-950/60 dark:text-indigo-300'
                : 'border-slate-200 bg-slate-50/70 text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
            title="Reusable Zero-Token Curation Recipes"
          >
            <BookOpen className="h-3.5 w-3.5 shrink-0" />
            {!sidebarCollapsed && <span>Curation Recipes</span>}
          </button>

          <button
            type="button"
            onClick={() => onNavigate({ kind: 'automations' })}
            className={`flex w-full items-center gap-2 rounded-xl border font-medium transition ${
              sidebarCollapsed ? 'h-9 justify-center px-0' : 'px-3 py-1.5 text-xs'
            } ${
              route.kind === 'automations'
                ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:border-indigo-500/70 dark:bg-indigo-950/60 dark:text-indigo-300'
                : 'border-slate-200 bg-slate-50/70 text-slate-700 hover:bg-slate-100 dark:border-slate-800 dark:bg-slate-800/50 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
            title="Scheduled Refreshes & Metric Alerts"
          >
            <Bell className="h-3.5 w-3.5 shrink-0" />
            {!sidebarCollapsed && <span>Schedules &amp; Alerts</span>}
          </button>
        </div>

        {/* Nav lists */}
        <div className="flex-1 space-y-5 overflow-y-auto px-2.5 pb-4">
          {/* Dashboards */}
          <div>
            {!sidebarCollapsed && (
              <div className="mb-1.5 flex items-center justify-between px-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  Dashboards
                </span>
                <button
                  type="button"
                  onClick={onCreateDashboard}
                  className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400"
                  title="New Dashboard"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            <div className="space-y-0.5">
              {dashboards.length === 0 && !sidebarCollapsed && (
                <button
                  type="button"
                  onClick={onCreateDashboard}
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-300"
                >
                  <LayoutDashboard className="h-3.5 w-3.5" />
                  <span>Create your first dashboard</span>
                </button>
              )}
              {dashboards.map((dash) => {
                const active = route.kind === 'dashboard' && route.id === dash.id;
                return (
                  <button
                    key={dash.id}
                    type="button"
                    onClick={() => onNavigate({ kind: 'dashboard', id: dash.id })}
                    title={dash.name}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-sm transition ${
                      active
                        ? 'bg-indigo-50 font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                        : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <LayoutDashboard
                      className={`h-4 w-4 shrink-0 ${
                        active ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400'
                      }`}
                    />
                    {!sidebarCollapsed && (
                      <>
                        <span className="min-w-0 flex-1 truncate">{dash.name}</span>
                        <span className="tabular-nums rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                          {dash.widgetCount}
                        </span>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Datasets */}
          <div>
            {!sidebarCollapsed && (
              <div className="mb-1.5 flex items-center justify-between px-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  Datasets ({datasets.length})
                </span>
                <button
                  type="button"
                  onClick={() => onOpenConnect('file')}
                  className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-slate-800 dark:hover:text-indigo-400"
                  title="Connect Dataset"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            <div className="space-y-0.5">
              {datasets.length === 0 && !sidebarCollapsed && (
                <div className="px-2 py-1.5 text-xs text-slate-400 dark:text-slate-500">
                  No datasets connected yet
                </div>
              )}
              {datasets.map((ds) => {
                const active = route.kind === 'dataset' && route.id === ds.id;
                return (
                  <button
                    key={ds.id}
                    type="button"
                    onClick={() => onNavigate({ kind: 'dataset', id: ds.id })}
                    title={`${ds.name} (${ds.rowCount.toLocaleString()} rows)`}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-sm transition ${
                      active
                        ? 'bg-indigo-50 font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                        : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <SourceIcon type={ds.sourceType} />
                    {!sidebarCollapsed && (
                      <>
                        <span className="min-w-0 flex-1 truncate">{ds.name}</span>
                        <span className="tabular-nums rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                          {formatCompactCount(ds.rowCount)}
                        </span>
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="space-y-1 border-t border-slate-200/80 p-2.5 dark:border-slate-800">
          {isBrowserMode() && !sidebarCollapsed && (
            <button
              type="button"
              onClick={() => onNavigate({ kind: 'settings' })}
              className="mb-1 flex w-full items-center justify-between rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] font-medium text-amber-800 transition hover:bg-amber-100 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-300 dark:hover:bg-amber-950/70"
              title="Running in Browser-Only Mode (CSV/JSON analytics locally in browser). Click to configure an optional Remote Backend URL in Settings."
            >
              <span className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-amber-500" />
                Browser Mode
              </span>
              <span className="text-[10px] underline">Connect API</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onNavigate({ kind: 'settings' })}
            className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition ${
              sidebarCollapsed ? 'justify-center' : 'justify-between'
            } ${
              route.kind === 'settings'
                ? 'bg-indigo-50 font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
            title="Workspace, AI & Connections Settings"
          >
            <span className="flex items-center gap-2">
              <Settings className="h-4 w-4 shrink-0" />
              {!sidebarCollapsed && <span>Settings</span>}
            </span>
            {!sidebarCollapsed && aiSettings && (
              <span className="max-w-[92px] truncate rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold capitalize text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {aiSettings.provider === 'custom_openai' ? 'custom' : aiSettings.provider}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            className="flex w-full items-center justify-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-600 transition hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            title="Switch color theme"
          >
            {theme === 'dark' ? (
              <>
                <Sun className="h-4 w-4 text-amber-400" />
                {!sidebarCollapsed && <span>Light Mode</span>}
              </>
            ) : (
              <>
                <Moon className="h-4 w-4 text-slate-500" />
                {!sidebarCollapsed && <span>Dark Mode</span>}
              </>
            )}
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">{children}</main>
    </div>
  );
}
