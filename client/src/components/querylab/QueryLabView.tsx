import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Bookmark,
  ChevronDown,
  ChevronRight,
  Clock,
  Database,
  GitMerge,
  Layers,
  Loader2,
  Pin,
  Play,
  Plus,
  Save,
  Sparkles,
  Table2,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DashboardDetail,
  DashboardSummary,
  DatasetDetail,
  DatasetRelationship,
  JoinType,
  QueryLabExecuteResult,
  QueryLabTableInfo,
  RelationshipSuggestion,
  SavedQuery,
} from '@prism/shared';
import { api } from '../../api/client';

interface QueryLabViewProps {
  dashboards: DashboardSummary[];
  onDatasetCreated: (dataset: DatasetDetail) => Promise<void>;
  onDashboardCreatedOrUpdated: (dashboard: DashboardDetail) => Promise<void>;
  onNotify: (msg: string) => void;
}

type LeftTab = 'tables' | 'joins' | 'saved';

export function QueryLabView({
  dashboards,
  onDatasetCreated,
  onDashboardCreatedOrUpdated,
  onNotify,
}: QueryLabViewProps) {
  const [tables, setTables] = useState<QueryLabTableInfo[]>([]);
  const [savedQueries, setSavedQueries] = useState<SavedQuery[]>([]);
  const [relationships, setRelationships] = useState<DatasetRelationship[]>([]);
  const [suggestions, setSuggestions] = useState<RelationshipSuggestion[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(true);

  const [leftTab, setLeftTab] = useState<LeftTab>('tables');
  const [expandedTables, setExpandedTables] = useState<Record<string, boolean>>({});
  const [selectedRelIds, setSelectedRelIds] = useState<string[]>([]);
  const [detectingJoins, setDetectingJoins] = useState(false);

  // SQL Editor & Result
  const [sql, setSql] = useState('');
  const [activeQueryId, setActiveQueryId] = useState<string | null>(null);
  const [rowLimit, setRowLimit] = useState(500);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<QueryLabExecuteResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Modals / Inline Forms
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saveDesc, setSaveDesc] = useState('');
  const [savingQuery, setSavingQuery] = useState(false);

  const [materializeOpen, setMaterializeOpen] = useState(false);
  const [matName, setMatName] = useState('');
  const [matDesc, setMatDesc] = useState('');
  const [materializing, setMaterializing] = useState(false);

  const [pinOpen, setPinOpen] = useState(false);
  const [pinDatasetName, setPinDatasetName] = useState('');
  const [pinWidgetTitle, setPinWidgetTitle] = useState('');
  const [pinDashId, setPinDashId] = useState<string>(dashboards[0]?.id || '__new__');
  const [pinNewDashName, setPinNewDashName] = useState('');
  const [pinning, setPinning] = useState(false);

  // Add Relationship Form
  const [addRelOpen, setAddRelOpen] = useState(false);
  const [relLeftDs, setRelLeftDs] = useState('');
  const [relLeftCol, setRelLeftCol] = useState('');
  const [relRightDs, setRelRightDs] = useState('');
  const [relRightCol, setRelRightCol] = useState('');
  const [relJoinType, setRelJoinType] = useState<JoinType>('left');

  const loadAll = useCallback(async () => {
    setLoadingCatalog(true);
    try {
      const [tbls, sqs, rels] = await Promise.all([
        api.listQueryLabTables(),
        api.listSavedQueries(),
        api.listRelationships(),
      ]);
      setTables(tbls);
      setSavedQueries(sqs);
      setRelationships(rels);
      if (tbls.length > 0 && !sql.trim()) {
        setSql(`SELECT *\nFROM ${tbls[0]!.sqlName}\nLIMIT 100`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load Query Lab catalog.');
    } finally {
      setLoadingCatalog(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onNotify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const tableById = useMemo(() => new Map(tables.map((t) => [t.datasetId, t])), [tables]);

  async function handleRun() {
    if (!sql.trim()) return;
    setRunning(true);
    setError(null);
    try {
      const res = await api.executeQueryLab({ sql, limit: rowLimit });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Query execution failed.');
    } finally {
      setRunning(false);
    }
  }

  async function handleSaveQuery() {
    if (!saveName.trim() || !sql.trim()) return;
    setSavingQuery(true);
    try {
      if (activeQueryId) {
        const updated = await api.updateSavedQuery(activeQueryId, {
          name: saveName.trim(),
          description: saveDesc.trim() || null,
          sql,
        });
        setSavedQueries((prev) => prev.map((q) => (q.id === updated.id ? updated : q)));
        onNotify(`Updated saved query "${updated.name}"`);
      } else {
        const created = await api.createSavedQuery({
          name: saveName.trim(),
          description: saveDesc.trim() || null,
          sql,
        });
        setSavedQueries((prev) => [created, ...prev]);
        setActiveQueryId(created.id);
        onNotify(`Saved query "${created.name}"`);
      }
      setSaveOpen(false);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save query.');
    } finally {
      setSavingQuery(false);
    }
  }

  async function handleDeleteSavedQuery(q: SavedQuery) {
    if (!window.confirm(`Delete saved query "${q.name}"?`)) return;
    try {
      await api.deleteSavedQuery(q.id);
      setSavedQueries((prev) => prev.filter((item) => item.id !== q.id));
      if (activeQueryId === q.id) setActiveQueryId(null);
      onNotify(`Deleted query "${q.name}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Delete failed.');
    }
  }

  async function handleMaterialize() {
    if (!matName.trim() || !sql.trim()) return;
    setMaterializing(true);
    try {
      const res = await api.materializeQueryLab({
        name: matName.trim(),
        description: matDesc.trim() || null,
        sql,
        savedQueryId: activeQueryId,
      });
      setMaterializeOpen(false);
      setMatName('');
      setMatDesc('');
      onNotify(
        `Materialized "${res.dataset.name}" (${res.dataset.rowCount.toLocaleString()} rows in ${res.durationMs}ms)`,
      );
      await onDatasetCreated(res.dataset);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Materialization failed.');
    } finally {
      setMaterializing(false);
    }
  }

  async function handlePin() {
    if (!pinDatasetName.trim() || !sql.trim()) return;
    if (pinDashId === '__new__' && !pinNewDashName.trim()) return;
    setPinning(true);
    try {
      const res = await api.pinQueryLab({
        name: pinDatasetName.trim(),
        sql,
        widgetTitle: pinWidgetTitle.trim() || pinDatasetName.trim(),
        dashboardId: pinDashId !== '__new__' ? pinDashId : undefined,
        newDashboardName: pinDashId === '__new__' ? pinNewDashName.trim() : undefined,
      });
      setPinOpen(false);
      onNotify(`Pinned "${res.widget.title}" to "${res.dashboard.name}"`);
      await onDashboardCreatedOrUpdated(res.dashboard);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Pin to dashboard failed.');
    } finally {
      setPinning(false);
    }
  }

  async function handleDetectJoins() {
    setDetectingJoins(true);
    try {
      const found = await api.suggestRelationships();
      setSuggestions(found);
      if (found.length === 0) {
        onNotify('No new cross-dataset join key candidates found.');
      } else {
        onNotify(`Detected ${found.length} candidate join relationship(s).`);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Join detection failed.');
    } finally {
      setDetectingJoins(false);
    }
  }

  async function handleAcceptSuggestion(s: RelationshipSuggestion) {
    try {
      const created = await api.createRelationship({
        name: `${s.leftSqlName} → ${s.rightSqlName}`,
        leftDatasetId: s.leftDatasetId,
        leftColumn: s.leftColumn,
        rightDatasetId: s.rightDatasetId,
        rightColumn: s.rightColumn,
        joinType: 'left',
      });
      setRelationships((prev) => [...prev, created]);
      setSuggestions((prev) => prev.filter((item) => item !== s));
      onNotify(`Saved join ${s.leftSqlName}.${s.leftColumn} = ${s.rightSqlName}.${s.rightColumn}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save join.');
    }
  }

  async function handleCreateRelationship() {
    if (!relLeftDs || !relLeftCol || !relRightDs || !relRightCol) return;
    try {
      const created = await api.createRelationship({
        leftDatasetId: relLeftDs,
        leftColumn: relLeftCol,
        rightDatasetId: relRightDs,
        rightColumn: relRightCol,
        joinType: relJoinType,
      });
      setRelationships((prev) => [...prev, created]);
      setAddRelOpen(false);
      onNotify('Created dataset join relationship.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create relationship.');
    }
  }

  async function handleDeleteRelationship(id: string) {
    try {
      await api.deleteRelationship(id);
      setRelationships((prev) => prev.filter((r) => r.id !== id));
      setSelectedRelIds((prev) => prev.filter((x) => x !== id));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to delete relationship.');
    }
  }

  async function handleGenerateJoinSql(ids: string[]) {
    if (ids.length === 0) return;
    try {
      const generated = await api.generateJoinSql(ids);
      setSql(generated);
      setActiveQueryId(null);
      onNotify('Generated multi-dataset JOIN SQL in editor.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to generate JOIN SQL.');
    }
  }

  const insertSnippet = (text: string) => {
    setSql((prev) => (prev ? `${prev}${prev.endsWith(' ') || prev.endsWith('\n') ? '' : ' '}${text}` : text));
  };

  const leftCols = tableById.get(relLeftDs)?.columns ?? [];
  const rightCols = tableById.get(relRightDs)?.columns ?? [];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Header */}
      <header className="shrink-0 border-b border-slate-200 bg-white px-6 py-3.5 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/70 dark:text-indigo-400">
              <Terminal className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">
                SQL / DuckDB Query Lab
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Read-only sandboxed DuckDB across {tables.length} workspace table
                {tables.length === 1 ? '' : 's'} (Parquet &amp; SQLite)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={rowLimit}
              onChange={(e) => setRowLimit(Number(e.target.value))}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              title="Maximum preview rows"
            >
              <option value={100}>Limit 100</option>
              <option value={500}>Limit 500</option>
              <option value={1000}>Limit 1,000</option>
              <option value={5000}>Limit 5,000</option>
            </select>

            <button
              type="button"
              onClick={() => {
                const existing = savedQueries.find((q) => q.id === activeQueryId);
                setSaveName(existing?.name ?? '');
                setSaveDesc(existing?.description ?? '');
                setSaveOpen(true);
              }}
              disabled={!sql.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Save className="h-3.5 w-3.5" />
              <span>Save</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setMatName('');
                setMatDesc('');
                setMaterializeOpen(true);
              }}
              disabled={!sql.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-violet-300 bg-violet-50 px-3 py-1.5 text-xs font-semibold text-violet-700 hover:bg-violet-100 disabled:opacity-50 dark:border-violet-800 dark:bg-violet-950/50 dark:text-violet-300"
            >
              <Layers className="h-3.5 w-3.5" />
              <span>Materialize View</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setPinDatasetName('');
                setPinWidgetTitle('');
                setPinDashId(dashboards[0]?.id || '__new__');
                setPinNewDashName('');
                setPinOpen(true);
              }}
              disabled={!sql.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Pin className="h-3.5 w-3.5" />
              <span>Pin to Dashboard</span>
            </button>

            <button
              type="button"
              onClick={() => void handleRun()}
              disabled={running || !sql.trim()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-50"
            >
              {running ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              <span>Run SQL</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Split Workspace */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Catalog / Joins / Saved Panel */}
        <aside className="flex w-80 shrink-0 flex-col border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <div className="grid grid-cols-3 border-b border-slate-200 text-xs font-semibold dark:border-slate-800">
            {[
              { id: 'tables' as const, label: `Tables (${tables.length})`, icon: Table2 },
              { id: 'joins' as const, label: `Joins (${relationships.length})`, icon: GitMerge },
              { id: 'saved' as const, label: `Saved (${savedQueries.length})`, icon: Bookmark },
            ].map((t) => {
              const Icon = t.icon;
              const active = leftTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setLeftTab(t.id)}
                  className={`flex items-center justify-center gap-1 border-b-2 px-2 py-2.5 transition ${
                    active
                      ? 'border-indigo-600 text-indigo-600 dark:border-indigo-400 dark:text-indigo-400'
                      : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{t.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex-1 overflow-y-auto p-3">
            {loadingCatalog ? (
              <div className="flex items-center gap-2 p-2 text-xs text-slate-500">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Loading workspace catalog...</span>
              </div>
            ) : leftTab === 'tables' ? (
              <div className="space-y-2">
                {tables.length === 0 ? (
                  <p className="p-2 text-xs text-slate-500">
                    Connect one or more datasets to query them in DuckDB SQL.
                  </p>
                ) : (
                  tables.map((t) => {
                    const expanded = Boolean(expandedTables[t.datasetId]);
                    return (
                      <div
                        key={t.datasetId}
                        className="rounded-xl border border-slate-200 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-950/40"
                      >
                        <div className="flex items-center gap-1.5 px-2.5 py-2">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedTables((prev) => ({
                                ...prev,
                                [t.datasetId]: !prev[t.datasetId],
                              }))
                            }
                            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                          >
                            {expanded ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => insertSnippet(t.sqlName)}
                            className="min-w-0 flex-1 text-left"
                            title={`Click to insert "${t.sqlName}" (${t.datasetName})`}
                          >
                            <div className="truncate font-mono text-xs font-semibold text-indigo-700 hover:underline dark:text-indigo-300">
                              {t.sqlName}
                            </div>
                            <div className="flex items-center gap-1.5 text-[10px] text-slate-500">
                              <span className="truncate">{t.datasetName}</span>
                              <span>·</span>
                              <span className="tabular-nums">{t.rowCount.toLocaleString()}</span>
                              <span className="rounded bg-slate-200/70 px-1 uppercase dark:bg-slate-800">
                                {t.storageFormat}
                              </span>
                            </div>
                          </button>
                        </div>
                        {expanded && (
                          <div className="border-t border-slate-200/70 px-3 py-2 space-y-1 dark:border-slate-800">
                            {t.columns.map((c) => (
                              <button
                                key={c.name}
                                type="button"
                                onClick={() =>
                                  insertSnippet(/\s/.test(c.name) ? `"${c.name}"` : c.name)
                                }
                                className="flex w-full items-center justify-between rounded px-1.5 py-0.5 text-left text-[11px] hover:bg-indigo-50 dark:hover:bg-indigo-950/50"
                              >
                                <span className="truncate font-mono text-slate-700 dark:text-slate-300">
                                  {c.name}
                                </span>
                                <span className="text-[10px] text-slate-400">{c.type}</span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            ) : leftTab === 'joins' ? (
              <div className="space-y-3">
                <div className="flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleDetectJoins()}
                    disabled={detectingJoins || tables.length < 2}
                    className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1.5 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-900 dark:bg-indigo-950/50 dark:text-indigo-300"
                  >
                    {detectingJoins ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Sparkles className="h-3 w-3" />
                    )}
                    <span>Auto-Detect</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAddRelOpen((v) => !v);
                      if (!relLeftDs && tables[0]) {
                        setRelLeftDs(tables[0].datasetId);
                        setRelLeftCol(tables[0].columns[0]?.name ?? '');
                      }
                      if (!relRightDs && tables[1]) {
                        setRelRightDs(tables[1].datasetId);
                        setRelRightCol(tables[1].columns[0]?.name ?? '');
                      }
                    }}
                    disabled={tables.length < 2}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <Plus className="h-3 w-3" />
                    <span>Add</span>
                  </button>
                </div>

                {addRelOpen && (
                  <div className="space-y-2 rounded-xl border border-indigo-200 bg-indigo-50/40 p-2.5 text-xs dark:border-indigo-900/60 dark:bg-indigo-950/20">
                    <select
                      value={relLeftDs}
                      onChange={(e) => {
                        setRelLeftDs(e.target.value);
                        const first = tableById.get(e.target.value)?.columns[0]?.name ?? '';
                        setRelLeftCol(first);
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
                    >
                      <option value="">Left dataset...</option>
                      {tables.map((t) => (
                        <option key={t.datasetId} value={t.datasetId}>
                          {t.sqlName} ({t.datasetName})
                        </option>
                      ))}
                    </select>
                    <select
                      value={relLeftCol}
                      onChange={(e) => setRelLeftCol(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
                    >
                      {leftCols.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={relJoinType}
                      onChange={(e) => setRelJoinType(e.target.value as JoinType)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
                    >
                      <option value="left">LEFT JOIN</option>
                      <option value="inner">INNER JOIN</option>
                    </select>
                    <select
                      value={relRightDs}
                      onChange={(e) => {
                        setRelRightDs(e.target.value);
                        const first = tableById.get(e.target.value)?.columns[0]?.name ?? '';
                        setRelRightCol(first);
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
                    >
                      <option value="">Right dataset...</option>
                      {tables.map((t) => (
                        <option key={t.datasetId} value={t.datasetId}>
                          {t.sqlName} ({t.datasetName})
                        </option>
                      ))}
                    </select>
                    <select
                      value={relRightCol}
                      onChange={(e) => setRelRightCol(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
                    >
                      {rightCols.map((c) => (
                        <option key={c.name} value={c.name}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                    <div className="flex justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setAddRelOpen(false)}
                        className="rounded px-2 py-1 text-[11px] text-slate-600 dark:text-slate-300"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCreateRelationship()}
                        className="rounded-lg bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                      >
                        Save Join
                      </button>
                    </div>
                  </div>
                )}

                {suggestions.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                      Suggested Join Keys
                    </div>
                    {suggestions.map((s, i) => (
                      <div
                        key={i}
                        className="flex items-center justify-between gap-2 rounded-xl border border-indigo-200/80 bg-indigo-50/40 p-2 text-[11px] dark:border-indigo-900/60 dark:bg-indigo-950/20"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-mono font-semibold text-slate-800 dark:text-slate-200">
                            {s.leftSqlName}.{s.leftColumn} = {s.rightSqlName}.{s.rightColumn}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {(s.overlapRatio * 100).toFixed(0)}% key overlap
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleAcceptSuggestion(s)}
                          className="shrink-0 rounded-lg bg-indigo-600 px-2 py-1 text-[10px] font-semibold text-white hover:bg-indigo-700"
                        >
                          Save
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {relationships.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No saved relationships yet. Click Auto-Detect or Add to define reusable joins.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {relationships.map((r) => {
                      const checked = selectedRelIds.includes(r.id);
                      return (
                        <div
                          key={r.id}
                          className="rounded-xl border border-slate-200 p-2.5 text-xs dark:border-slate-800"
                        >
                          <div className="flex items-start gap-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setSelectedRelIds((prev) =>
                                  e.target.checked
                                    ? [...prev, r.id]
                                    : prev.filter((id) => id !== r.id),
                                )
                              }
                              className="mt-0.5"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-200">
                                {r.leftSqlName ?? r.leftDatasetId}.{r.leftColumn}
                              </div>
                              <div className="text-[10px] uppercase text-indigo-600 dark:text-indigo-400">
                                {r.joinType} join →
                              </div>
                              <div className="font-mono text-[11px] font-semibold text-slate-800 dark:text-slate-200">
                                {r.rightSqlName ?? r.rightDatasetId}.{r.rightColumn}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => void handleDeleteRelationship(r.id)}
                              className="rounded p-1 text-slate-400 hover:text-rose-500"
                              title="Delete relationship"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleGenerateJoinSql([r.id])}
                            className="mt-2 w-full rounded-lg border border-slate-200 bg-slate-50 py-1 text-[11px] font-medium text-slate-700 hover:border-indigo-300 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                          >
                            Open Join SQL
                          </button>
                        </div>
                      );
                    })}

                    {selectedRelIds.length > 0 && (
                      <button
                        type="button"
                        onClick={() => void handleGenerateJoinSql(selectedRelIds)}
                        className="w-full rounded-lg bg-indigo-600 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                      >
                        Generate Combined SQL ({selectedRelIds.length})
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                {savedQueries.length === 0 ? (
                  <p className="p-2 text-xs text-slate-500">
                    No saved queries yet. Write SQL and click Save to keep it here.
                  </p>
                ) : (
                  savedQueries.map((q) => (
                    <div
                      key={q.id}
                      className={`rounded-xl border p-2.5 transition ${
                        activeQueryId === q.id
                          ? 'border-indigo-400 bg-indigo-50/50 dark:border-indigo-600 dark:bg-indigo-950/30'
                          : 'border-slate-200 hover:border-slate-300 dark:border-slate-800'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setSql(q.sql);
                            setActiveQueryId(q.id);
                          }}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="truncate text-xs font-semibold text-slate-900 dark:text-white">
                            {q.name}
                          </div>
                          {q.description && (
                            <p className="mt-0.5 truncate text-[11px] text-slate-500">
                              {q.description}
                            </p>
                          )}
                          <pre className="mt-1 truncate font-mono text-[10px] text-slate-400">
                            {q.sql}
                          </pre>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteSavedQuery(q)}
                          className="rounded p-1 text-slate-400 hover:text-rose-500"
                          title="Delete saved query"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </aside>

        {/* Right Pane: SQL Editor + Results */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-slate-50 p-5 dark:bg-slate-950">
          {/* SQL Editor Card */}
          <div className="prism-card flex shrink-0 flex-col rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2 text-xs text-slate-500 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Database className="h-3.5 w-3.5 text-indigo-500" />
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  DuckDB Read-Only SQL Editor
                </span>
                {activeQueryId && (
                  <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                    {savedQueries.find((q) => q.id === activeQueryId)?.name}
                  </span>
                )}
              </div>
              <span className="text-[11px] text-slate-400">Ctrl+Enter to run</span>
            </div>
            <textarea
              value={sql}
              onChange={(e) => setSql(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void handleRun();
                }
              }}
              rows={8}
              spellCheck={false}
              placeholder="SELECT a.*, b.region FROM orders a LEFT JOIN customers b ON a.customer_id = b.id"
              className="w-full resize-y rounded-b-2xl bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100 focus:outline-none"
            />
          </div>

          {/* Error Banner */}
          {error && (
            <div className="mt-3 flex items-start gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="whitespace-pre-wrap font-mono">{error}</span>
            </div>
          )}

          {/* Results Table Card */}
          <div className="prism-card mt-4 flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-2.5 dark:border-slate-800">
              <div className="flex items-center gap-3 text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  Query Results
                </span>
                {result && (
                  <>
                    <span className="tabular-nums rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {result.rowCount.toLocaleString()} row{result.rowCount === 1 ? '' : 's'}
                      {result.truncated ? ` (truncated at ${rowLimit.toLocaleString()})` : ''}
                    </span>
                    <span className="inline-flex items-center gap-1 tabular-nums text-[11px] text-slate-500">
                      <Clock className="h-3 w-3" />
                      {result.durationMs} ms
                    </span>
                  </>
                )}
              </div>
            </div>

            {!result ? (
              <div className="flex flex-1 items-center justify-center p-8 text-xs text-slate-400">
                Click <strong className="mx-1 text-slate-600 dark:text-slate-300">Run SQL</strong>{' '}
                (or press Ctrl+Enter) to execute your query across workspace tables.
              </div>
            ) : result.rows.length === 0 ? (
              <div className="flex flex-1 items-center justify-center p-8 text-xs text-slate-500">
                Query succeeded and returned 0 rows.
              </div>
            ) : (
              <div className="min-h-0 flex-1 overflow-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[11px] font-semibold text-slate-600 dark:bg-slate-800/90 dark:text-slate-300">
                    <tr>
                      {result.columns.map((c) => (
                        <th
                          key={c.name}
                          className="border-b border-slate-200 px-3 py-2 whitespace-nowrap dark:border-slate-700"
                        >
                          <div>{c.name}</div>
                          <div className="font-mono text-[9px] font-normal text-slate-400">
                            {c.type}
                          </div>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {result.rows.map((row, idx) => (
                      <tr
                        key={idx}
                        className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                      >
                        {result.columns.map((c) => {
                          const v = row[c.name];
                          return (
                            <td
                              key={c.name}
                              className="max-w-[280px] truncate px-3 py-1.5 font-mono text-[11px] text-slate-800 dark:text-slate-200"
                              title={v === null || v === undefined ? 'NULL' : String(v)}
                            >
                              {v === null || v === undefined ? (
                                <span className="italic text-slate-400">null</span>
                              ) : (
                                String(v)
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Save Query Modal */}
      {saveOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-semibold">
                {activeQueryId ? 'Update Saved Query' : 'Save SQL Query'}
              </h2>
              <button
                type="button"
                onClick={() => setSaveOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Query Name
                </label>
                <input
                  type="text"
                  autoFocus
                  value={saveName}
                  onChange={(e) => setSaveName(e.target.value)}
                  placeholder="e.g. Monthly Revenue by Segment"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Description (optional)
                </label>
                <input
                  type="text"
                  value={saveDesc}
                  onChange={(e) => setSaveDesc(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setSaveOpen(false)}
                  className="rounded-lg px-3.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={savingQuery || !saveName.trim()}
                  onClick={() => void handleSaveQuery()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {savingQuery && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>Save Query</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Materialize as Virtual Dataset Modal */}
      {materializeOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-semibold">Materialize as Virtual Dataset</h2>
              <button
                type="button"
                onClick={() => setMaterializeOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mb-3 text-xs text-slate-500">
              Saves the query output as a fast Parquet-backed dataset that can be refreshed anytime
              from its source SQL and used in charts &amp; dashboards.
            </p>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Dataset Name
                </label>
                <input
                  type="text"
                  autoFocus
                  value={matName}
                  onChange={(e) => setMatName(e.target.value)}
                  placeholder="e.g. Orders Joined Customers"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Description (optional)
                </label>
                <input
                  type="text"
                  value={matDesc}
                  onChange={(e) => setMatDesc(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setMaterializeOpen(false)}
                  className="rounded-lg px-3.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={materializing || !matName.trim()}
                  onClick={() => void handleMaterialize()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-700 disabled:opacity-50"
                >
                  {materializing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>Create Virtual Dataset</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Pin Query Result to Dashboard Modal */}
      {pinOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-4 flex items-center justify-between">
              <h2 className="text-base font-semibold">Pin Query Result to Dashboard</h2>
              <button
                type="button"
                onClick={() => setPinOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Virtual Dataset Name
                </label>
                <input
                  type="text"
                  autoFocus
                  value={pinDatasetName}
                  onChange={(e) => setPinDatasetName(e.target.value)}
                  placeholder="e.g. Regional Profit View"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Widget Title (optional)
                </label>
                <input
                  type="text"
                  value={pinWidgetTitle}
                  onChange={(e) => setPinWidgetTitle(e.target.value)}
                  placeholder="Defaults to dataset name"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Target Dashboard
                </label>
                <select
                  value={pinDashId}
                  onChange={(e) => setPinDashId(e.target.value)}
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
              {pinDashId === '__new__' && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    New Dashboard Name
                  </label>
                  <input
                    type="text"
                    value={pinNewDashName}
                    onChange={(e) => setPinNewDashName(e.target.value)}
                    placeholder="e.g. Joined Analytics"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPinOpen(false)}
                  className="rounded-lg px-3.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    pinning ||
                    !pinDatasetName.trim() ||
                    (pinDashId === '__new__' && !pinNewDashName.trim())
                  }
                  onClick={() => void handlePin()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {pinning && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>Pin Widget</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
