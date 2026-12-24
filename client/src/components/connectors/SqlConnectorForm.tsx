import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Database,
  Eye,
  KeyRound,
  Loader2,
  Lock,
  PlugZap,
  Upload,
} from 'lucide-react';
import type {
  DataPreviewResult,
  DatasetDetail,
  SavedConnectionPublic,
  SqlEngine,
  SqlTableInfo,
} from '@prism/shared';
import { api, type SqlConnectionPayload } from '../../api/client';
import { DataPreviewTableMini } from './DataPreviewTableMini';

interface SqlConnectorFormProps {
  onSuccess: (dataset: DatasetDetail) => void;
  onCancel: () => void;
}

export function SqlConnectorForm({ onSuccess, onCancel }: SqlConnectorFormProps) {
  const sqliteFileRef = useRef<HTMLInputElement | null>(null);
  const [engine, setEngine] = useState<SqlEngine>('postgres');
  const [useUri, setUseUri] = useState(false);
  const [savedConnections, setSavedConnections] = useState<SavedConnectionPublic[]>([]);
  const [selectedConnectionId, setSelectedConnectionId] = useState('');

  useEffect(() => {
    api
      .listConnections()
      .then((list) =>
        setSavedConnections(
          list.filter((c) => c.kind === 'postgres' || c.kind === 'mysql' || c.kind === 'sqlite'),
        ),
      )
      .catch(() => {});
  }, []);

  // Remote SQL credentials
  const [connectionString, setConnectionString] = useState('');
  const [host, setHost] = useState('localhost');
  const [port, setPort] = useState('5432');
  const [database, setDatabase] = useState('');
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [ssl, setSsl] = useState(false);

  // SQLite options
  const [sqliteInputMode, setSqliteInputMode] = useState<'upload' | 'path'>('upload');
  const [sqlitePath, setSqlitePath] = useState('');
  const [uploadedSqliteFile, setUploadedSqliteFile] = useState('');
  const [uploadedSqliteOriginalName, setUploadedSqliteOriginalName] = useState('');

  // Table / Query selection
  const [tables, setTables] = useState<SqlTableInfo[]>([]);
  const [connectedOk, setConnectedOk] = useState(false);
  const [mode, setMode] = useState<'table' | 'query'>('table');
  const [selectedTableKey, setSelectedTableKey] = useState('');
  const [sqlQuery, setSqlQuery] = useState('');
  const [name, setName] = useState('');
  const [maxRows, setMaxRows] = useState(50000);

  const [testing, setTesting] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [preview, setPreview] = useState<DataPreviewResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  function switchEngine(next: SqlEngine) {
    setEngine(next);
    setSelectedConnectionId('');
    setPort(next === 'postgres' ? '5432' : next === 'mysql' ? '3306' : '');
    setTables([]);
    setSelectedTableKey('');
    setConnectedOk(false);
    setPreview(null);
    setError(null);
  }

  function handleSelectSavedConnection(connId: string) {
    setSelectedConnectionId(connId);
    setTables([]);
    setSelectedTableKey('');
    setConnectedOk(false);
    setPreview(null);
    setError(null);
    if (!connId) return;
    const found = savedConnections.find((c) => c.id === connId);
    if (found && (found.kind === 'postgres' || found.kind === 'mysql' || found.kind === 'sqlite')) {
      setEngine(found.kind);
    }
  }

  function buildConnectionPayload(): SqlConnectionPayload {
    if (selectedConnectionId) {
      return {
        engine,
        connectionId: selectedConnectionId,
      };
    }
    if (engine === 'sqlite') {
      return {
        engine: 'sqlite',
        sqlitePath: sqliteInputMode === 'path' ? sqlitePath.trim() : undefined,
        uploadedSqliteFile: sqliteInputMode === 'upload' ? uploadedSqliteFile : undefined,
      };
    }
    if (useUri) {
      return {
        engine,
        connectionString: connectionString.trim(),
        ssl,
      };
    }
    return {
      engine,
      host: host.trim() || 'localhost',
      port: Number(port) || (engine === 'postgres' ? 5432 : 3306),
      database: database.trim(),
      user: user.trim(),
      password,
      ssl,
    };
  }

  function selectedTableParts(): { schemaName?: string; tableName?: string } {
    if (!selectedTableKey) return {};
    const found = tables.find((t) => `${t.schema ?? ''}::${t.name}` === selectedTableKey);
    if (!found) return {};
    return { schemaName: found.schema, tableName: found.name };
  }

  async function handleSqliteUpload(file: File | null) {
    if (!file) return;
    setTesting(true);
    setError(null);
    setPreview(null);
    try {
      const res = await api.uploadSqliteFile(file);
      setUploadedSqliteFile(res.uploadedSqliteFile);
      setUploadedSqliteOriginalName(res.originalFileName);
      setTables(res.tables);
      setConnectedOk(true);
      if (res.tables[0]) {
        setSelectedTableKey(`${res.tables[0].schema ?? ''}::${res.tables[0].name}`);
        if (!name.trim()) setName(res.tables[0].name);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to inspect SQLite database.');
    } finally {
      setTesting(false);
    }
  }

  async function handleTestConnection() {
    setTesting(true);
    setError(null);
    setPreview(null);
    try {
      const res = await api.inspectSql(buildConnectionPayload());
      setTables(res.tables);
      setConnectedOk(true);
      if (res.tables[0]) {
        const key = `${res.tables[0].schema ?? ''}::${res.tables[0].name}`;
        setSelectedTableKey(key);
        if (!name.trim()) setName(res.tables[0].name);
      }
    } catch (err) {
      setConnectedOk(false);
      setTables([]);
      setError(err instanceof Error ? err.message : 'Connection failed.');
    } finally {
      setTesting(false);
    }
  }

  async function handlePreview() {
    setPreviewing(true);
    setError(null);
    try {
      const parts = selectedTableParts();
      const result = await api.previewSql({
        ...buildConnectionPayload(),
        mode,
        schemaName: mode === 'table' ? parts.schemaName : undefined,
        tableName: mode === 'table' ? parts.tableName : undefined,
        sqlQuery: mode === 'query' ? sqlQuery : undefined,
      });
      setPreview(result);
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : 'Failed to preview SQL source.');
    } finally {
      setPreviewing(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const parts = selectedTableParts();
      const dataset = await api.connectSqlDataset({
        ...buildConnectionPayload(),
        mode,
        schemaName: mode === 'table' ? parts.schemaName : undefined,
        tableName: mode === 'table' ? parts.tableName : undefined,
        sqlQuery: mode === 'query' ? sqlQuery : undefined,
        name: name.trim() || parts.tableName || `${engine.toUpperCase()} Query`,
        maxRows,
      });
      onSuccess(dataset);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect SQL dataset.');
    } finally {
      setSubmitting(false);
    }
  }

  const canPreviewOrConnect =
    (Boolean(selectedConnectionId) ||
      engine !== 'sqlite' ||
      Boolean(uploadedSqliteFile || sqlitePath.trim())) &&
    (mode === 'query' ? sqlQuery.trim().length > 0 : Boolean(selectedTableKey));

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {/* Optional Saved Connections Vault Picker */}
      {savedConnections.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-indigo-200/80 bg-indigo-50/50 px-3.5 py-2.5 dark:border-indigo-900/60 dark:bg-indigo-950/30">
          <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-800 dark:text-indigo-300">
            <KeyRound className="h-3.5 w-3.5" />
            <span>Saved Vault Connection</span>
          </label>
          <select
            value={selectedConnectionId}
            onChange={(e) => handleSelectSavedConnection(e.target.value)}
            className="min-w-[220px] flex-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-indigo-800 dark:bg-slate-950 dark:text-white"
          >
            <option value="">Manual credentials (one-off)</option>
            {savedConnections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} — {c.summary}
              </option>
            ))}
          </select>
          {selectedConnectionId && (
            <button
              type="button"
              onClick={() => void handleTestConnection()}
              disabled={testing}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
              <span>Load Tables</span>
            </button>
          )}
        </div>
      )}

      {/* Engine Selector */}
      {!selectedConnectionId && (
      <>
      <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-100 p-1 dark:bg-slate-800/80">
        {(
          [
            { id: 'postgres', label: 'PostgreSQL' },
            { id: 'mysql', label: 'MySQL' },
            { id: 'sqlite', label: 'SQLite' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => switchEngine(item.id)}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-semibold transition ${
              engine === item.id
                ? 'bg-white text-indigo-700 shadow-sm dark:bg-slate-900 dark:text-indigo-400'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
            }`}
          >
            <Database className="h-3.5 w-3.5" />
            <span>{item.label}</span>
          </button>
        ))}
      </div>

      {/* Connection Credentials */}
      {engine === 'sqlite' ? (
        <div className="space-y-3 rounded-2xl border border-slate-200 p-3.5 dark:border-slate-800">
          <div className="flex gap-4 text-xs font-medium">
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="radio"
                checked={sqliteInputMode === 'upload'}
                onChange={() => setSqliteInputMode('upload')}
              />
              <span>Upload .sqlite / .db file</span>
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="radio"
                checked={sqliteInputMode === 'path'}
                onChange={() => setSqliteInputMode('path')}
              />
              <span>Local file path on this machine</span>
            </label>
          </div>

          {sqliteInputMode === 'upload' ? (
            <div className="flex flex-wrap items-center gap-3">
              <input
                ref={sqliteFileRef}
                type="file"
                accept=".sqlite,.sqlite3,.db"
                className="hidden"
                onChange={(e) => void handleSqliteUpload(e.target.files?.[0] ?? null)}
              />
              <button
                type="button"
                onClick={() => sqliteFileRef.current?.click()}
                disabled={testing}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                {testing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
                <span>Choose SQLite Database</span>
              </button>
              {uploadedSqliteOriginalName && (
                <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                  Loaded: {uploadedSqliteOriginalName}
                </span>
              )}
            </div>
          ) : (
            <div className="flex gap-2">
              <input
                type="text"
                value={sqlitePath}
                onChange={(e) => setSqlitePath(e.target.value)}
                placeholder="C:\data\analytics.sqlite"
                className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
              <button
                type="button"
                onClick={() => void handleTestConnection()}
                disabled={testing || !sqlitePath.trim()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900"
              >
                {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
                <span>Load Tables</span>
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3 rounded-2xl border border-slate-200 p-3.5 dark:border-slate-800">
          <div className="flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-1 font-medium text-slate-600 dark:text-slate-400">
              <Lock className="h-3.5 w-3.5 text-emerald-500" />
              Read-only transaction • Encrypted locally
            </span>
            <button
              type="button"
              onClick={() => setUseUri((v) => !v)}
              className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
            >
              {useUri ? 'Use host & credentials' : 'Paste connection URI'}
            </button>
          </div>

          {useUri ? (
            <input
              type="password"
              value={connectionString}
              onChange={(e) => setConnectionString(e.target.value)}
              placeholder={
                engine === 'postgres'
                  ? 'postgres://user:password@host:5432/database'
                  : 'mysql://user:password@host:3306/database'
              }
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
            />
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-6">
              <div className="sm:col-span-4">
                <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  Host
                </label>
                <input
                  type="text"
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  Port
                </label>
                <input
                  type="number"
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  Database
                </label>
                <input
                  type="text"
                  value={database}
                  onChange={(e) => setDatabase(e.target.value)}
                  placeholder="analytics"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  Username
                </label>
                <input
                  type="text"
                  value={user}
                  onChange={(e) => setUser(e.target.value)}
                  placeholder="readonly_user"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  Password
                </label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>
          )}

          <div className="flex items-center justify-between pt-1">
            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={ssl} onChange={(e) => setSsl(e.target.checked)} />
              <span>Enable SSL / TLS</span>
            </label>
            <button
              type="button"
              onClick={() => void handleTestConnection()}
              disabled={testing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300"
            >
              {testing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <PlugZap className="h-3.5 w-3.5" />
              )}
              <span>Test Connection &amp; Load Tables</span>
            </button>
          </div>
        </div>
      )}
      </>
      )}

      {/* Table Picker vs Custom SQL */}
      <div className="space-y-3 rounded-2xl border border-slate-200 p-3.5 dark:border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setMode('table')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                mode === 'table'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              Select Table / View
            </button>
            <button
              type="button"
              onClick={() => setMode('query')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium ${
                mode === 'query'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              Custom Read-Only SQL
            </button>
          </div>
          {connectedOk && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Connected ({tables.length} tables/views)
            </span>
          )}
        </div>

        {mode === 'table' ? (
          <div>
            {tables.length === 0 ? (
              <p className="text-xs text-slate-500">
                Click &ldquo;Test Connection &amp; Load Tables&rdquo; (or upload a SQLite file) to
                browse available tables and views.
              </p>
            ) : (
              <select
                value={selectedTableKey}
                onChange={(e) => {
                  const key = e.target.value;
                  setSelectedTableKey(key);
                  const found = tables.find((t) => `${t.schema ?? ''}::${t.name}` === key);
                  if (found) setName(found.name);
                  setPreview(null);
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                {tables.map((t) => {
                  const key = `${t.schema ?? ''}::${t.name}`;
                  const label = t.schema ? `${t.schema}.${t.name}` : t.name;
                  return (
                    <option key={key} value={key}>
                      {label} ({t.type})
                    </option>
                  );
                })}
              </select>
            )}
          </div>
        ) : (
          <div>
            <textarea
              rows={4}
              value={sqlQuery}
              onChange={(e) => setSqlQuery(e.target.value)}
              placeholder="SELECT order_date, region, SUM(revenue) AS revenue FROM orders GROUP BY 1, 2"
              className="w-full rounded-lg border border-slate-300 bg-white p-2.5 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
            />
            <p className="mt-1 text-[11px] text-slate-500">
              Strictly read-only: only single SELECT or WITH ... SELECT statements are permitted.
            </p>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Dataset Name
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Production Orders"
              required
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Row Cap
            </label>
            <input
              type="number"
              min={10}
              max={200000}
              value={maxRows}
              onChange={(e) => setMaxRows(Number(e.target.value) || 50000)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => void handlePreview()}
            disabled={!canPreviewOrConnect || previewing}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            {previewing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />}
            <span>Preview 25 Rows</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {preview && <DataPreviewTableMini preview={preview} />}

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
          disabled={!canPreviewOrConnect || submitting || previewing}
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
          <span>Connect &amp; Generate Charts</span>
        </button>
      </div>
    </form>
  );
}
