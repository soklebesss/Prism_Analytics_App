import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  Download,
  HardDrive,
  KeyRound,
  Loader2,
  PlugZap,
  Plus,
  RefreshCw,
  Save,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  AiSettingsPublic,
  ColorPaletteId,
  DateFormatPreference,
  RestAuthType,
  SavedConnectionConfig,
  SavedConnectionKind,
  SavedConnectionPublic,
  SavedConnectionTestResult,
  StorageUsageReport,
  WorkspaceBackupBundle,
  WorkspaceSettings,
} from '@prism/shared';
import {
  api,
  getStoredApiBaseUrl,
  isBrowserMode,
  setApiBaseUrl,
} from '../../api/client';
import { COLOR_PALETTES, PALETTE_LABELS } from '../charts/formatters';
import { AiSettingsView } from './AiSettingsView';
import { ApiTokensPanel } from './ApiTokensPanel';

type SettingsTab = 'ai' | 'general' | 'connections' | 'tokens' | 'storage';

interface SettingsViewProps {
  workspaceSettings: WorkspaceSettings | null;
  onAiSettingsUpdated: (settings: AiSettingsPublic) => void;
  onWorkspaceSettingsUpdated: (settings: WorkspaceSettings) => void;
  onWorkspaceRestored: () => void;
  onNotify: (message: string) => void;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function SettingsView({
  workspaceSettings,
  onAiSettingsUpdated,
  onWorkspaceSettingsUpdated,
  onWorkspaceRestored,
  onNotify,
}: SettingsViewProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(() =>
    isBrowserMode() ? 'general' : 'ai',
  );
  const [backendUrlInput, setBackendUrlInput] = useState<string>(() => getStoredApiBaseUrl());
  const [testingBackend, setTestingBackend] = useState(false);
  const [backendStatus, setBackendStatus] = useState<string | null>(null);

  // ---- General & Formatting State ----
  const [ws, setWs] = useState<WorkspaceSettings | null>(workspaceSettings);
  const [savingWs, setSavingWs] = useState(false);

  // ---- Connections Vault State ----
  const [connections, setConnections] = useState<SavedConnectionPublic[]>([]);
  const [loadingConns, setLoadingConns] = useState(false);
  const [connName, setConnName] = useState('');
  const [connKind, setConnKind] = useState<SavedConnectionKind>('postgres');
  const [connDesc, setConnDesc] = useState('');
  const [connHost, setConnHost] = useState('localhost');
  const [connPort, setConnPort] = useState('5432');
  const [connDb, setConnDb] = useState('');
  const [connUser, setConnUser] = useState('');
  const [connPassword, setConnPassword] = useState('');
  const [connSsl, setConnSsl] = useState(false);
  const [connSqlitePath, setConnSqlitePath] = useState('');
  const [connBaseUrl, setConnBaseUrl] = useState('');
  const [connAuthType, setConnAuthType] = useState<RestAuthType>('bearer');
  const [connBearerToken, setConnBearerToken] = useState('');
  const [connApiKeyHeader, setConnApiKeyHeader] = useState('X-API-Key');
  const [connApiKeyValue, setConnApiKeyValue] = useState('');
  const [connBasicUser, setConnBasicUser] = useState('');
  const [connBasicPass, setConnBasicPass] = useState('');
  const [savingConn, setSavingConn] = useState(false);
  const [testingConnId, setTestingConnId] = useState<string | null>(null);
  const [connTestResults, setConnTestResults] = useState<Record<string, SavedConnectionTestResult>>(
    {},
  );

  // ---- Storage & Backup State ----
  const [storage, setStorage] = useState<StorageUsageReport | null>(null);
  const [loadingStorage, setLoadingStorage] = useState(false);
  const [cleaningStorage, setCleaningStorage] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (workspaceSettings) {
      setWs(workspaceSettings);
    } else {
      api
        .getWorkspaceSettings()
        .then((s) => {
          setWs(s);
          onWorkspaceSettingsUpdated(s);
        })
        .catch(() => {});
    }
  }, [workspaceSettings, onWorkspaceSettingsUpdated]);

  async function refreshConnections() {
    setLoadingConns(true);
    try {
      const list = await api.listConnections();
      setConnections(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load saved connections.');
    } finally {
      setLoadingConns(false);
    }
  }

  async function refreshStorage() {
    setLoadingStorage(true);
    try {
      const rep = await api.getStorageUsage();
      setStorage(rep);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to inspect storage usage.');
    } finally {
      setLoadingStorage(false);
    }
  }

  useEffect(() => {
    setError(null);
    if (activeTab === 'connections') void refreshConnections();
    if (activeTab === 'storage') void refreshStorage();
  }, [activeTab]);

  async function handleSaveWorkspace(e: React.FormEvent) {
    e.preventDefault();
    if (!ws) return;
    setSavingWs(true);
    setError(null);
    try {
      const { updatedAt: _u, ...payload } = ws;
      const saved = await api.updateWorkspaceSettings(payload);
      setWs(saved);
      onWorkspaceSettingsUpdated(saved);
      onNotify('Saved workspace formatting & curation defaults');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save workspace settings.');
    } finally {
      setSavingWs(false);
    }
  }

  async function handleCreateConnection(e: React.FormEvent) {
    e.preventDefault();
    if (!connName.trim()) return;
    setSavingConn(true);
    setError(null);
    try {
      let config: SavedConnectionConfig = {};
      if (connKind === 'postgres' || connKind === 'mysql') {
        config = {
          host: connHost.trim() || 'localhost',
          port: Number(connPort) || (connKind === 'postgres' ? 5432 : 3306),
          database: connDb.trim() || undefined,
          user: connUser.trim() || undefined,
          password: connPassword || undefined,
          ssl: connSsl,
        };
      } else if (connKind === 'sqlite') {
        config = { sqlitePath: connSqlitePath.trim() };
      } else {
        config = {
          baseUrl: connBaseUrl.trim() || undefined,
          authType: connAuthType,
          bearerToken: connAuthType === 'bearer' ? connBearerToken.trim() || undefined : undefined,
          apiKeyHeader:
            connAuthType === 'api_key' ? connApiKeyHeader.trim() || 'X-API-Key' : undefined,
          apiKeyValue:
            connAuthType === 'api_key' ? connApiKeyValue.trim() || undefined : undefined,
          basicUsername: connAuthType === 'basic' ? connBasicUser.trim() || undefined : undefined,
          basicPassword: connAuthType === 'basic' ? connBasicPass || undefined : undefined,
        };
      }
      await api.createConnection({
        name: connName.trim(),
        kind: connKind,
        description: connDesc.trim() || null,
        config,
      });
      setConnName('');
      setConnDesc('');
      setConnPassword('');
      setConnBearerToken('');
      setConnApiKeyValue('');
      setConnBasicPass('');
      await refreshConnections();
      onNotify('Saved encrypted connection profile');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create connection.');
    } finally {
      setSavingConn(false);
    }
  }

  async function handleTestSavedConnection(id: string) {
    setTestingConnId(id);
    try {
      const res = await api.testConnection(id);
      setConnTestResults((prev) => ({ ...prev, [id]: res }));
    } catch (err) {
      setConnTestResults((prev) => ({
        ...prev,
        [id]: {
          ok: false,
          latencyMs: 0,
          detail: err instanceof Error ? err.message : 'Test failed.',
        },
      }));
    } finally {
      setTestingConnId(null);
    }
  }

  async function handleDeleteConnection(id: string) {
    try {
      await api.deleteConnection(id);
      await refreshConnections();
      onNotify('Removed saved connection');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete connection.');
    }
  }

  async function handleCleanupStorage() {
    setCleaningStorage(true);
    setError(null);
    try {
      const res = await api.cleanupStorage({
        purgeOrphanedJobs: true,
        purgeOlderThanDays: ws?.retentionDays && ws.retentionDays > 0 ? ws.retentionDays : undefined,
        vacuum: true,
      });
      setStorage(res.storage);
      onNotify(
        `Cleaned ${res.result.deletedJobs} orphaned job(s), freed ${formatBytes(res.result.freedBytes)}${res.result.vacuumed ? ' & vacuumed SQLite' : ''}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Storage cleanup failed.');
    } finally {
      setCleaningStorage(false);
    }
  }

  async function handleExportBackup() {
    setError(null);
    try {
      const bundle = await api.exportWorkspaceBackup();
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `prism-workspace-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      onNotify(`Exported backup (${bundle.dashboards.length} dashboards, zero secrets included)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export backup.');
    }
  }

  async function handleRestoreBackupFile(file: File | null) {
    if (!file) return;
    setRestoring(true);
    setError(null);
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw) as WorkspaceBackupBundle;
      const res = await api.restoreWorkspaceBackup(parsed);
      setWs(res.settings);
      onWorkspaceSettingsUpdated(res.settings);
      onWorkspaceRestored();
      onNotify(
        `Restored backup: ${res.result.dashboardsImported} dashboard(s), ${res.result.widgetsImported} widget(s)` +
          (res.result.widgetsSkipped > 0
            ? ` (${res.result.widgetsSkipped} skipped — missing datasets)`
            : ''),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid workspace backup JSON.');
    } finally {
      setRestoring(false);
      if (restoreInputRef.current) restoreInputRef.current.value = '';
    }
  }

  const tabs: Array<{ id: SettingsTab; label: string; icon: typeof Sparkles }> = [
    { id: 'ai', label: 'AI Providers & Usage', icon: Sparkles },
    { id: 'general', label: 'General & Formatting', icon: Sliders },
    { id: 'connections', label: 'Connections Vault', icon: KeyRound },
    { id: 'tokens', label: 'API Tokens', icon: PlugZap },
    { id: 'storage', label: 'Storage & Backup', icon: HardDrive },
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Unified Settings Header + Tabs */}
      <header className="shrink-0 border-b border-slate-200 bg-white px-6 pt-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto max-w-4xl">
          <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
            Workspace &amp; Platform Settings
          </h1>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Manage Cloud/Local AI providers, failover &amp; usage, locale/formatting defaults,
            encrypted connections, and local storage backups.
          </p>

          <div className="mt-4 flex flex-wrap gap-1">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-xs font-semibold transition ${
                    active
                      ? 'border-indigo-600 text-indigo-700 dark:border-indigo-400 dark:text-indigo-300'
                      : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* Active Tab Content */}
      {activeTab === 'ai' ? (
        <AiSettingsView
          embedded
          onSettingsUpdated={onAiSettingsUpdated}
          onNotify={onNotify}
        />
      ) : (
        <div className="flex-1 overflow-y-auto px-6 py-6">
          <div className="mx-auto max-w-4xl space-y-5">
            {error && (
              <div className="flex items-start gap-2 rounded-2xl border border-rose-300 bg-rose-50 p-3.5 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {/* TAB 2: GENERAL & FORMATTING */}
            {activeTab === 'general' && ws && (
              <form onSubmit={handleSaveWorkspace} className="space-y-5">
                <section className="prism-card space-y-3 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Backend Server Connection
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {isBrowserMode()
                          ? 'Currently running in Browser-Only Mode (CSV/JSON uploads, charts, and dashboards run locally in your browser). Connect a hosted Prism backend URL to unlock SQL databases, DuckDB Query Lab, AI Curation, and Alerts.'
                          : 'Leave blank to use the same-origin backend server, or point to a remote Prism Analytics server URL.'}
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        isBrowserMode()
                          ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                          : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                      }`}
                    >
                      {isBrowserMode() ? 'Browser-Only Mode' : 'Connected to Backend'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="url"
                      value={backendUrlInput}
                      onChange={(e) => setBackendUrlInput(e.target.value)}
                      placeholder="https://your-prism-backend.example.com (optional)"
                      className="min-w-[260px] flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                    <button
                      type="button"
                      disabled={testingBackend || !backendUrlInput.trim()}
                      onClick={async () => {
                        setTestingBackend(true);
                        setBackendStatus(null);
                        try {
                          const target = backendUrlInput.trim().replace(/\/+$/, '');
                          const r = await fetch(`${target}/api/health`);
                          if (!r.ok) throw new Error(`HTTP ${r.status}`);
                          setBackendStatus('Backend reachable! Click "Save & Reload" to switch.');
                        } catch (err) {
                          setBackendStatus(
                            `Connection failed: ${err instanceof Error ? err.message : 'Unable to reach server'}`,
                          );
                        } finally {
                          setTestingBackend(false);
                        }
                      }}
                      className="rounded-xl border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      {testingBackend ? 'Testing...' : 'Test URL'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setApiBaseUrl(backendUrlInput);
                        onNotify(
                          backendUrlInput.trim()
                            ? 'Saved Remote Backend URL. Reloading...'
                            : 'Cleared Remote Backend URL. Reloading...',
                        );
                        window.setTimeout(() => window.location.reload(), 300);
                      }}
                      className="rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                    >
                      Save &amp; Reload
                    </button>
                  </div>
                  {backendStatus && (
                    <p className="text-xs text-slate-600 dark:text-slate-300">{backendStatus}</p>
                  )}
                </section>

                <section className="prism-card space-y-4 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Locale, Currency &amp; Calendar Defaults
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Applied across chart tooltips, KPI cards, axis ticks, and fiscal calendars.
                    </p>
                  </div>

                  <div className="grid gap-4 sm:grid-cols-3">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Number Locale
                      </label>
                      <select
                        value={ws.locale}
                        onChange={(e) => setWs({ ...ws, locale: e.target.value })}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                      >
                        <option value="en-US">English (US) — 1,234.56</option>
                        <option value="en-GB">English (UK) — 1,234.56</option>
                        <option value="de-DE">German (DE) — 1.234,56</option>
                        <option value="fr-FR">French (FR) — 1 234,56</option>
                        <option value="el-GR">Greek (GR) — 1.234,56</option>
                        <option value="ja-JP">Japanese (JP) — 1,234.56</option>
                      </select>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Default Currency Symbol
                      </label>
                      <select
                        value={ws.defaultCurrency}
                        onChange={(e) => setWs({ ...ws, defaultCurrency: e.target.value })}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                      >
                        <option value="$">$ (USD)</option>
                        <option value="€">€ (EUR)</option>
                        <option value="£">£ (GBP)</option>
                        <option value="¥">¥ (JPY / CNY)</option>
                        <option value="CHF ">CHF</option>
                      </select>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Decimal Precision
                      </label>
                      <select
                        value={ws.decimalPrecision}
                        onChange={(e) => setWs({ ...ws, decimalPrecision: Number(e.target.value) })}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                      >
                        {[0, 1, 2, 3, 4].map((n) => (
                          <option key={n} value={n}>
                            Up to {n} decimal{n === 1 ? '' : 's'}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Date Format
                      </label>
                      <select
                        value={ws.dateFormat}
                        onChange={(e) =>
                          setWs({ ...ws, dateFormat: e.target.value as DateFormatPreference })
                        }
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                      >
                        <option value="iso">ISO (YYYY-MM-DD)</option>
                        <option value="us">US (MM/DD/YYYY)</option>
                        <option value="eu">EU (DD/MM/YYYY)</option>
                      </select>
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Timezone
                      </label>
                      <input
                        type="text"
                        value={ws.timezone}
                        onChange={(e) => setWs({ ...ws, timezone: e.target.value })}
                        placeholder="UTC or Europe/Athens"
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Fiscal Year Starts In
                      </label>
                      <select
                        value={ws.fiscalYearStartMonth}
                        onChange={(e) =>
                          setWs({ ...ws, fiscalYearStartMonth: Number(e.target.value) })
                        }
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                      >
                        {MONTHS.map((m, idx) => (
                          <option key={m} value={idx + 1}>
                            {m} (Q1)
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </section>

                <section className="prism-card space-y-4 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Chart Defaults &amp; Accessible Palettes
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Set workspace-wide palette defaults (including colorblind-safe palettes) and
                      chart rendering behavior.
                    </p>
                  </div>

                  <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    {(Object.keys(COLOR_PALETTES) as ColorPaletteId[]).map((pid) => {
                      const selected = ws.defaultPalette === pid;
                      return (
                        <button
                          key={pid}
                          type="button"
                          onClick={() => setWs({ ...ws, defaultPalette: pid })}
                          className={`rounded-2xl border p-3 text-left transition ${
                            selected
                              ? 'border-indigo-500 bg-indigo-50/60 ring-2 ring-indigo-500/15 dark:border-indigo-500 dark:bg-indigo-950/40'
                              : 'border-slate-200 hover:border-slate-300 dark:border-slate-800'
                          }`}
                        >
                          <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                            {PALETTE_LABELS[pid]}
                          </div>
                          <div className="mt-2 flex gap-1">
                            {COLOR_PALETTES[pid].slice(0, 6).map((hex) => (
                              <span
                                key={hex}
                                className="h-3.5 flex-1 rounded-full"
                                style={{ backgroundColor: hex }}
                              />
                            ))}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  <div className="grid gap-3 pt-1 sm:grid-cols-2 lg:grid-cols-4">
                    <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium dark:border-slate-800">
                      <input
                        type="checkbox"
                        checked={ws.compactNumbers}
                        onChange={(e) => setWs({ ...ws, compactNumbers: e.target.checked })}
                      />
                      <span>Compact K / M / B</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium dark:border-slate-800">
                      <input
                        type="checkbox"
                        checked={ws.defaultShowGridlines}
                        onChange={(e) => setWs({ ...ws, defaultShowGridlines: e.target.checked })}
                      />
                      <span>Show Gridlines</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium dark:border-slate-800">
                      <input
                        type="checkbox"
                        checked={ws.defaultShowLabels}
                        onChange={(e) => setWs({ ...ws, defaultShowLabels: e.target.checked })}
                      />
                      <span>Show Data Labels</span>
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-xs font-medium dark:border-slate-800">
                      <input
                        type="checkbox"
                        checked={ws.defaultSmoothLine}
                        onChange={(e) => setWs({ ...ws, defaultSmoothLine: e.target.checked })}
                      />
                      <span>Smooth Line Curves</span>
                    </label>
                  </div>
                </section>

                <section className="prism-card space-y-3 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Persistent Global Curation Rules
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Automatically injected into every AI Curation Pipeline run (naming
                      conventions, null tokens, currency rules, date formats).
                    </p>
                  </div>
                  <textarea
                    rows={4}
                    value={ws.globalCurationRules}
                    onChange={(e) => setWs({ ...ws, globalCurationRules: e.target.value })}
                    placeholder="e.g. Always convert column names to snake_case, standardize dates to ISO-8601 UTC, treat 'N/A', '-', and 'unknown' as null, and clamp negative discounts to 0."
                    className="w-full rounded-xl border border-slate-300 bg-white p-3 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                </section>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingWs}
                    className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#1f5bf5] to-[#2e78ff] px-5 py-2.5 text-xs font-semibold text-white shadow-sm disabled:opacity-50"
                  >
                    {savingWs ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Save className="h-4 w-4" />
                    )}
                    <span>Save Workspace Defaults</span>
                  </button>
                </div>
              </form>
            )}

            {/* TAB 3: SAVED CONNECTIONS VAULT */}
            {activeTab === 'connections' && (
              <div className="space-y-5">
                <form
                  onSubmit={handleCreateConnection}
                  className="prism-card space-y-4 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Add Encrypted Connection Profile
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Credentials are encrypted locally with AES-256-GCM and resolved server-side
                      when connecting SQL databases or authenticated REST APIs.
                    </p>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-3">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Profile Name
                      </label>
                      <input
                        type="text"
                        required
                        value={connName}
                        onChange={(e) => setConnName(e.target.value)}
                        placeholder="e.g. Production Analytics PG"
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Connector Type
                      </label>
                      <select
                        value={connKind}
                        onChange={(e) => {
                          const k = e.target.value as SavedConnectionKind;
                          setConnKind(k);
                          if (k === 'postgres') setConnPort('5432');
                          if (k === 'mysql') setConnPort('3306');
                        }}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                      >
                        <option value="postgres">PostgreSQL</option>
                        <option value="mysql">MySQL</option>
                        <option value="sqlite">Local SQLite</option>
                        <option value="rest_api">REST API Auth Profile</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Description (optional)
                      </label>
                      <input
                        type="text"
                        value={connDesc}
                        onChange={(e) => setConnDesc(e.target.value)}
                        placeholder="Read-only replica"
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                      />
                    </div>
                  </div>

                  {(connKind === 'postgres' || connKind === 'mysql') && (
                    <div className="grid gap-3 sm:grid-cols-5">
                      <input
                        type="text"
                        value={connHost}
                        onChange={(e) => setConnHost(e.target.value)}
                        placeholder="Host (localhost)"
                        className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
                      />
                      <input
                        type="number"
                        value={connPort}
                        onChange={(e) => setConnPort(e.target.value)}
                        placeholder="Port"
                        className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                      />
                      <input
                        type="text"
                        value={connDb}
                        onChange={(e) => setConnDb(e.target.value)}
                        placeholder="Database"
                        className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
                      />
                      <input
                        type="text"
                        value={connUser}
                        onChange={(e) => setConnUser(e.target.value)}
                        placeholder="Username"
                        className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
                      />
                      <input
                        type="password"
                        value={connPassword}
                        onChange={(e) => setConnPassword(e.target.value)}
                        placeholder="Password"
                        autoComplete="new-password"
                        className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
                      />
                      <label className="flex cursor-pointer items-center gap-2 px-2 text-xs">
                        <input
                          type="checkbox"
                          checked={connSsl}
                          onChange={(e) => setConnSsl(e.target.checked)}
                        />
                        <span>SSL/TLS</span>
                      </label>
                    </div>
                  )}

                  {connKind === 'sqlite' && (
                    <input
                      type="text"
                      required
                      value={connSqlitePath}
                      onChange={(e) => setConnSqlitePath(e.target.value)}
                      placeholder="Absolute path to .sqlite / .db file on this machine"
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                    />
                  )}

                  {connKind === 'rest_api' && (
                    <div className="space-y-3">
                      <div className="grid gap-3 sm:grid-cols-3">
                        <input
                          type="url"
                          value={connBaseUrl}
                          onChange={(e) => setConnBaseUrl(e.target.value)}
                          placeholder="Default Base URL (optional, e.g. https://api.example.com/v1/sales)"
                          className="rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
                        />
                        <select
                          value={connAuthType}
                          onChange={(e) => setConnAuthType(e.target.value as RestAuthType)}
                          className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                        >
                          <option value="bearer">Bearer Token</option>
                          <option value="api_key">API Key Header</option>
                          <option value="basic">Basic Auth</option>
                          <option value="none">No Auth</option>
                        </select>
                      </div>
                      {connAuthType === 'bearer' && (
                        <input
                          type="password"
                          value={connBearerToken}
                          onChange={(e) => setConnBearerToken(e.target.value)}
                          placeholder="Bearer token value"
                          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                        />
                      )}
                      {connAuthType === 'api_key' && (
                        <div className="grid gap-3 sm:grid-cols-2">
                          <input
                            type="text"
                            value={connApiKeyHeader}
                            onChange={(e) => setConnApiKeyHeader(e.target.value)}
                            placeholder="Header name (e.g. X-API-Key)"
                            className="rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                          />
                          <input
                            type="password"
                            value={connApiKeyValue}
                            onChange={(e) => setConnApiKeyValue(e.target.value)}
                            placeholder="API key value"
                            className="rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                          />
                        </div>
                      )}
                      {connAuthType === 'basic' && (
                        <div className="grid gap-3 sm:grid-cols-2">
                          <input
                            type="text"
                            value={connBasicUser}
                            onChange={(e) => setConnBasicUser(e.target.value)}
                            placeholder="Username"
                            className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                          />
                          <input
                            type="password"
                            value={connBasicPass}
                            onChange={(e) => setConnBasicPass(e.target.value)}
                            placeholder="Password"
                            className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={savingConn || !connName.trim()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                    >
                      {savingConn ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Plus className="h-3.5 w-3.5" />
                      )}
                      <span>Save to Vault</span>
                    </button>
                  </div>
                </form>

                <section className="prism-card space-y-3 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Saved Connections ({connections.length})
                    </h2>
                    <button
                      type="button"
                      onClick={() => void refreshConnections()}
                      disabled={loadingConns}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 dark:border-slate-700 dark:text-slate-300"
                    >
                      <RefreshCw className={`h-3 w-3 ${loadingConns ? 'animate-spin' : ''}`} />
                      Refresh
                    </button>
                  </div>

                  {connections.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      No saved connections yet. Save a PostgreSQL, MySQL, SQLite, or REST API
                      profile above to reuse it inside &ldquo;Connect Data&rdquo;.
                    </p>
                  ) : (
                    <div className="space-y-2.5">
                      {connections.map((c) => {
                        const testRes = connTestResults[c.id];
                        return (
                          <div
                            key={c.id}
                            className="rounded-2xl border border-slate-200 p-3.5 dark:border-slate-800"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2.5">
                                <Database className="h-4 w-4 text-indigo-500" />
                                <div>
                                  <div className="flex items-center gap-2">
                                    <span className="text-xs font-semibold text-slate-900 dark:text-white">
                                      {c.name}
                                    </span>
                                    <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                      {c.kind}
                                    </span>
                                    {c.hasSecrets && (
                                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                        Encrypted
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-[11px] text-slate-500">{c.summary}</div>
                                </div>
                              </div>

                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => void handleTestSavedConnection(c.id)}
                                  disabled={testingConnId === c.id}
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                                >
                                  {testingConnId === c.id ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <PlugZap className="h-3 w-3 text-indigo-500" />
                                  )}
                                  Test
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteConnection(c.id)}
                                  className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                                  title="Delete connection"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                            {testRes && (
                              <div
                                className={`mt-2 flex items-center gap-1.5 text-[11px] font-medium ${
                                  testRes.ok
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-rose-600 dark:text-rose-400'
                                }`}
                              >
                                {testRes.ok ? (
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                ) : (
                                  <AlertCircle className="h-3.5 w-3.5" />
                                )}
                                <span>
                                  {testRes.detail} ({testRes.latencyMs} ms)
                                </span>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>
            )}

            {/* TAB 4: STORAGE & BACKUP */}
            {activeTab === 'storage' && (
              <div className="space-y-5">
                <section className="prism-card space-y-4 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Local Disk Usage &amp; Artifact Cleanup
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Inspect SQLite database size and curation artifacts; purge orphaned jobs or
                        compact the database.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void refreshStorage()}
                      disabled={loadingStorage}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 dark:border-slate-700 dark:text-slate-300"
                    >
                      <RefreshCw className={`h-3 w-3 ${loadingStorage ? 'animate-spin' : ''}`} />
                      Refresh
                    </button>
                  </div>

                  {storage && (
                    <>
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                        <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/50">
                          <div className="text-[11px] text-slate-500">Total Workspace Data</div>
                          <div className="mt-0.5 text-base font-bold tabular-nums">
                            {formatBytes(storage.totalBytes)}
                          </div>
                        </div>
                        <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/50">
                          <div className="text-[11px] text-slate-500">SQLite Database</div>
                          <div className="mt-0.5 text-base font-bold tabular-nums">
                            {formatBytes(storage.sqliteDbBytes)}
                          </div>
                        </div>
                        <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/50">
                          <div className="text-[11px] text-slate-500">Curated Parquet Outputs</div>
                          <div className="mt-0.5 text-base font-bold tabular-nums">
                            {formatBytes(storage.curationCuratedBytes)}
                          </div>
                        </div>
                        <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/50">
                          <div className="text-[11px] text-slate-500">Immutable Raw Inputs</div>
                          <div className="mt-0.5 text-base font-bold tabular-nums">
                            {formatBytes(storage.curationRawBytes)}
                          </div>
                        </div>
                        <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/50">
                          <div className="text-[11px] text-slate-500">Generated Scripts</div>
                          <div className="mt-0.5 text-base font-bold tabular-nums">
                            {formatBytes(storage.curationScriptsBytes)}
                          </div>
                        </div>
                        <div className="rounded-2xl border border-amber-200 bg-amber-50/60 p-3.5 dark:border-amber-900/50 dark:bg-amber-950/30">
                          <div className="text-[11px] text-amber-700 dark:text-amber-300">
                            Orphaned Curation Jobs ({storage.orphanedJobCount})
                          </div>
                          <div className="mt-0.5 text-base font-bold tabular-nums text-amber-800 dark:text-amber-200">
                            {formatBytes(storage.orphanedJobBytes)}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
                        <div className="flex items-center gap-3">
                          <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                            Retention Policy (days, 0 = keep forever):
                          </label>
                          {ws && (
                            <input
                              type="number"
                              min={0}
                              max={3650}
                              value={ws.retentionDays}
                              onChange={async (e) => {
                                const days = Math.max(0, Number(e.target.value) || 0);
                                const next = { ...ws, retentionDays: days };
                                setWs(next);
                                const saved = await api.updateWorkspaceSettings({
                                  retentionDays: days,
                                });
                                onWorkspaceSettingsUpdated(saved);
                              }}
                              className="w-24 rounded-xl border border-slate-300 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                            />
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleCleanupStorage()}
                          disabled={cleaningStorage}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200"
                        >
                          {cleaningStorage ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                          <span>Purge Orphaned Jobs &amp; Vacuum DB</span>
                        </button>
                      </div>
                    </>
                  )}
                </section>

                <section className="prism-card space-y-4 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Workspace Backup &amp; Restore
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Export or import all workspace formatting preferences, global curation rules,
                      and dashboard layouts as a portable JSON bundle. API keys and vault secrets
                      are intentionally excluded.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => void handleExportBackup()}
                      className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>Export Workspace Backup (.json)</span>
                    </button>

                    <input
                      ref={restoreInputRef}
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      onChange={(e) => void handleRestoreBackupFile(e.target.files?.[0] ?? null)}
                    />
                    <button
                      type="button"
                      onClick={() => restoreInputRef.current?.click()}
                      disabled={restoring}
                      className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      {restoring ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Upload className="h-3.5 w-3.5" />
                      )}
                      <span>Import Workspace Backup</span>
                    </button>
                  </div>
                </section>
              </div>
            )}

            {activeTab === 'tokens' && <ApiTokensPanel onNotify={onNotify} />}
          </div>
        </div>
      )}
    </div>
  );
}
