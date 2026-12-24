import { useState } from 'react';
import {
  BarChart3,
  Check,
  Code2,
  Copy,
  Database,
  Loader2,
  Pin,
  Send,
  ShieldCheck,
  Sparkles,
  Table2,
  X,
} from 'lucide-react';
import type {
  AiSettingsPublic,
  AskDataResponse,
  DashboardDetail,
  DashboardSummary,
  DatasetSummary,
} from '@prism/shared';
import { api } from '../../api/client';
import { ChartRenderer } from '../charts/ChartRenderer';

interface AskDataViewProps {
  datasets: DatasetSummary[];
  dashboards: DashboardSummary[];
  aiSettings: AiSettingsPublic | null;
  theme: 'light' | 'dark';
  onDashboardCreatedOrUpdated: (dashboard: DashboardDetail) => Promise<void>;
  onNotify: (msg: string) => void;
}

interface AskHistoryItem {
  id: string;
  response: AskDataResponse;
  viewTab: 'chart' | 'table' | 'sql';
}

export function AskDataView({
  datasets,
  dashboards,
  aiSettings,
  theme,
  onDashboardCreatedOrUpdated,
  onNotify,
}: AskDataViewProps) {
  const [selectedDatasetIds, setSelectedDatasetIds] = useState<string[]>([]);
  const [question, setQuestion] = useState('');
  const [privacyOverride, setPrivacyOverride] = useState<boolean>(
    aiSettings?.privacy_mode_schema_only ?? false,
  );
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<AskHistoryItem[]>([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Pin to Dashboard modal state
  const [pinItem, setPinItem] = useState<AskDataResponse | null>(null);
  const [pinDashboardId, setPinDashboardId] = useState<string>(dashboards[0]?.id ?? '__new__');
  const [pinNewDashName, setPinNewDashName] = useState('Copilot Insights');
  const [pinWidgetTitle, setPinWidgetTitle] = useState('');
  const [pinning, setPinning] = useState(false);

  function toggleDatasetScope(id: string) {
    setSelectedDatasetIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  }

  async function handleAsk(promptOverride?: string) {
    const q = (promptOverride ?? question).trim();
    if (!q || asking) return;
    setAsking(true);
    setError(null);
    try {
      const res = await api.askData({
        question: q,
        datasetIds: selectedDatasetIds.length > 0 ? selectedDatasetIds : undefined,
        privacyMode: privacyOverride,
      });
      setHistory((prev) => [
        {
          id: `turn_${Date.now()}`,
          response: res,
          viewTab: res.chartResult && res.chartConfig.chartType !== 'table' ? 'chart' : 'table',
        },
        ...prev,
      ]);
      if (!promptOverride) setQuestion('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to answer question.');
    } finally {
      setAsking(false);
    }
  }

  async function handleCopySql(id: string, sql: string) {
    try {
      await navigator.clipboard.writeText(sql);
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
      onNotify('Copied verified SQL to clipboard');
    } catch {
      onNotify('Could not copy SQL');
    }
  }

  function openPinModal(res: AskDataResponse) {
    setPinItem(res);
    setPinDashboardId(dashboards[0]?.id ?? '__new__');
    setPinWidgetTitle(res.chartConfig.title || res.question.slice(0, 80));
  }

  async function handleConfirmPin() {
    if (!pinItem) return;
    setPinning(true);
    try {
      const pinned = await api.pinQueryLab({
        name: `${pinWidgetTitle.trim() || 'Copilot Query'} (View)`,
        sql: pinItem.sql,
        dashboardId: pinDashboardId === '__new__' ? undefined : pinDashboardId,
        newDashboardName:
          pinDashboardId === '__new__' ? pinNewDashName.trim() || 'Copilot Insights' : undefined,
        widgetTitle: pinWidgetTitle.trim() || pinItem.chartConfig.title,
        chartConfig: {
          ...pinItem.chartConfig,
          title: pinWidgetTitle.trim() || pinItem.chartConfig.title,
        },
      });
      setPinItem(null);
      onNotify(`Pinned "${pinWidgetTitle}" to "${pinned.dashboard.name}"`);
      await onDashboardCreatedOrUpdated(pinned.dashboard);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to pin chart to dashboard.');
    } finally {
      setPinning(false);
    }
  }

  const starterPrompts = [
    'Show the top 10 categories by total value',
    'Show the monthly trend over time',
    'Compare total and average metrics across segments',
    'Find the highest-value records and summarize totals',
  ];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Header */}
      <header className="shrink-0 border-b border-slate-200 bg-white px-6 py-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-sm">
              <Sparkles className="h-4.5 w-4.5" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">
                Ask Your Data Copilot
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Zero-hallucination AI: plans read-only DuckDB SQL from schema metadata only, verifies every number deterministically.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {aiSettings && (
              <span className="rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                {aiSettings.provider} · {aiSettings.model}
              </span>
            )}
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50/70 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
              <input
                type="checkbox"
                checked={privacyOverride}
                onChange={(e) => setPrivacyOverride(e.target.checked)}
                className="rounded border-emerald-400"
              />
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>Schema-Only Privacy</span>
            </label>
          </div>
        </div>

        {/* Dataset Scope Selector */}
        {datasets.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              Scope:
            </span>
            <button
              type="button"
              onClick={() => setSelectedDatasetIds([])}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                selectedDatasetIds.length === 0
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              All Workspace Datasets ({datasets.length})
            </button>
            {datasets.map((ds) => {
              const active = selectedDatasetIds.includes(ds.id);
              return (
                <button
                  key={ds.id}
                  type="button"
                  onClick={() => toggleDatasetScope(ds.id)}
                  className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                    active
                      ? 'bg-indigo-600 text-white'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  <Database className="h-3 w-3" />
                  <span>{ds.name}</span>
                </button>
              );
            })}
          </div>
        )}
      </header>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-5xl space-y-6">
          {/* Prompt Box */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleAsk();
            }}
            className="prism-card rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex gap-2.5">
              <input
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                disabled={asking || datasets.length === 0}
                placeholder={
                  datasets.length === 0
                    ? 'Connect a dataset first to ask questions...'
                    : 'Ask a business question in plain English (e.g. "Compare total revenue by region this year")...'
                }
                className="flex-1 rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white dark:focus:bg-slate-900"
              />
              <button
                type="submit"
                disabled={asking || !question.trim() || datasets.length === 0}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-50"
              >
                {asking ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Analyzing...</span>
                  </>
                ) : (
                  <>
                    <Send className="h-4 w-4" />
                    <span>Ask Copilot</span>
                  </>
                )}
              </button>
            </div>

            {history.length === 0 && datasets.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {starterPrompts.map((p) => (
                  <button
                    key={p}
                    type="button"
                    disabled={asking}
                    onClick={() => void handleAsk(p)}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300 dark:hover:border-indigo-700"
                  >
                    {p}
                  </button>
                ))}
              </div>
            )}

            {error && (
              <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300">
                {error}
              </div>
            )}
          </form>

          {/* Answer Timeline */}
          {history.map((item) => {
            const r = item.response;
            return (
              <div
                key={item.id}
                className="prism-card overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
              >
                {/* Turn Header */}
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 px-5 py-4 dark:border-slate-800">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-bold text-slate-900 dark:text-white">
                      {r.question}
                    </div>
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                      {r.explanation}
                    </p>
                    <div className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-indigo-50 px-2.5 py-1 text-xs font-medium text-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-200">
                      <Sparkles className="h-3.5 w-3.5 shrink-0" />
                      <span>{r.keyTakeaway}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleCopySql(item.id, r.sql)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                    >
                      {copiedId === item.id ? (
                        <Check className="h-3.5 w-3.5 text-emerald-500" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      <span>Copy SQL</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openPinModal(r)}
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                    >
                      <Pin className="h-3.5 w-3.5" />
                      <span>Pin to Dashboard</span>
                    </button>
                  </div>
                </div>

                {/* Sub-tabs + Metadata */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-5 py-2 text-xs dark:border-slate-800 dark:bg-slate-950/40">
                  <div className="flex gap-1.5">
                    {r.chartResult && r.chartConfig.chartType !== 'table' && (
                      <button
                        type="button"
                        onClick={() =>
                          setHistory((prev) =>
                            prev.map((h) => (h.id === item.id ? { ...h, viewTab: 'chart' } : h)),
                          )
                        }
                        className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-semibold ${
                          item.viewTab === 'chart'
                            ? 'bg-white text-indigo-700 shadow-xs dark:bg-slate-800 dark:text-indigo-300'
                            : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                        }`}
                      >
                        <BarChart3 className="h-3.5 w-3.5" />
                        <span>Chart</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setHistory((prev) =>
                          prev.map((h) => (h.id === item.id ? { ...h, viewTab: 'table' } : h)),
                        )
                      }
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-semibold ${
                        item.viewTab === 'table'
                          ? 'bg-white text-indigo-700 shadow-xs dark:bg-slate-800 dark:text-indigo-300'
                          : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                      }`}
                    >
                      <Table2 className="h-3.5 w-3.5" />
                      <span>Rows ({r.totalReturned})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setHistory((prev) =>
                          prev.map((h) => (h.id === item.id ? { ...h, viewTab: 'sql' } : h)),
                        )
                      }
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 font-semibold ${
                        item.viewTab === 'sql'
                          ? 'bg-white text-indigo-700 shadow-xs dark:bg-slate-800 dark:text-indigo-300'
                          : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                      }`}
                    >
                      <Code2 className="h-3.5 w-3.5" />
                      <span>Verified SQL</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                    <span>
                      {r.providerUsed} · {r.modelUsed}
                    </span>
                    {r.usedFallback && (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                        Fallback
                      </span>
                    )}
                    <span>
                      {r.attempts} attempt{r.attempts === 1 ? '' : 's'}
                    </span>
                    <span>{r.durationMs}ms</span>
                    {r.privacyModeApplied && (
                      <span className="text-emerald-600 dark:text-emerald-400">Schema-Only</span>
                    )}
                  </div>
                </div>

                {/* Body */}
                <div className="p-5">
                  {item.viewTab === 'chart' && r.chartResult && (
                    <div className="h-[340px] w-full">
                      <ChartRenderer config={r.chartConfig} data={r.chartResult} theme={theme} />
                    </div>
                  )}

                  {item.viewTab === 'table' && (
                    <div className="max-h-96 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
                      <table className="w-full text-left text-xs">
                        <thead className="sticky top-0 bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-950">
                          <tr>
                            {r.columns.map((c) => (
                              <th key={c.name} className="px-3 py-2 font-semibold">
                                {c.name}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {r.rows.slice(0, 100).map((row, idx) => (
                            <tr key={idx}>
                              {r.columns.map((c) => (
                                <td key={c.name} className="px-3 py-1.5 font-mono text-[11px]">
                                  {row[c.name] === null || row[c.name] === undefined
                                    ? '—'
                                    : String(row[c.name])}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {item.viewTab === 'sql' && (
                    <pre className="overflow-auto rounded-xl bg-slate-950 p-4 font-mono text-xs text-emerald-300">
                      {r.sql}
                    </pre>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Pin to Dashboard Modal */}
      {pinItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-semibold">Pin Copilot Chart to Dashboard</h2>
              <button
                type="button"
                onClick={() => setPinItem(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-medium">Widget Title</label>
                <input
                  type="text"
                  value={pinWidgetTitle}
                  onChange={(e) => setPinWidgetTitle(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              <div>
                <label className="mb-1 block font-medium">Destination Dashboard</label>
                <select
                  value={pinDashboardId}
                  onChange={(e) => setPinDashboardId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  {dashboards.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                  <option value="__new__">+ Create New Dashboard</option>
                </select>
              </div>

              {pinDashboardId === '__new__' && (
                <div>
                  <label className="mb-1 block font-medium">New Dashboard Name</label>
                  <input
                    type="text"
                    value={pinNewDashName}
                    onChange={(e) => setPinNewDashName(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              )}

              <p className="text-[11px] text-slate-500">
                Creates a re-refreshable Virtual Parquet Dataset from this verified SQL query and adds the chart directly to your dashboard.
              </p>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPinItem(null)}
                  className="rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-medium dark:border-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={pinning}
                  onClick={() => void handleConfirmPin()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {pinning ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Pin className="h-3.5 w-3.5" />}
                  <span>Pin Chart</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
