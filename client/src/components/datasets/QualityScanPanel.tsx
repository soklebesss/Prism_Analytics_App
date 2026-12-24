import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Link2,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import type { DataQualityReport } from '@prism/shared';
import { api } from '../../api/client';

interface QualityScanPanelProps {
  datasetId: string;
}

export function QualityScanPanel({ datasetId }: QualityScanPanelProps) {
  const [report, setReport] = useState<DataQualityReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runScan = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.runDatasetQualityScan(datasetId);
      setReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Quality scan failed.');
    } finally {
      setLoading(false);
    }
  }, [datasetId]);

  useEffect(() => {
    void runScan();
  }, [runScan]);

  if (loading && !report) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
        <span>Running DuckDB Data Quality Scan (0 LLM tokens)...</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="mx-auto max-w-3xl rounded-2xl border border-rose-300 bg-rose-50 p-4 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
        <div className="flex items-center gap-2 font-semibold">
          <AlertCircle className="h-4 w-4" />
          <span>{error}</span>
        </div>
      </div>
    );
  }

  if (!report) return null;

  const scoreTone =
    report.overallScore >= 85
      ? 'text-emerald-600 dark:text-emerald-400'
      : report.overallScore >= 65
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-rose-600 dark:text-rose-400';

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      {/* Summary Row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-900 dark:text-white">
            <Sparkles className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
            <span>On-Demand DuckDB Data Quality Report</span>
          </h2>
          <p className="text-xs text-slate-500">
            Deterministic health, outlier, PII, and cross-dataset join scan · Zero LLM tokens spent
          </p>
        </div>
        <button
          type="button"
          onClick={() => void runScan()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Re-Scan Dataset</span>
        </button>
      </div>

      {/* KPI Tiles */}
      <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-5">
        <div className="prism-card rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] font-semibold uppercase text-slate-500">Health Score</div>
          <div className={`mt-1 text-2xl font-bold tabular-nums ${scoreTone}`}>
            {report.overallScore} / 100
          </div>
        </div>
        <div className="prism-card rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] font-semibold uppercase text-slate-500">Storage Engine</div>
          <div className="mt-1 text-lg font-bold uppercase text-indigo-600 dark:text-indigo-400">
            {report.storageFormat === 'parquet' ? 'Parquet · DuckDB' : 'SQLite'}
          </div>
        </div>
        <div className="prism-card rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] font-semibold uppercase text-slate-500">Exact Duplicates</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-white">
            {report.exactDuplicateRows.toLocaleString()}
            <span className="ml-1.5 text-xs font-medium text-slate-500">
              ({report.duplicatePct}%)
            </span>
          </div>
        </div>
        <div className="prism-card rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] font-semibold uppercase text-slate-500">Detected PII Cols</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-amber-600 dark:text-amber-400">
            {report.piiColumns.length}
          </div>
        </div>
        <div className="prism-card rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-[11px] font-semibold uppercase text-slate-500">Join Candidates</div>
          <div className="mt-1 text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
            {report.candidateJoinKeys.length}
          </div>
        </div>
      </div>

      {/* Per-column Diagnostics */}
      <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <h3 className="mb-3 text-sm font-semibold text-slate-900 dark:text-white">
          Column Health Breakdown ({report.columns.length})
        </h3>
        <div className="max-h-96 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-100 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              <tr>
                <th className="px-3 py-2 font-semibold">Column</th>
                <th className="px-3 py-2 font-semibold">Type</th>
                <th className="px-3 py-2 text-right font-semibold">Null %</th>
                <th className="px-3 py-2 text-right font-semibold">Distinct</th>
                <th className="px-3 py-2 text-right font-semibold">Outliers</th>
                <th className="px-3 py-2 font-semibold">Findings</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {report.columns.map((c) => (
                <tr key={c.column}>
                  <td className="px-3 py-2 font-mono font-semibold text-slate-900 dark:text-white">
                    <span className="inline-flex items-center gap-1.5">
                      {c.column}
                      {c.isPii && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
                          <ShieldAlert className="h-2.5 w-2.5" />
                          {c.piiType ?? 'PII'}
                        </span>
                      )}
                    </span>
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] text-slate-500">{c.type}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{c.nullPct}%</td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {c.distinctCount.toLocaleString()}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {c.outlierCount > 0 ? (
                      <span className="font-semibold text-amber-600">{c.outlierCount}</span>
                    ) : (
                      '0'
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {c.issues.length === 0 ? (
                      <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Clean
                      </span>
                    ) : (
                      <div className="flex flex-wrap gap-1">
                        {c.issues.map((issue, i) => (
                          <span
                            key={i}
                            className="rounded-md bg-amber-50 px-2 py-0.5 text-[11px] text-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                          >
                            {issue}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Candidate Join Keys */}
      {report.candidateJoinKeys.length > 0 && (
        <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white">
            <Link2 className="h-4 w-4 text-indigo-500" />
            <span>Discovered Cross-Dataset Join Keys</span>
          </h3>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {report.candidateJoinKeys.map((jk, i) => (
              <div
                key={i}
                className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-950/50"
              >
                <div>
                  <span className="font-mono font-semibold text-indigo-700 dark:text-indigo-300">
                    {jk.sourceColumn}
                  </span>{' '}
                  ↔{' '}
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {jk.targetDatasetName}
                  </span>
                  .<span className="font-mono">{jk.targetColumn}</span>
                </div>
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                  {Math.round(jk.overlapRatio * 100)}% overlap
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
