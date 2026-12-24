import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Download,
  FileCheck2,
  Loader2,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { CurationAuditReport } from '@prism/shared';
import { api } from '../../api/client';

interface CurationAuditPanelProps {
  report: CurationAuditReport;
  onNotify?: (msg: string) => void;
}

export function CurationAuditPanel({ report, onNotify }: CurationAuditPanelProps) {
  const [showScript, setShowScript] = useState(false);
  const [scriptCode, setScriptCode] = useState<string | null>(null);
  const [loadingScript, setLoadingScript] = useState(false);
  const [copied, setCopied] = useState(false);
  const [saveRecipeOpen, setSaveRecipeOpen] = useState(false);
  const [recipeName, setRecipeName] = useState('');
  const [recipeAutoHeal, setRecipeAutoHeal] = useState(true);
  const [savingRecipe, setSavingRecipe] = useState(false);
  const [savedRecipeMsg, setSavedRecipeMsg] = useState<string | null>(null);

  useEffect(() => {
    setShowScript(false);
    setScriptCode(null);
    setSaveRecipeOpen(false);
    setSavedRecipeMsg(null);
  }, [report.job_id]);

  async function handleSaveAsRecipe() {
    if (!recipeName.trim()) return;
    setSavingRecipe(true);
    try {
      const created = await api.createRecipe({
        name: recipeName.trim(),
        fromJobId: report.job_id,
        autoHealOnDrift: recipeAutoHeal,
      });
      setSaveRecipeOpen(false);
      setRecipeName('');
      const msg = `Saved recipe "${created.name}" v${created.version} (re-runnable with 0 LLM tokens)`;
      setSavedRecipeMsg(msg);
      onNotify?.(msg);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save recipe.';
      setSavedRecipeMsg(msg);
      onNotify?.(msg);
    } finally {
      setSavingRecipe(false);
    }
  }

  async function handleToggleScript() {
    if (showScript) {
      setShowScript(false);
      return;
    }
    setShowScript(true);
    if (scriptCode !== null) return;
    setLoadingScript(true);
    try {
      const res = await api.getCurationJobScript(report.job_id);
      setScriptCode(res.code);
    } catch {
      setScriptCode('# Unable to load persisted curation script.');
    } finally {
      setLoadingScript(false);
    }
  }

  function handleCopyScript() {
    if (!scriptCode) return;
    void navigator.clipboard.writeText(scriptCode);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  }

  const statusMeta =
    report.status === 'success'
      ? {
          label: 'Verified & Clean',
          icon: CheckCircle2,
          banner:
            'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200',
        }
      : report.status === 'warning'
        ? {
            label: 'Verified with Warnings',
            icon: AlertTriangle,
            banner:
              'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200',
          }
        : {
            label: 'Verification Failed',
            icon: XCircle,
            banner:
              'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200',
          };

  const StatusIcon = statusMeta.icon;
  const retentionPct =
    report.metrics.raw_rows > 0
      ? ((report.metrics.clean_rows / report.metrics.raw_rows) * 100).toFixed(1)
      : '100.0';

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      {/* Status Banner */}
      <div className={`prism-card flex flex-wrap items-center justify-between gap-4 rounded-2xl border p-5 ${statusMeta.banner}`}>
        <div className="flex items-start gap-3">
          <StatusIcon className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold">{statusMeta.label}</h2>
              <span className="rounded-full bg-white/70 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-800 dark:bg-slate-900/60 dark:text-slate-200">
                {report.job_id}
              </span>
              {report.privacy_mode_schema_only && (
                <span className="inline-flex items-center gap-1 rounded-full bg-white/80 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-slate-900/70 dark:text-emerald-300">
                  <ShieldCheck className="h-3 w-3" />
                  Schema-Only Privacy
                </span>
              )}
            </div>
            <p className="mt-1 text-xs opacity-90">
              Planned by <strong>{report.provider_used}</strong> ({report.model_used}) •{' '}
              {report.attempts} {report.attempts === 1 ? 'attempt' : 'attempts'} •{' '}
              {(report.metrics.duration_ms / 1000).toFixed(2)}s total runtime
            </p>
          </div>
        </div>

        <div className="tabular-nums text-right">
          <div className="text-xs font-medium opacity-80">Row Retention</div>
          <div className="text-xl font-bold">{retentionPct}%</div>
        </div>
      </div>

      {/* Metrics Tiles */}
      <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-5">
        {[
          { label: 'Raw Rows', value: report.metrics.raw_rows.toLocaleString(), tone: 'text-slate-900 dark:text-white' },
          { label: 'Clean Rows', value: report.metrics.clean_rows.toLocaleString(), tone: 'text-emerald-600 dark:text-emerald-400' },
          { label: 'Rows Removed', value: report.metrics.rows_removed.toLocaleString(), tone: 'text-amber-600 dark:text-amber-400' },
          { label: 'Nulls Fixed', value: report.metrics.nulls_fixed.toLocaleString(), tone: 'text-indigo-600 dark:text-indigo-400' },
          { label: 'Type Casts', value: report.metrics.type_casts.toLocaleString(), tone: 'text-rose-600 dark:text-rose-400' },
        ].map((tile) => (
          <div
            key={tile.label}
            className="prism-card rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              {tile.label}
            </div>
            <div className={`tabular-nums mt-1 text-2xl font-bold ${tile.tone}`}>{tile.value}</div>
          </div>
        ))}
      </div>

      {/* Warnings */}
      {report.warnings.length > 0 && (
        <div className="prism-card rounded-2xl border border-amber-200 bg-white p-5 dark:border-amber-900/60 dark:bg-slate-900">
          <h3 className="mb-2.5 flex items-center gap-2 text-sm font-semibold text-amber-800 dark:text-amber-300">
            <AlertTriangle className="h-4 w-4" />
            <span>Audit Warnings &amp; Notes ({report.warnings.length})</span>
          </h3>
          <ul className="space-y-1.5 text-xs text-slate-700 dark:text-slate-300">
            {report.warnings.map((w, idx) => (
              <li
                key={idx}
                className="rounded-xl border border-amber-100 bg-amber-50/70 px-3 py-2 dark:border-amber-900/40 dark:bg-amber-950/30"
              >
                {w}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Provenance + Control Totals + Schema Diff */}
      <div className="grid gap-5 lg:grid-cols-2">
        <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
            <FileCheck2 className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <span>Immutable Provenance</span>
          </h3>
          <div className="space-y-3 text-xs">
            <div>
              <div className="mb-1 text-[11px] font-semibold uppercase text-slate-500">
                Read-Only Raw Inputs
              </div>
              <div className="flex flex-wrap gap-1.5">
                {report.files_processed.map((f) => (
                  <span
                    key={f}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
                  >
                    {f}
                  </span>
                ))}
              </div>
            </div>
            <div>
              <div className="mb-1 text-[11px] font-semibold uppercase text-slate-500">
                Curated Outputs
              </div>
              <div className="flex flex-wrap gap-1.5">
                {report.output_files.length === 0 ? (
                  <span className="text-slate-400">None produced</span>
                ) : (
                  report.output_files.map((f) => (
                    <span
                      key={f}
                      className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-mono text-[11px] text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                    >
                      {f}
                    </span>
                  ))
                )}
              </div>
              {report.output_files.length > 0 && report.status !== 'failed' && (
                <div className="mt-3 flex flex-wrap gap-2">
                  <a
                    href={api.getCurationExportUrl(report.job_id, 'parquet')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                  >
                    <Download className="h-3 w-3" />
                    Download Curated Parquet
                  </a>
                  <a
                    href={api.getCurationExportUrl(report.job_id, 'csv')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <Download className="h-3 w-3" />
                    Download Curated CSV
                  </a>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Numeric Control Totals */}
        <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="mb-3 text-sm font-semibold text-slate-900 dark:text-white">
            Numeric Control Totals (DuckDB Independent Gate)
          </h3>
          {!report.control_totals || report.control_totals.length === 0 ? (
            <p className="text-xs text-slate-500">No numeric control totals recorded.</p>
          ) : (
            <div className="max-h-48 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  <tr>
                    <th className="px-3 py-2 font-semibold">Column</th>
                    <th className="px-3 py-2 font-semibold">Raw Sum</th>
                    <th className="px-3 py-2 font-semibold">Clean Sum</th>
                    <th className="px-3 py-2 font-semibold">Delta</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {report.control_totals.map((ct) => (
                    <tr key={ct.column}>
                      <td className="px-3 py-1.5 font-medium">{ct.column}</td>
                      <td className="tabular-nums px-3 py-1.5 text-slate-500">
                        {ct.raw_sum !== null ? ct.raw_sum.toLocaleString() : '— (parsed)'}
                      </td>
                      <td className="tabular-nums px-3 py-1.5 font-medium">
                        {ct.clean_sum !== null ? ct.clean_sum.toLocaleString() : '—'}
                      </td>
                      <td className="tabular-nums px-3 py-1.5 text-slate-500">
                        {ct.delta_pct !== null ? `${ct.delta_pct > 0 ? '+' : ''}${ct.delta_pct}%` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Schema Diff */}
      {report.schema_diff && report.schema_diff.length > 0 && (
        <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="mb-3 text-sm font-semibold text-slate-900 dark:text-white">
            Schema Diff (Raw vs. Curated)
          </h3>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {report.schema_diff.map((entry) => {
              const changed =
                entry.raw_type &&
                entry.clean_type &&
                entry.raw_type.toUpperCase() !== entry.clean_type.toUpperCase();
              return (
                <div
                  key={entry.column}
                  className={`rounded-xl border px-3 py-2 text-xs ${
                    changed
                      ? 'border-indigo-200 bg-indigo-50/50 dark:border-indigo-800 dark:bg-indigo-950/30'
                      : 'border-slate-200 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-950/40'
                  }`}
                >
                  <div className="truncate font-semibold text-slate-900 dark:text-white">
                    {entry.column}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {entry.raw_type ?? 'NEW'} →{' '}
                    <span className="font-semibold text-indigo-700 dark:text-indigo-300">
                      {entry.clean_type ?? 'DROPPED'}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Generated Polars + Pandera Script */}
      {report.generated_script_path && (
        <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Code2 className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Audited Polars + Pandera Cleaning Script
              </h3>
            </div>
            <div className="flex items-center gap-2">
              {showScript && scriptCode && (
                <button
                  type="button"
                  onClick={handleCopyScript}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                  <span>{copied ? 'Copied' : 'Copy'}</span>
                </button>
              )}
              {report.status !== 'failed' && (
                <button
                  type="button"
                  onClick={() => {
                    setRecipeName(`Recipe (${report.files_processed[0] ?? report.job_id})`);
                    setSaveRecipeOpen((v) => !v);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                >
                  <BookmarkPlus className="h-3.5 w-3.5" />
                  <span>Save as Recipe</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleToggleScript()}
                className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300"
              >
                {showScript ? 'Hide Script' : 'Inspect Generated Script'}
              </button>
            </div>
          </div>

          {saveRecipeOpen && (
            <div className="mt-3 flex flex-wrap items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 text-xs dark:border-emerald-900/60 dark:bg-emerald-950/20">
              <input
                type="text"
                value={recipeName}
                onChange={(e) => setRecipeName(e.target.value)}
                placeholder="Recipe name..."
                className="min-w-[200px] flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={recipeAutoHeal}
                  onChange={(e) => setRecipeAutoHeal(e.target.checked)}
                />
                <span>Auto-heal on schema drift</span>
              </label>
              <button
                type="button"
                disabled={savingRecipe || !recipeName.trim()}
                onClick={() => void handleSaveAsRecipe()}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {savingRecipe && <Loader2 className="h-3 w-3 animate-spin" />}
                <span>Save Recipe</span>
              </button>
            </div>
          )}

          {savedRecipeMsg && (
            <div className="mt-2 rounded-lg bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
              {savedRecipeMsg}
            </div>
          )}

          {showScript && (
            <div className="mt-3">
              {loadingScript ? (
                <div className="flex items-center gap-2 py-4 text-xs text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
                  <span>Loading persisted script...</span>
                </div>
              ) : (
                <pre className="max-h-96 overflow-auto rounded-xl bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-200">
                  {scriptCode}
                </pre>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
