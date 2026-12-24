import { useCallback, useEffect, useState } from 'react';
import {
  CalendarClock,
  Check,
  Copy,
  Download,
  FileText,
  History,
  Loader2,
  Play,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AlertChannelType,
  BriefingSchedule,
  DashboardBriefing,
} from '@prism/shared';
import { api } from '../../api/client';

interface ExecutiveBriefingModalProps {
  open: boolean;
  dashboardId: string;
  dashboardName: string;
  onClose: () => void;
  onNotify: (msg: string) => void;
}

export function ExecutiveBriefingModal({
  open,
  dashboardId,
  dashboardName,
  onClose,
  onNotify,
}: ExecutiveBriefingModalProps) {
  const [tab, setTab] = useState<'generate' | 'schedules'>('generate');
  const [briefings, setBriefings] = useState<DashboardBriefing[]>([]);
  const [activeBriefing, setActiveBriefing] = useState<DashboardBriefing | null>(null);
  const [schedules, setSchedules] = useState<BriefingSchedule[]>([]);
  const [loading, setLoading] = useState(false);

  // Generate controls
  const [focusPrompt, setFocusPrompt] = useState('');
  const [includeAnomalies, setIncludeAnomalies] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Schedule form
  const [schedName, setSchedName] = useState(`${dashboardName} Weekly Brief`);
  const [schedCron, setSchedCron] = useState('0 8 * * 1');
  const [schedChannelType, setSchedChannelType] = useState<AlertChannelType>('webhook_slack');
  const [schedWebhookUrl, setSchedWebhookUrl] = useState('');
  const [schedSmtpHost, setSchedSmtpHost] = useState('');
  const [schedSmtpPort, setSchedSmtpPort] = useState(587);
  const [schedEmailFrom, setSchedEmailFrom] = useState('');
  const [schedEmailTo, setSchedEmailTo] = useState('');
  const [savingSched, setSavingSched] = useState(false);
  const [runningSchedId, setRunningSchedId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [bList, sList] = await Promise.all([
        api.listDashboardBriefings(dashboardId),
        api.listBriefingSchedules(dashboardId),
      ]);
      setBriefings(bList);
      setActiveBriefing((cur) => cur ?? bList[0] ?? null);
      setSchedules(sList);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [dashboardId]);

  useEffect(() => {
    if (open) {
      setError(null);
      setSchedName(`${dashboardName} Weekly Brief`);
      void loadData();
    }
  }, [open, dashboardName, loadData]);

  if (!open) return null;

  async function handleGenerate() {
    setGenerating(true);
    setError(null);
    try {
      const created = await api.generateDashboardBriefing(dashboardId, {
        focusPrompt: focusPrompt.trim() || undefined,
        includeAnomalies,
      });
      setBriefings((prev) => [created, ...prev]);
      setActiveBriefing(created);
      onNotify('Generated verified Executive Briefing');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Briefing generation failed.');
    } finally {
      setGenerating(false);
    }
  }

  async function handleDeleteBriefing(id: string) {
    await api.deleteBriefing(id);
    setBriefings((prev) => {
      const next = prev.filter((b) => b.id !== id);
      if (activeBriefing?.id === id) setActiveBriefing(next[0] ?? null);
      return next;
    });
    onNotify('Deleted briefing');
  }

  async function handleCopyMarkdown(md: string) {
    await navigator.clipboard.writeText(md);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
    onNotify('Copied Executive Briefing Markdown');
  }

  function handleDownloadMarkdown(b: DashboardBriefing) {
    const blob = new Blob([b.markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${dashboardName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_briefing.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleCreateSchedule(e: React.FormEvent) {
    e.preventDefault();
    setSavingSched(true);
    setError(null);
    try {
      const created = await api.createBriefingSchedule({
        name: schedName.trim() || `${dashboardName} Briefing`,
        dashboardId,
        cronExpression: schedCron.trim(),
        focusPrompt: focusPrompt.trim() || null,
        includeAnomalies,
        channel:
          schedChannelType === 'smtp_email'
            ? {
                type: 'smtp_email',
                smtpHost: schedSmtpHost.trim(),
                smtpPort: schedSmtpPort,
                emailFrom: schedEmailFrom.trim(),
                emailTo: schedEmailTo.trim(),
              }
            : {
                type: schedChannelType,
                webhookUrl: schedWebhookUrl.trim(),
              },
      });
      setSchedules((prev) => [created, ...prev]);
      setSchedWebhookUrl('');
      onNotify(`Scheduled briefing "${created.name}"`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create briefing schedule.');
    } finally {
      setSavingSched(false);
    }
  }

  async function handleRunSchedule(id: string) {
    setRunningSchedId(id);
    setError(null);
    try {
      const res = await api.runBriefingScheduleNow(id);
      setBriefings((prev) => [res.briefing, ...prev]);
      setActiveBriefing(res.briefing);
      await loadData();
      onNotify(
        res.briefing.deliveryStatus === 'delivered'
          ? 'Generated and delivered briefing!'
          : `Briefing generated (delivery: ${res.briefing.deliveryError ?? res.briefing.deliveryStatus})`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to run scheduled briefing.');
    } finally {
      setRunningSchedId(null);
    }
  }

  async function handleDeleteSchedule(id: string) {
    await api.deleteBriefingSchedule(id);
    setSchedules((prev) => prev.filter((s) => s.id !== id));
    onNotify('Deleted briefing schedule');
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Executive Briefing — {dashboardName}
              </h2>
              <p className="text-xs text-slate-500">
                Synthesized strictly from verified widget queries &amp; Phase 8 anomaly scans with inline citations.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950">
              <button
                type="button"
                onClick={() => setTab('generate')}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 ${
                  tab === 'generate'
                    ? 'bg-white text-indigo-700 shadow-xs dark:bg-slate-800 dark:text-indigo-300'
                    : 'text-slate-500'
                }`}
              >
                <FileText className="h-3.5 w-3.5" />
                <span>Briefing ({briefings.length})</span>
              </button>
              <button
                type="button"
                onClick={() => setTab('schedules')}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 ${
                  tab === 'schedules'
                    ? 'bg-white text-indigo-700 shadow-xs dark:bg-slate-800 dark:text-indigo-300'
                    : 'text-slate-500'
                }`}
              >
                <CalendarClock className="h-3.5 w-3.5" />
                <span>Schedules ({schedules.length})</span>
              </button>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6">
          {error && (
            <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300">
              {error}
            </div>
          )}

          {tab === 'generate' && (
            <div className="space-y-5">
              {/* Generate Form */}
              <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="flex flex-wrap items-center gap-3">
                  <input
                    type="text"
                    value={focusPrompt}
                    onChange={(e) => setFocusPrompt(e.target.value)}
                    placeholder="Optional focus (e.g. Highlight top revenue drivers and risk anomalies)..."
                    className="flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                  />
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={includeAnomalies}
                      onChange={(e) => setIncludeAnomalies(e.target.checked)}
                    />
                    <span>Scan Anomalies</span>
                  </label>
                  <button
                    type="button"
                    disabled={generating}
                    onClick={() => void handleGenerate()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {generating ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    <span>{generating ? 'Synthesizing...' : 'Generate Briefing'}</span>
                  </button>
                </div>
              </div>

              {loading && !activeBriefing ? (
                <div className="flex items-center justify-center py-10 text-xs text-slate-500">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Loading briefings...
                </div>
              ) : activeBriefing ? (
                <div className="grid gap-5 lg:grid-cols-4">
                  {/* Active Briefing View */}
                  <div className="space-y-4 lg:col-span-3">
                    <div className="rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-950/40">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <h3 className="text-base font-bold text-slate-900 dark:text-white">
                            {activeBriefing.title}
                          </h3>
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            {new Date(activeBriefing.createdAt).toLocaleString()} ·{' '}
                            {activeBriefing.providerUsed} ({activeBriefing.modelUsed}) ·{' '}
                            {activeBriefing.factsPacket.length} widgets verified
                          </div>
                        </div>
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleCopyMarkdown(activeBriefing.markdown)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            {copied ? (
                              <Check className="h-3.5 w-3.5 text-emerald-500" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            <span>Copy MD</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDownloadMarkdown(activeBriefing)}
                            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>.md</span>
                          </button>
                        </div>
                      </div>

                      <div className="mt-4 rounded-xl bg-indigo-50/70 p-3.5 text-xs leading-relaxed text-slate-800 dark:bg-indigo-950/40 dark:text-slate-200">
                        {activeBriefing.executiveSummary}
                      </div>

                      <div className="mt-4 space-y-4">
                        {activeBriefing.sections.map((sec, sIdx) => (
                          <div key={sIdx} className="space-y-1.5">
                            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-300">
                              {sec.heading}
                            </h4>
                            <ul className="list-disc space-y-1 pl-4 text-xs text-slate-700 dark:text-slate-300">
                              {sec.bullets.map((b, bIdx) => (
                                <li key={bIdx}>{b}</li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>

                      {/* Deterministic Verified Appendix */}
                      <details className="mt-5 rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800">
                        <summary className="cursor-pointer font-semibold text-slate-700 dark:text-slate-300">
                          Verified Facts Packet ({activeBriefing.factsPacket.length} widgets)
                        </summary>
                        <div className="mt-2 space-y-1.5">
                          {activeBriefing.factsPacket.map((f) => (
                            <div
                              key={f.widgetId}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] dark:bg-slate-900"
                            >
                              <span className="font-semibold">
                                {f.widgetTitle}{' '}
                                <code className="text-slate-400">({f.widgetId})</code>
                              </span>
                              <span className="text-slate-600 dark:text-slate-300">
                                {f.kpiValue !== undefined && f.kpiValue !== null
                                  ? `KPI: ${f.kpiValue.toLocaleString()}`
                                  : f.trendStart && f.trendEnd
                                    ? `${f.trendStart.value.toLocaleString()} → ${f.trendEnd.value.toLocaleString()}`
                                    : `${f.filteredRowCount.toLocaleString()} rows`}
                                {f.anomalyCount ? ` · ⚠ ${f.anomalyCount} anomalies` : ''}
                              </span>
                            </div>
                          ))}
                        </div>
                      </details>
                    </div>
                  </div>

                  {/* History Sidebar */}
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-500">
                      <History className="h-3.5 w-3.5" />
                      <span>History</span>
                    </div>
                    {briefings.map((b) => (
                      <div
                        key={b.id}
                        className={`flex items-center justify-between gap-1 rounded-xl border p-2.5 text-xs transition ${
                          activeBriefing.id === b.id
                            ? 'border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/40'
                            : 'border-slate-200 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setActiveBriefing(b)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="truncate font-semibold">{b.title}</div>
                          <div className="text-[10px] text-slate-500">
                            {new Date(b.createdAt).toLocaleString()}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteBriefing(b.id)}
                          className="rounded p-1 text-slate-400 hover:text-rose-600"
                          title="Delete briefing"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="rounded-2xl border border-dashed border-slate-300 py-12 text-center text-xs text-slate-500 dark:border-slate-700">
                  No executive briefings generated yet. Click <b>Generate Briefing</b> above to synthesize a verified report.
                </div>
              )}
            </div>
          )}

          {tab === 'schedules' && (
            <div className="space-y-5">
              <form
                onSubmit={(e) => void handleCreateSchedule(e)}
                className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50/60 p-4 text-xs dark:border-slate-800 dark:bg-slate-950/40"
              >
                <div className="font-semibold text-slate-800 dark:text-slate-200">
                  Schedule Recurring Executive Briefing
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-slate-500">Schedule Name</label>
                    <input
                      type="text"
                      required
                      value={schedName}
                      onChange={(e) => setSchedName(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-900"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-slate-500">Cron (UTC)</label>
                    <input
                      type="text"
                      required
                      value={schedCron}
                      onChange={(e) => setSchedCron(e.target.value)}
                      placeholder="0 8 * * 1"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono dark:border-slate-700 dark:bg-slate-900"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-slate-500">Delivery Channel</label>
                    <select
                      value={schedChannelType}
                      onChange={(e) => setSchedChannelType(e.target.value as AlertChannelType)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-900"
                    >
                      <option value="webhook_slack">Slack Webhook</option>
                      <option value="webhook_discord">Discord Webhook</option>
                      <option value="webhook_json">Generic JSON Webhook</option>
                      <option value="smtp_email">SMTP Email</option>
                    </select>
                  </div>
                </div>

                {schedChannelType === 'smtp_email' ? (
                  <div className="grid gap-2.5 sm:grid-cols-4">
                    <input
                      type="text"
                      required
                      placeholder="SMTP Host"
                      value={schedSmtpHost}
                      onChange={(e) => setSchedSmtpHost(e.target.value)}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-900"
                    />
                    <input
                      type="number"
                      placeholder="Port"
                      value={schedSmtpPort}
                      onChange={(e) => setSchedSmtpPort(Number(e.target.value) || 587)}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-900"
                    />
                    <input
                      type="email"
                      required
                      placeholder="From Email"
                      value={schedEmailFrom}
                      onChange={(e) => setSchedEmailFrom(e.target.value)}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-900"
                    />
                    <input
                      type="email"
                      required
                      placeholder="To Email"
                      value={schedEmailTo}
                      onChange={(e) => setSchedEmailTo(e.target.value)}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-900"
                    />
                  </div>
                ) : (
                  <input
                    type="url"
                    required
                    placeholder="https://hooks.slack.com/services/..."
                    value={schedWebhookUrl}
                    onChange={(e) => setSchedWebhookUrl(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-900"
                  />
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingSched}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                  >
                    {savingSched ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CalendarClock className="h-3.5 w-3.5" />}
                    <span>Save Schedule</span>
                  </button>
                </div>
              </form>

              <div className="space-y-2">
                {schedules.length === 0 ? (
                  <p className="py-6 text-center text-xs text-slate-500">
                    No recurring briefing schedules for this dashboard yet.
                  </p>
                ) : (
                  schedules.map((s) => (
                    <div
                      key={s.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 bg-white p-3.5 text-xs dark:border-slate-800 dark:bg-slate-950/40"
                    >
                      <div>
                        <div className="font-semibold text-slate-900 dark:text-white">{s.name}</div>
                        <div className="text-[11px] text-slate-500">
                          Cron <code className="font-mono">{s.cronExpression}</code> ·{' '}
                          {s.channel.type} ({s.channel.webhookUrlMasked ?? s.channel.emailTo ?? 'configured'})
                          {s.nextRunAt && ` · Next: ${new Date(s.nextRunAt).toLocaleString()}`}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={runningSchedId === s.id}
                          onClick={() => void handleRunSchedule(s.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                        >
                          {runningSchedId === s.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Play className="h-3.5 w-3.5" />
                          )}
                          <span>Run Now</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteSchedule(s.id)}
                          className="rounded-lg p-1.5 text-slate-400 hover:text-rose-600"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
