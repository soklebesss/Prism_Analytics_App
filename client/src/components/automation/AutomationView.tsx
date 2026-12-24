import { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  Clock,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  AggregationType,
  AlertChannelType,
  AlertConditionOp,
  AlertEvent,
  AlertRule,
  AlertRuleType,
  CurationRecipe,
  DatasetSummary,
  RefreshSchedule,
  ScheduleRunLog,
} from '@prism/shared';
import { api } from '../../api/client';

interface AutomationViewProps {
  datasets: DatasetSummary[];
  onNotify: (msg: string) => void;
}

const CRON_PRESETS = [
  { label: 'Every 15m', expr: '*/15 * * * *' },
  { label: 'Hourly', expr: '0 * * * *' },
  { label: 'Daily 08:00 UTC', expr: '0 8 * * *' },
  { label: 'Weekly Mon 09:00', expr: '0 9 * * 1' },
];

export function AutomationView({ datasets, onNotify }: AutomationViewProps) {
  const [tab, setTab] = useState<'schedules' | 'alerts'>('schedules');
  const [schedules, setSchedules] = useState<RefreshSchedule[]>([]);
  const [recipes, setRecipes] = useState<CurationRecipe[]>([]);
  const [rules, setRules] = useState<AlertRule[]>([]);
  const [events, setEvents] = useState<AlertEvent[]>([]);
  const [loading, setLoading] = useState(true);

  const [runsBySchedule, setRunsBySchedule] = useState<Record<string, ScheduleRunLog[]>>({});
  const [runningSchedId, setRunningSchedId] = useState<string | null>(null);
  const [evaluatingRuleId, setEvaluatingRuleId] = useState<string | null>(null);

  const refreshableDatasets = datasets.filter((d) => d.sourceType !== 'file');

  // New schedule draft
  const [schedFormOpen, setSchedFormOpen] = useState(false);
  const [schedName, setSchedName] = useState('');
  const [schedDatasetId, setSchedDatasetId] = useState(refreshableDatasets[0]?.id ?? '');
  const [schedCron, setSchedCron] = useState('0 8 * * *');
  const [schedRecipeId, setSchedRecipeId] = useState('');

  // New alert draft
  const [alertFormOpen, setAlertFormOpen] = useState(false);
  const [alertName, setAlertName] = useState('');
  const [alertDatasetId, setAlertDatasetId] = useState(datasets[0]?.id ?? '');
  const [alertRuleType, setAlertRuleType] = useState<AlertRuleType>('kpi_threshold');
  const [alertCol, setAlertCol] = useState('');
  const [alertAgg, setAlertAgg] = useState<AggregationType>('sum');
  const [alertOp, setAlertOp] = useState<AlertConditionOp>('gt');
  const [alertThreshold, setAlertThreshold] = useState('1000');
  const [alertCooldown, setAlertCooldown] = useState('60');
  const [alertChannelType, setAlertChannelType] = useState<AlertChannelType>('webhook_json');
  const [alertWebhookUrl, setAlertWebhookUrl] = useState('');
  const [alertSmtpHost, setAlertSmtpHost] = useState('');
  const [alertSmtpPort, setAlertSmtpPort] = useState('587');
  const [alertSmtpUser, setAlertSmtpUser] = useState('');
  const [alertSmtpPass, setAlertSmtpPass] = useState('');
  const [alertEmailFrom, setAlertEmailFrom] = useState('');
  const [alertEmailTo, setAlertEmailTo] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [sList, rList, aList, evList] = await Promise.all([
        api.listSchedules(),
        api.listRecipes(),
        api.listAlertRules(),
        api.listAlertEvents(50),
      ]);
      setSchedules(sList);
      setRecipes(rList);
      setRules(aList);
      setEvents(evList);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load automations.');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleCreateSchedule() {
    if (!schedName.trim() || !schedDatasetId || !schedCron.trim()) return;
    try {
      const created = await api.createSchedule({
        name: schedName.trim(),
        datasetId: schedDatasetId,
        cronExpression: schedCron.trim(),
        recipeId: schedRecipeId || null,
        enabled: true,
      });
      setSchedules((prev) => [created, ...prev]);
      setSchedFormOpen(false);
      setSchedName('');
      onNotify(`Scheduled "${created.name}" (${created.cronExpression})`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create schedule.');
    }
  }

  async function handleToggleSchedule(s: RefreshSchedule) {
    try {
      const updated = await api.updateSchedule(s.id, { enabled: !s.enabled });
      setSchedules((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Update failed.');
    }
  }

  async function handleRunSchedule(s: RefreshSchedule) {
    setRunningSchedId(s.id);
    try {
      const res = await api.runScheduleNow(s.id);
      setSchedules((prev) => prev.map((item) => (item.id === res.schedule.id ? res.schedule : item)));
      const runs = await api.listScheduleRuns(s.id);
      setRunsBySchedule((prev) => ({ ...prev, [s.id]: runs }));
      onNotify(
        res.run.status === 'success'
          ? `Schedule "${s.name}" succeeded (${res.run.rowsAfter?.toLocaleString() ?? '?'} rows)`
          : `Schedule "${s.name}" failed: ${res.run.errorMessage}`,
      );
      const evs = await api.listAlertEvents(50);
      setEvents(evs);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Manual run failed.');
    } finally {
      setRunningSchedId(null);
    }
  }

  async function handleDeleteSchedule(s: RefreshSchedule) {
    if (!window.confirm(`Delete schedule "${s.name}"?`)) return;
    await api.deleteSchedule(s.id);
    setSchedules((prev) => prev.filter((item) => item.id !== s.id));
  }

  async function handleCreateAlert() {
    if (!alertName.trim() || !alertDatasetId) return;
    try {
      const created = await api.createAlertRule({
        name: alertName.trim(),
        datasetId: alertDatasetId,
        ruleType: alertRuleType,
        metricColumn: alertCol.trim() || null,
        aggregation: alertAgg,
        operator: alertOp,
        threshold: Number(alertThreshold) || 0,
        cooldownMinutes: Number(alertCooldown) || 60,
        channel:
          alertChannelType === 'smtp_email'
            ? {
                type: 'smtp_email',
                smtpHost: alertSmtpHost.trim(),
                smtpPort: Number(alertSmtpPort) || 587,
                smtpUser: alertSmtpUser.trim() || null,
                smtpPassword: alertSmtpPass || null,
                emailFrom: alertEmailFrom.trim(),
                emailTo: alertEmailTo.trim(),
              }
            : {
                type: alertChannelType,
                webhookUrl: alertWebhookUrl.trim(),
              },
      });
      setRules((prev) => [created, ...prev]);
      setAlertFormOpen(false);
      setAlertName('');
      setAlertWebhookUrl('');
      setAlertSmtpPass('');
      onNotify(`Created alert rule "${created.name}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create alert rule.');
    }
  }

  async function handleEvaluateRule(r: AlertRule) {
    setEvaluatingRuleId(r.id);
    try {
      const res = await api.evaluateAlertRule(r.id, true);
      setRules((prev) => prev.map((item) => (item.id === res.rule.id ? res.rule : item)));
      const evs = await api.listAlertEvents(50);
      setEvents(evs);
      onNotify(
        res.triggered
          ? `Alert "${r.name}" TRIGGERED (${res.event?.status ?? 'fired'})`
          : `Alert "${r.name}" checked — healthy (observed: ${res.observedValue ?? 'n/a'})`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Evaluation failed.');
    } finally {
      setEvaluatingRuleId(null);
    }
  }

  async function handleToggleAlert(r: AlertRule) {
    const updated = await api.updateAlertRule(r.id, { enabled: !r.enabled });
    setRules((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
  }

  async function handleDeleteAlert(r: AlertRule) {
    if (!window.confirm(`Delete alert rule "${r.name}"?`)) return;
    await api.deleteAlertRule(r.id);
    setRules((prev) => prev.filter((item) => item.id !== r.id));
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Header */}
      <header className="shrink-0 border-b border-slate-200 bg-white px-6 py-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-amber-50 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400">
              <Bell className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">
                Schedules &amp; Metric Alerts
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Automate recurring dataset refreshes, chained 0-token recipes, and Webhook / SMTP
                metric &amp; schema-drift alerts.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {tab === 'schedules' ? (
              <button
                type="button"
                onClick={() => {
                  setSchedDatasetId(refreshableDatasets[0]?.id ?? '');
                  setSchedFormOpen((v) => !v);
                }}
                disabled={refreshableDatasets.length === 0}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>New Schedule</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAlertDatasetId(datasets[0]?.id ?? '');
                  setAlertFormOpen((v) => !v);
                }}
                disabled={datasets.length === 0}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>New Alert Rule</span>
              </button>
            )}
          </div>
        </div>

        <div className="mt-4 -mb-4 flex gap-5">
          {[
            { id: 'schedules' as const, label: `Auto-Refresh Schedules (${schedules.length})`, icon: Clock },
            { id: 'alerts' as const, label: `Metric & Drift Alerts (${rules.length})`, icon: ShieldAlert },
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
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400'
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
      <div className="flex-1 overflow-y-auto bg-slate-50 p-6 dark:bg-slate-950">
        {loading ? (
          <div className="flex items-center gap-2 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
            <span>Loading schedules &amp; alerts...</span>
          </div>
        ) : tab === 'schedules' ? (
          <div className="mx-auto max-w-5xl space-y-5">
            {schedFormOpen && (
              <div className="prism-card space-y-3 rounded-2xl border border-indigo-200 bg-white p-5 dark:border-indigo-900/60 dark:bg-slate-900">
                <h3 className="text-sm font-semibold">Create Cron Auto-Refresh Schedule</h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-medium">Schedule Name</label>
                    <input
                      type="text"
                      value={schedName}
                      onChange={(e) => setSchedName(e.target.value)}
                      placeholder="e.g. Daily Orders Sync"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium">Target Dataset (URL / SQL / Virtual)</label>
                    <select
                      value={schedDatasetId}
                      onChange={(e) => setSchedDatasetId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                    >
                      {refreshableDatasets.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} ({d.sourceType})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium">Cron Expression (UTC)</label>
                    <input
                      type="text"
                      value={schedCron}
                      onChange={(e) => setSchedCron(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
                    />
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {CRON_PRESETS.map((p) => (
                        <button
                          key={p.expr}
                          type="button"
                          onClick={() => setSchedCron(p.expr)}
                          className="rounded border border-slate-200 px-1.5 py-0.5 text-[10px] hover:border-indigo-400 dark:border-slate-700"
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium">
                      Chain Curation Recipe (optional, 0 LLM tokens)
                    </label>
                    <select
                      value={schedRecipeId}
                      onChange={(e) => setSchedRecipeId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value="">None (Refresh only)</option>
                      {recipes.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name} (v{r.version})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setSchedFormOpen(false)}
                    className="rounded-lg px-3 py-1.5 text-xs text-slate-600 dark:text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCreateSchedule()}
                    className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                  >
                    Save Schedule
                  </button>
                </div>
              </div>
            )}

            {schedules.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-900">
                {refreshableDatasets.length === 0
                  ? 'Connect a URL, Google Sheet, SQL, or Virtual Query Lab dataset to configure scheduled refreshes.'
                  : 'No scheduled refreshes yet. Click "New Schedule" to automate syncing.'}
              </div>
            ) : (
              schedules.map((s) => (
                <div
                  key={s.id}
                  className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-slate-900 dark:text-white">
                          {s.name}
                        </span>
                        <code className="rounded bg-slate-100 px-2 py-0.5 text-[11px] dark:bg-slate-800">
                          {s.cronExpression}
                        </code>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            s.enabled
                              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                              : 'bg-slate-100 text-slate-500 dark:bg-slate-800'
                          }`}
                        >
                          {s.enabled ? 'Active' : 'Paused'}
                        </span>
                        {s.recipeName && (
                          <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                            + Recipe: {s.recipeName}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500">
                        Dataset: <strong>{s.datasetName ?? s.datasetId}</strong> · Runs: {s.runCount}
                        {s.nextRunAt ? ` · Next: ${new Date(s.nextRunAt).toLocaleString()}` : ''}
                        {s.lastStatus ? ` · Last: ${s.lastStatus}` : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleToggleSchedule(s)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium dark:border-slate-700"
                      >
                        {s.enabled ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                        <span>{s.enabled ? 'Pause' : 'Resume'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={runningSchedId === s.id}
                        onClick={() => void handleRunSchedule(s)}
                        className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                      >
                        {runningSchedId === s.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        <span>Run Now</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteSchedule(s)}
                        className="rounded-lg p-1.5 text-slate-400 hover:text-rose-500"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  {runsBySchedule[s.id] && runsBySchedule[s.id]!.length > 0 && (
                    <div className="mt-3 space-y-1 border-t border-slate-100 pt-3 text-[11px] dark:border-slate-800">
                      {runsBySchedule[s.id]!.slice(0, 5).map((r) => (
                        <div key={r.id} className="flex items-center justify-between text-slate-600 dark:text-slate-300">
                          <span>
                            <strong className={r.status === 'success' ? 'text-emerald-600' : 'text-rose-600'}>
                              {r.status.toUpperCase()}
                            </strong>{' '}
                            · {new Date(r.startedAt).toLocaleString()} ({r.durationMs}ms)
                          </span>
                          <span>{r.errorMessage || `${r.rowsAfter?.toLocaleString() ?? 0} rows`}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        ) : (
          <div className="mx-auto max-w-5xl space-y-6">
            {alertFormOpen && (
              <div className="prism-card space-y-3 rounded-2xl border border-indigo-200 bg-white p-5 dark:border-indigo-900/60 dark:bg-slate-900">
                <h3 className="text-sm font-semibold">Create Metric Alert or Drift Watcher</h3>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs font-medium">Alert Name</label>
                    <input
                      type="text"
                      value={alertName}
                      onChange={(e) => setAlertName(e.target.value)}
                      placeholder="e.g. Revenue Drop Alert"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium">Dataset</label>
                    <select
                      value={alertDatasetId}
                      onChange={(e) => setAlertDatasetId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    >
                      {datasets.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium">Rule Type</label>
                    <select
                      value={alertRuleType}
                      onChange={(e) => setAlertRuleType(e.target.value as AlertRuleType)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value="kpi_threshold">Static KPI Threshold</option>
                      <option value="rolling_pct_change">Rolling % Change vs Baseline</option>
                      <option value="schema_drift">Schema Drift / Curation Failure</option>
                    </select>
                  </div>
                </div>

                {alertRuleType !== 'schema_drift' && (
                  <div className="grid gap-3 sm:grid-cols-4">
                    <div>
                      <label className="mb-1 block text-xs font-medium">Column / Metric</label>
                      <input
                        type="text"
                        value={alertCol}
                        onChange={(e) => setAlertCol(e.target.value)}
                        placeholder="e.g. revenue"
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium">Aggregation</label>
                      <select
                        value={alertAgg}
                        onChange={(e) => setAlertAgg(e.target.value as AggregationType)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                      >
                        <option value="sum">Sum</option>
                        <option value="avg">Average</option>
                        <option value="median">Median</option>
                        <option value="p95">P95</option>
                        <option value="count">Count</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium">Condition</label>
                      <select
                        value={alertOp}
                        onChange={(e) => setAlertOp(e.target.value as AlertConditionOp)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                      >
                        <option value="gt">&gt; Greater than</option>
                        <option value="gte">&gt;= At least</option>
                        <option value="lt">&lt; Less than</option>
                        <option value="lte">&lt;= At most</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium">
                        {alertRuleType === 'rolling_pct_change' ? 'Threshold (%)' : 'Threshold'}
                      </label>
                      <input
                        type="number"
                        step="any"
                        value={alertThreshold}
                        onChange={(e) => setAlertThreshold(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                      />
                    </div>
                  </div>
                )}

                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs font-medium">Delivery Channel</label>
                    <select
                      value={alertChannelType}
                      onChange={(e) => setAlertChannelType(e.target.value as AlertChannelType)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value="webhook_json">Generic JSON Webhook</option>
                      <option value="webhook_slack">Slack Incoming Webhook</option>
                      <option value="webhook_discord">Discord Webhook</option>
                      <option value="smtp_email">SMTP Email</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium">Cooldown (minutes)</label>
                    <input
                      type="number"
                      min={0}
                      value={alertCooldown}
                      onChange={(e) => setAlertCooldown(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                  {alertChannelType !== 'smtp_email' && (
                    <div>
                      <label className="mb-1 block text-xs font-medium">Webhook URL (encrypted at rest)</label>
                      <input
                        type="url"
                        value={alertWebhookUrl}
                        onChange={(e) => setAlertWebhookUrl(e.target.value)}
                        placeholder="https://hooks.slack.com/services/..."
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                      />
                    </div>
                  )}
                </div>

                {alertChannelType === 'smtp_email' && (
                  <div className="grid gap-2.5 sm:grid-cols-3">
                    <input
                      type="text"
                      value={alertSmtpHost}
                      onChange={(e) => setAlertSmtpHost(e.target.value)}
                      placeholder="SMTP host (smtp.example.com)"
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    />
                    <input
                      type="number"
                      value={alertSmtpPort}
                      onChange={(e) => setAlertSmtpPort(e.target.value)}
                      placeholder="Port (587)"
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    />
                    <input
                      type="text"
                      value={alertSmtpUser}
                      onChange={(e) => setAlertSmtpUser(e.target.value)}
                      placeholder="SMTP username"
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    />
                    <input
                      type="password"
                      value={alertSmtpPass}
                      onChange={(e) => setAlertSmtpPass(e.target.value)}
                      placeholder="SMTP password (encrypted)"
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    />
                    <input
                      type="email"
                      value={alertEmailFrom}
                      onChange={(e) => setAlertEmailFrom(e.target.value)}
                      placeholder="From email"
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    />
                    <input
                      type="text"
                      value={alertEmailTo}
                      onChange={(e) => setAlertEmailTo(e.target.value)}
                      placeholder="To email(s)"
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                    />
                  </div>
                )}

                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setAlertFormOpen(false)}
                    className="rounded-lg px-3 py-1.5 text-xs text-slate-600 dark:text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleCreateAlert()}
                    className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                  >
                    Save Alert Rule
                  </button>
                </div>
              </div>
            )}

            {/* Alert Rules List */}
            <div className="space-y-3">
              {rules.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-900">
                  No alert rules configured yet. Create a KPI threshold, rolling % baseline, or
                  schema-drift alert above.
                </div>
              ) : (
                rules.map((r) => (
                  <div
                    key={r.id}
                    className="prism-card flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
                  >
                    <div className="space-y-0.5 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-slate-900 dark:text-white">
                          {r.name}
                        </span>
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                          {r.ruleType}
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium dark:bg-slate-800">
                          {r.channel.type}
                        </span>
                      </div>
                      <div className="text-slate-500">
                        Dataset: <strong>{r.datasetName ?? r.datasetId}</strong>
                        {r.ruleType !== 'schema_drift' &&
                          ` · ${r.aggregation}(${r.metricColumn ?? 'rows'}) ${r.operator} ${r.threshold}`}
                        {r.lastValue !== null ? ` · Last value: ${r.lastValue}` : ''} · Cooldown:{' '}
                        {r.cooldownMinutes}m
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleToggleAlert(r)}
                        className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium dark:border-slate-700"
                      >
                        {r.enabled ? 'Enabled' : 'Paused'}
                      </button>
                      <button
                        type="button"
                        disabled={evaluatingRuleId === r.id}
                        onClick={() => void handleEvaluateRule(r)}
                        className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                      >
                        {evaluatingRuleId === r.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Zap className="h-3.5 w-3.5" />
                        )}
                        <span>Evaluate Now</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteAlert(r)}
                        className="rounded-lg p-1.5 text-slate-400 hover:text-rose-500"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Alert Events History */}
            <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <h3 className="mb-3 text-sm font-semibold text-slate-900 dark:text-white">
                Recent Alert Events ({events.length})
              </h3>
              {events.length === 0 ? (
                <p className="text-xs text-slate-500">No alert events triggered yet.</p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
                  {events.map((ev) => (
                    <div key={ev.id} className="py-2.5 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              ev.status === 'delivered'
                                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                : ev.status === 'suppressed_cooldown'
                                  ? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                                  : 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                            }`}
                          >
                            {ev.status}
                          </span>
                          <span className="font-semibold text-slate-900 dark:text-white">
                            {ev.ruleName ?? ev.ruleId}
                          </span>
                        </div>
                        <span className="text-[11px] text-slate-400">
                          {new Date(ev.createdAt).toLocaleString()}
                        </span>
                      </div>
                      <p className="text-slate-600 dark:text-slate-300">{ev.message}</p>
                      {ev.deliveryError && (
                        <p className="text-[11px] text-rose-600 dark:text-rose-400">
                          Delivery error: {ev.deliveryError}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
