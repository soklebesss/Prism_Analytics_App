import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  FileSpreadsheet,
  Loader2,
  Settings,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  AiSettingsPublic,
  CurationAuditReport,
  CurationJobEvent,
  CurationProgressStage,
  CurationRecipe,
  DatasetDetail,
} from '@prism/shared';
import { api } from '../../api/client';

interface CurationUploadFormProps {
  onSuccess: (dataset: DatasetDetail) => void;
  onCancel: () => void;
  onOpenSettings?: () => void;
}

const STAGE_ORDER: Array<{ id: CurationProgressStage; label: string }> = [
  { id: 'profiling', label: 'DuckDB Profile' },
  { id: 'mapping', label: 'Value Map' },
  { id: 'planning', label: 'AI Planner' },
  { id: 'executing', label: 'Sandbox Run' },
  { id: 'verifying', label: 'DuckDB Gate' },
  { id: 'ingesting', label: 'Ingest Parquet' },
];

export function CurationUploadForm({
  onSuccess,
  onCancel,
  onOpenSettings,
}: CurationUploadFormProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const unsubRef = useRef<(() => void) | null>(null);

  const [mode, setMode] = useState<'ai' | 'recipe'>('ai');
  const [recipes, setRecipes] = useState<CurationRecipe[]>([]);
  const [selectedRecipeId, setSelectedRecipeId] = useState<string>('');

  const [files, setFiles] = useState<File[]>([]);
  const [name, setName] = useState('');
  const [instructions, setInstructions] = useState('');
  const [aiSettings, setAiSettings] = useState<AiSettingsPublic | null>(null);
  const [privacyMode, setPrivacyMode] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const [running, setRunning] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [liveEvents, setLiveEvents] = useState<CurationJobEvent[]>([]);
  const [cancelling, setCancelling] = useState(false);
  const [failedReport, setFailedReport] = useState<CurationAuditReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .getAiSettings()
      .then((res) => {
        setAiSettings(res.settings);
        setPrivacyMode(res.settings.privacy_mode_schema_only);
      })
      .catch(() => {});
    api
      .listRecipes()
      .then((list) => {
        setRecipes(list);
        if (list[0]) setSelectedRecipeId(list[0].id);
      })
      .catch(() => {});

    return () => {
      unsubRef.current?.();
      unsubRef.current = null;
    };
  }, []);

  function addFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    const incoming = Array.from(fileList);
    setFiles((prev) => {
      const next = [...prev, ...incoming].slice(0, 10);
      if (!name.trim() && next[0]) {
        const base = next[0].name.replace(/\.[^.]+$/, '');
        setName(next.length > 1 ? `${base} (Curated Multi-File)` : `${base} (Curated)`);
      }
      return next;
    });
    setFailedReport(null);
    setError(null);
  }

  function removeFile(idx: number) {
    setFiles((prev) => prev.filter((_, i) => i !== idx));
  }

  async function handleCancelActiveJob() {
    if (!activeJobId) return;
    setCancelling(true);
    try {
      await api.cancelCurationJob(activeJobId);
    } finally {
      setCancelling(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (files.length === 0) {
      setError('Add at least one raw file (CSV, Parquet, JSON, or Excel .xlsx).');
      return;
    }

    setRunning(true);
    setError(null);
    setFailedReport(null);
    setLiveEvents([]);
    setActiveJobId(null);

    if (mode === 'recipe') {
      if (!selectedRecipeId) {
        setError('Select a saved Curation Recipe first.');
        setRunning(false);
        return;
      }
      try {
        const res = await api.runRecipeOnFiles(selectedRecipeId, files, name.trim() || undefined);
        if (res.audit_report.status === 'failed' || !res.dataset) {
          setFailedReport(res.audit_report);
          setError(res.audit_report.error_summary || 'Recipe execution failed verification.');
          return;
        }
        onSuccess(res.dataset);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Recipe execution failed.');
      } finally {
        setRunning(false);
      }
      return;
    }

    // Async SSE Curation Pipeline
    try {
      const started = await api.runCurationAsync(files, {
        name: name.trim() || undefined,
        userInstructions: instructions.trim() || undefined,
        privacyMode,
      });
      setActiveJobId(started.job_id);

      unsubRef.current?.();
      unsubRef.current = api.subscribeCurationEvents(
        started.job_id,
        async (evt) => {
          setLiveEvents((prev) => [...prev, evt]);
          if (evt.stage === 'done') {
            setRunning(false);
            setActiveJobId(null);
            if (evt.dataset_id) {
              try {
                const ds = await api.getDataset(evt.dataset_id);
                onSuccess(ds);
                return;
              } catch {
                // fall through
              }
            }
            setError('Curation finished but dataset could not be loaded.');
          } else if (evt.stage === 'failed') {
            setRunning(false);
            setActiveJobId(null);
            if (evt.audit_report) setFailedReport(evt.audit_report);
            setError(evt.error || evt.message || 'Curation pipeline failed.');
          } else if (evt.stage === 'cancelled') {
            setRunning(false);
            setActiveJobId(null);
            setError('Curation job was cancelled.');
          }
        },
        () => {
          setRunning(false);
          setActiveJobId(null);
          setError('Lost live progress stream connection. Check Curation Jobs for status.');
        },
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start curation job.');
      setRunning(false);
    }
  }

  const needsCloudKey =
    mode === 'ai' &&
    aiSettings?.mode === 'cloud' &&
    !aiSettings.has_api_key &&
    aiSettings.provider !== 'custom_openai';

  const latestEvent = liveEvents[liveEvents.length - 1];
  const seenStages = new Set(liveEvents.map((e) => e.stage));

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {/* Mode Switcher */}
      <div className="grid grid-cols-2 gap-2 rounded-2xl border border-slate-200 bg-slate-50 p-1 text-xs font-semibold dark:border-slate-800 dark:bg-slate-950">
        <button
          type="button"
          onClick={() => setMode('ai')}
          className={`flex items-center justify-center gap-1.5 rounded-xl py-2 transition ${
            mode === 'ai'
              ? 'bg-white text-indigo-700 shadow-xs dark:bg-slate-800 dark:text-indigo-300'
              : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5" />
          <span>AI Planner (Live SSE)</span>
        </button>
        <button
          type="button"
          onClick={() => setMode('recipe')}
          className={`flex items-center justify-center gap-1.5 rounded-xl py-2 transition ${
            mode === 'recipe'
              ? 'bg-white text-emerald-700 shadow-xs dark:bg-slate-800 dark:text-emerald-300'
              : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
          }`}
        >
          <BookOpen className="h-3.5 w-3.5" />
          <span>Saved Recipe (0 Tokens · {recipes.length})</span>
        </button>
      </div>

      {mode === 'ai' ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-indigo-200 bg-indigo-50/70 px-4 py-3 text-xs dark:border-indigo-900/70 dark:bg-indigo-950/40">
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5 font-semibold text-indigo-800 dark:text-indigo-200">
              <Sparkles className="h-3.5 w-3.5" />
              <span>
                Planner: {aiSettings ? `${aiSettings.provider} · ${aiSettings.model}` : 'Loading...'}
              </span>
            </div>
            <div className="text-[11px] text-indigo-700/80 dark:text-indigo-300/80">
              DuckDB Profiler → AI Polars + Pandera Planner → Sandboxed Execution → DuckDB Verification Gate
            </div>
          </div>

          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-50 dark:border-indigo-700 dark:bg-slate-900 dark:text-indigo-300"
            >
              <Settings className="h-3.5 w-3.5" />
              <span>AI Settings</span>
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-2 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-3.5 text-xs dark:border-emerald-900/60 dark:bg-emerald-950/30">
          <label className="block font-semibold text-emerald-800 dark:text-emerald-200">
            Choose Deterministic Curation Recipe
          </label>
          {recipes.length === 0 ? (
            <p className="text-emerald-700/80 dark:text-emerald-300/80">
              No saved recipes yet. Run an AI curation job and click &ldquo;Save as Recipe&rdquo; or
              create a step recipe in the Curation Recipes tab.
            </p>
          ) : (
            <select
              value={selectedRecipeId}
              onChange={(e) => setSelectedRecipeId(e.target.value)}
              className="w-full rounded-xl border border-emerald-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-emerald-800 dark:bg-slate-900 dark:text-white"
            >
              {recipes.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} (v{r.version} · {r.autoHealOnDrift ? 'Auto-Heal ON' : '0-Token Strict'})
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {needsCloudKey && (
        <div className="flex items-start gap-2 rounded-2xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            Cloud provider <strong>{aiSettings?.provider}</strong> does not have an API key saved yet.
            Open <strong>AI Settings</strong> to add a key or switch to a Local LLM (Ollama / LM Studio).
          </span>
        </div>
      )}

      {/* Multi-file Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          addFiles(e.dataTransfer.files);
        }}
        onClick={() => inputRef.current?.click()}
        className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-6 text-center transition ${
          dragActive
            ? 'border-indigo-500 bg-indigo-50/60 dark:bg-indigo-950/30'
            : 'border-slate-300 bg-slate-50/70 hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-950/40 dark:hover:border-indigo-500'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          accept=".csv,.tsv,.parquet,.json,.ndjson,.jsonl,.xlsx"
          className="hidden"
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <div className="mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-indigo-50 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-400">
          <Upload className="h-5 w-5" />
        </div>
        <div className="text-sm font-medium text-slate-900 dark:text-white">
          Drop one or multiple messy datasets, or{' '}
          <span className="text-indigo-600 dark:text-indigo-400">browse</span>
        </div>
        <div className="mt-1 text-xs text-slate-500">
          CSV, Parquet, JSON, NDJSON, or Excel (.xlsx) • Original raw files remain strictly read-only
        </div>
      </div>

      {/* Staged file chips */}
      {files.length > 0 && (
        <div className="space-y-1.5 rounded-2xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/50">
          <div className="text-[11px] font-semibold uppercase text-slate-500">
            Selected Raw Files ({files.length})
          </div>
          <div className="space-y-1.5">
            {files.map((f, idx) => (
              <div
                key={`${f.name}-${idx}`}
                className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-800 dark:bg-slate-900"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <FileSpreadsheet className="h-4 w-4 shrink-0 text-emerald-600" />
                  <span className="truncate font-medium text-slate-900 dark:text-white">
                    {f.name}
                  </span>
                  <span className="shrink-0 text-slate-400">
                    ({(f.size / 1024).toFixed(1)} KB)
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => removeFile(idx)}
                  className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Name & Cleaning Hints */}
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
            Curated Dataset Name
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Clean Sales + Customers"
            className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
          />
        </div>

        {mode === 'ai' && (
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Cleaning &amp; Join Hints (optional)
            </label>
            <textarea
              rows={2}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="e.g. Join orders.csv and customers.json on customer_id, clamp negative discounts to 0, normalize date formats to ISO YYYY-MM-DD."
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
            />
          </div>
        )}
      </div>

      {/* Per-job Privacy Mode Toggle */}
      {mode === 'ai' && (
        <label className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50/70 px-4 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-950/50">
          <span className="flex items-center gap-2 font-medium text-slate-700 dark:text-slate-200">
            <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
            <span>Schema-Only Privacy Mode (withhold sample rows from LLM)</span>
          </span>
          <input
            type="checkbox"
            checked={privacyMode}
            onChange={(e) => setPrivacyMode(e.target.checked)}
            className="h-4 w-4 accent-emerald-600"
          />
        </label>
      )}

      {/* Live SSE Stage Progress Timeline */}
      {running && (
        <div className="space-y-3 rounded-2xl border border-indigo-200 bg-indigo-50/80 p-4 text-xs text-indigo-900 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-100">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-600 dark:text-indigo-400" />
              <span className="font-semibold">
                {latestEvent?.message ||
                  (mode === 'recipe'
                    ? 'Executing deterministic recipe...'
                    : 'Starting curation pipeline...')}
              </span>
            </div>
            {activeJobId && (
              <button
                type="button"
                disabled={cancelling}
                onClick={() => void handleCancelActiveJob()}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-300"
              >
                <Square className="h-3 w-3" />
                <span>{cancelling ? 'Cancelling...' : 'Cancel Job'}</span>
              </button>
            )}
          </div>

          {mode === 'ai' && (
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
              {STAGE_ORDER.map((s) => {
                const isActive = latestEvent?.stage === s.id;
                const isDone = seenStages.has(s.id) && !isActive;
                return (
                  <div
                    key={s.id}
                    className={`flex items-center gap-1 rounded-lg border px-2 py-1 text-[10px] font-medium ${
                      isActive
                        ? 'border-indigo-500 bg-indigo-600 text-white'
                        : isDone
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                          : 'border-slate-200 bg-white/70 text-slate-400 dark:border-slate-800 dark:bg-slate-900/50'
                    }`}
                  >
                    {isDone ? (
                      <CheckCircle2 className="h-3 w-3 shrink-0" />
                    ) : isActive ? (
                      <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                    ) : null}
                    <span className="truncate">{s.label}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="space-y-2 rounded-2xl border border-rose-300 bg-rose-50 p-3.5 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-200">
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
          {failedReport && (
            <div className="pl-6 text-[11px] opacity-90">
              Job <code>{failedReport.job_id}</code> • Attempts: {failedReport.attempts} • Provider:{' '}
              {failedReport.provider_used} ({failedReport.model_used})
            </div>
          )}
        </div>
      )}

      <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 pt-4 dark:border-slate-800">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={
            files.length === 0 ||
            running ||
            needsCloudKey ||
            (mode === 'recipe' && !selectedRecipeId)
          }
          className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#1f5bf5] to-[#2e78ff] px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:from-[#1746cc] hover:to-[#1f5bf5] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {running ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : mode === 'recipe' ? (
            <BookOpen className="h-4 w-4" />
          ) : (
            <Sparkles className="h-4 w-4" />
          )}
          <span>
            {mode === 'recipe' ? 'Run Recipe (0 LLM Tokens)' : 'Curate, Verify & Generate Charts'}
          </span>
        </button>
      </div>
    </form>
  );
}
