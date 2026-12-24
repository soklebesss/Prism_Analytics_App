import { useCallback, useEffect, useState } from 'react';
import { ArrowRight, GitCompare, History, Loader2, RotateCcw } from 'lucide-react';
import type { DatasetDetail, DatasetVersion, DatasetVersionDiff } from '@prism/shared';
import { api } from '../../api/client';

interface DatasetVersionsPanelProps {
  datasetId: string;
  onRolledBack: (dataset: DatasetDetail) => Promise<void>;
  onNotify: (msg: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function DatasetVersionsPanel({
  datasetId,
  onRolledBack,
  onNotify,
}: DatasetVersionsPanelProps) {
  const [versions, setVersions] = useState<DatasetVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [diff, setDiff] = useState<DatasetVersionDiff | null>(null);
  const [diffing, setDiffing] = useState(false);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);

  const loadVersions = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.listDatasetVersions(datasetId);
      setVersions(list);
      if (list.length >= 2) {
        setToId(list[0]!.id);
        setFromId(list[1]!.id);
      } else if (list.length === 1) {
        setToId(list[0]!.id);
        setFromId(list[0]!.id);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load dataset versions.');
    } finally {
      setLoading(false);
    }
  }, [datasetId, onNotify]);

  useEffect(() => {
    setDiff(null);
    void loadVersions();
  }, [loadVersions]);

  async function handleCompare() {
    if (!fromId || !toId) return;
    setDiffing(true);
    try {
      const res = await api.diffDatasetVersions(datasetId, fromId, toId);
      setDiff(res);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Version diff failed.');
    } finally {
      setDiffing(false);
    }
  }

  async function handleRollback(ver: DatasetVersion) {
    if (
      !window.confirm(
        `Roll back this dataset to v${ver.versionNumber} (${ver.rowCount.toLocaleString()} rows)? A new version snapshot will record the rollback.`,
      )
    ) {
      return;
    }
    setRollingBackId(ver.id);
    try {
      const res = await api.rollbackDatasetVersion(datasetId, ver.id);
      onNotify(`Rolled back to v${ver.versionNumber} (recorded as v${res.version?.versionNumber ?? '?'})`);
      await onRolledBack(res.dataset);
      await loadVersions();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Rollback failed.');
    } finally {
      setRollingBackId(null);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-xs text-slate-500">
        <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
        <span>Loading version history...</span>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      {/* Diff Selector Card */}
      {versions.length >= 2 && (
        <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <GitCompare className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  DuckDB Version Diff Engine
                </h2>
                <p className="text-xs text-slate-500">
                  Compare schema changes, row deltas, and numeric control totals across immutable
                  Parquet snapshots.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={fromId}
                onChange={(e) => setFromId(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.versionNumber} ({v.trigger})
                  </option>
                ))}
              </select>
              <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
              <select
                value={toId}
                onChange={(e) => setToId(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              >
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.versionNumber} ({v.trigger})
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={diffing || !fromId || !toId}
                onClick={() => void handleCompare()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {diffing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Compare</span>
              </button>
            </div>
          </div>

          {diff && (
            <div className="mt-4 space-y-4 border-t border-slate-100 pt-4 dark:border-slate-800">
              <div className="grid gap-3 sm:grid-cols-4">
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-950">
                  <div className="text-[10px] font-semibold uppercase text-slate-500">Row Delta</div>
                  <div
                    className={`mt-0.5 tabular-nums text-lg font-bold ${
                      diff.rowDelta > 0
                        ? 'text-emerald-600'
                        : diff.rowDelta < 0
                          ? 'text-rose-600'
                          : 'text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    {diff.rowDelta > 0 ? '+' : ''}
                    {diff.rowDelta.toLocaleString()}
                    {diff.rowDeltaPct !== null && (
                      <span className="ml-1 text-xs font-medium">
                        ({diff.rowDeltaPct > 0 ? '+' : ''}
                        {diff.rowDeltaPct}%)
                      </span>
                    )}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-950">
                  <div className="text-[10px] font-semibold uppercase text-slate-500">
                    Added Columns
                  </div>
                  <div className="mt-0.5 tabular-nums text-lg font-bold text-emerald-600">
                    {diff.addedColumns.length}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-950">
                  <div className="text-[10px] font-semibold uppercase text-slate-500">
                    Removed Columns
                  </div>
                  <div className="mt-0.5 tabular-nums text-lg font-bold text-rose-600">
                    {diff.removedColumns.length}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-950">
                  <div className="text-[10px] font-semibold uppercase text-slate-500">
                    Type Changes
                  </div>
                  <div className="mt-0.5 tabular-nums text-lg font-bold text-amber-600">
                    {diff.typeChangedColumns.length}
                  </div>
                </div>
              </div>

              {(diff.addedColumns.length > 0 ||
                diff.removedColumns.length > 0 ||
                diff.typeChangedColumns.length > 0) && (
                <div className="flex flex-wrap gap-1.5 text-xs">
                  {diff.addedColumns.map((c) => (
                    <span
                      key={`add-${c}`}
                      className="rounded-lg bg-emerald-50 px-2.5 py-1 font-mono text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                    >
                      + {c}
                    </span>
                  ))}
                  {diff.removedColumns.map((c) => (
                    <span
                      key={`rem-${c}`}
                      className="rounded-lg bg-rose-50 px-2.5 py-1 font-mono text-[11px] font-semibold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                    >
                      - {c}
                    </span>
                  ))}
                  {diff.typeChangedColumns.map((c) => (
                    <span
                      key={`chg-${c.column}`}
                      className="rounded-lg bg-amber-50 px-2.5 py-1 font-mono text-[11px] font-semibold text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                    >
                      ~ {c.column}: {c.fromType} → {c.toType}
                    </span>
                  ))}
                </div>
              )}

              {diff.controlTotalShifts.length > 0 && (
                <div className="overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 text-[11px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      <tr>
                        <th className="px-3 py-2">Numeric Column</th>
                        <th className="px-3 py-2">v{diff.fromVersion.versionNumber} Sum</th>
                        <th className="px-3 py-2">v{diff.toVersion.versionNumber} Sum</th>
                        <th className="px-3 py-2">Delta</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {diff.controlTotalShifts.map((s) => (
                        <tr key={s.column}>
                          <td className="px-3 py-1.5 font-mono font-medium">{s.column}</td>
                          <td className="tabular-nums px-3 py-1.5 text-slate-500">
                            {s.fromSum !== null ? s.fromSum.toLocaleString() : '—'}
                          </td>
                          <td className="tabular-nums px-3 py-1.5 font-medium">
                            {s.toSum !== null ? s.toSum.toLocaleString() : '—'}
                          </td>
                          <td className="tabular-nums px-3 py-1.5">
                            {s.delta !== null
                              ? `${s.delta > 0 ? '+' : ''}${s.delta.toLocaleString()}${
                                  s.deltaPct !== null
                                    ? ` (${s.deltaPct > 0 ? '+' : ''}${s.deltaPct}%)`
                                    : ''
                                }`
                              : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Version Timeline */}
      <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex items-center gap-2">
          <History className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Immutable Version Snapshots ({versions.length})
          </h2>
        </div>

        {versions.length === 0 ? (
          <p className="text-xs text-slate-500">
            No version snapshots recorded yet. Refresh or replace this dataset to capture versioned
            Parquet snapshots.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {versions.map((v, idx) => (
              <div
                key={v.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 font-mono text-[11px] font-bold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                      v{v.versionNumber}
                    </span>
                    {idx === 0 && (
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                        Current
                      </span>
                    )}
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {v.trigger}
                    </span>
                    <span className="tabular-nums text-slate-600 dark:text-slate-300">
                      {v.rowCount.toLocaleString()} rows · {v.columnCount} cols ·{' '}
                      {formatBytes(v.sizeBytes)}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500">
                    {new Date(v.createdAt).toLocaleString()}
                    {v.note ? ` · ${v.note}` : ''}
                  </div>
                </div>

                {idx > 0 && (
                  <button
                    type="button"
                    disabled={rollingBackId === v.id}
                    onClick={() => void handleRollback(v)}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                  >
                    {rollingBackId === v.id ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <RotateCcw className="h-3 w-3" />
                    )}
                    <span>Rollback to v{v.versionNumber}</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
