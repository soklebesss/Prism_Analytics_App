import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Eye, KeyRound, Loader2, Plus, Trash2 } from 'lucide-react';
import type {
  DataPreviewResult,
  DatasetDetail,
  SavedConnectionPublic,
  UrlPaginationConfig,
  UrlPaginationMode,
} from '@prism/shared';
import { api } from '../../api/client';
import { DataPreviewTableMini } from './DataPreviewTableMini';

interface UrlConnectorFormProps {
  onSuccess: (dataset: DatasetDetail) => void;
  onCancel: () => void;
}

interface HeaderRow {
  key: string;
  value: string;
}

export function UrlConnectorForm({ onSuccess, onCancel }: UrlConnectorFormProps) {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [format, setFormat] = useState<'auto' | 'json' | 'csv' | 'parquet'>('auto');
  const [jsonPath, setJsonPath] = useState('');
  const [maxRows, setMaxRows] = useState(50000);
  const [paginationMode, setPaginationMode] = useState<UrlPaginationMode>('none');
  const [pageParam, setPageParam] = useState('');
  const [limitParam, setLimitParam] = useState('limit');
  const [pageSize, setPageSize] = useState(100);
  const [cursorPath, setCursorPath] = useState('next_cursor');
  const [maxPages, setMaxPages] = useState(10);
  const [showHeaders, setShowHeaders] = useState(false);
  const [headers, setHeaders] = useState<HeaderRow[]>([]);
  const [savedProfiles, setSavedProfiles] = useState<SavedConnectionPublic[]>([]);
  const [selectedConnectionId, setSelectedConnectionId] = useState('');
  const [preview, setPreview] = useState<DataPreviewResult | null>(null);

  useEffect(() => {
    api
      .listConnections('rest_api')
      .then(setSavedProfiles)
      .catch(() => {});
  }, []);
  const [previewing, setPreviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isGoogleSheetUrl = /docs\.google\.com\/spreadsheets\/d\//i.test(url);

  function buildHeadersRecord(): Record<string, string> | undefined {
    const out: Record<string, string> = {};
    for (const h of headers) {
      const k = h.key.trim();
      if (k) out[k] = h.value;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }

  function inferNameFromUrl(rawUrl: string): string {
    try {
      const u = new URL(rawUrl.trim());
      if (isGoogleSheetUrl) return 'Google Sheet Dataset';
      const lastSeg = u.pathname.split('/').filter(Boolean).pop();
      if (lastSeg) return lastSeg.replace(/\.[^.]+$/, '');
      return u.hostname;
    } catch {
      return '';
    }
  }

  function buildPagination(): UrlPaginationConfig | undefined {
    if (paginationMode === 'none') return undefined;
    return {
      mode: paginationMode,
      pageParam: pageParam.trim() || undefined,
      limitParam: limitParam.trim() || undefined,
      pageSize,
      cursorPath: paginationMode === 'cursor' ? cursorPath.trim() || undefined : undefined,
      maxPages,
    };
  }

  async function handlePreview() {
    if (!url.trim()) {
      setError('Enter an http://, https://, s3://, or gs:// URL first.');
      return;
    }
    setPreviewing(true);
    setError(null);
    try {
      const result = await api.previewUrl({
        url: url.trim(),
        format,
        jsonPath: jsonPath.trim() || undefined,
        headers: buildHeadersRecord(),
        connectionId: selectedConnectionId || undefined,
        pagination: buildPagination(),
      });
      setPreview(result);
      if (!name.trim()) {
        setName(inferNameFromUrl(url));
      }
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : 'Failed to preview URL.');
    } finally {
      setPreviewing(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!url.trim()) {
      setError('URL is required.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const dataset = await api.connectUrlDataset({
        name: name.trim() || inferNameFromUrl(url) || 'Remote Dataset',
        url: url.trim(),
        format,
        jsonPath: jsonPath.trim() || undefined,
        headers: buildHeadersRecord(),
        maxRows,
        connectionId: selectedConnectionId || undefined,
        pagination: buildPagination(),
      });
      onSuccess(dataset);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect remote dataset.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {savedProfiles.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-indigo-200/80 bg-indigo-50/50 px-3.5 py-2.5 dark:border-indigo-900/60 dark:bg-indigo-950/30">
          <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-800 dark:text-indigo-300">
            <KeyRound className="h-3.5 w-3.5" />
            <span>Saved REST Auth Profile</span>
          </label>
          <select
            value={selectedConnectionId}
            onChange={(e) => {
              const id = e.target.value;
              setSelectedConnectionId(id);
              const found = savedProfiles.find((p) => p.id === id);
              const baseUrlVal = found?.configMasked?.baseUrl;
              if (typeof baseUrlVal === 'string' && baseUrlVal && !url.trim()) {
                setUrl(baseUrlVal);
              }
            }}
            className="min-w-[220px] flex-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-indigo-800 dark:bg-slate-950 dark:text-white"
          >
            <option value="">None (public or manual headers)</option>
            {savedProfiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {p.summary}
              </option>
            ))}
          </select>
        </div>
      )}

      <div>
        <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
          REST Endpoint, Cloud Object (S3 / R2 / GCS Parquet/CSV), or Google Sheets URL
        </label>
        <div className="flex gap-2">
          <input
            type="text"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setPreview(null);
            }}
            placeholder="https://api.example.com/v1/sales.json, s3://bucket/data.parquet, or Google Sheet URL"
            required
            className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
          />
          <button
            type="button"
            onClick={() => void handlePreview()}
            disabled={previewing || !url.trim()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            {previewing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Eye className="h-4 w-4" />
            )}
            <span>Preview</span>
          </button>
        </div>
        {isGoogleSheetUrl && (
          <div className="mt-1.5 flex items-center gap-1.5 text-xs text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
            <span>
              Google Sheet link detected — Prism will automatically fetch the sheet as CSV. Ensure
              link sharing is set to &ldquo;Anyone with the link can view&rdquo;.
            </span>
          </div>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
            Dataset Name
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Live Marketing Spend"
            required
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
          />
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
            Data Format
          </label>
          <select
            value={format}
            onChange={(e) => setFormat(e.target.value as 'auto' | 'json' | 'csv' | 'parquet')}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
          >
            <option value="auto">Auto-detect</option>
            <option value="json">JSON / REST API</option>
            <option value="csv">CSV / Google Sheet</option>
            <option value="parquet">Parquet (S3 / R2 / GCS / HTTPS)</option>
          </select>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
            JSON Path (optional — auto-detects arrays)
          </label>
          <input
            type="text"
            value={jsonPath}
            onChange={(e) => setJsonPath(e.target.value)}
            placeholder="e.g. data.records"
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
          />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
            Max Rows to Sync
          </label>
          <input
            type="number"
            min={10}
            max={200000}
            value={maxRows}
            onChange={(e) => setMaxRows(Number(e.target.value) || 50000)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
          />
        </div>
      </div>

      {/* REST API Pagination */}
      {!isGoogleSheetUrl && format !== 'parquet' && (
        <div className="rounded-2xl border border-slate-200 p-3 dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
              REST API Pagination
            </span>
            <select
              value={paginationMode}
              onChange={(e) => setPaginationMode(e.target.value as UrlPaginationMode)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="none">Single Request (No Pagination)</option>
              <option value="page">Page Number (?page=1&amp;limit=...)</option>
              <option value="offset">Offset (?offset=0&amp;limit=...)</option>
              <option value="cursor">Cursor (?cursor=...)</option>
            </select>
          </div>
          {paginationMode !== 'none' && (
            <div className="mt-2.5 grid gap-2 sm:grid-cols-4">
              <div>
                <label className="mb-0.5 block text-[11px] text-slate-500">
                  {paginationMode === 'offset'
                    ? 'Offset Param'
                    : paginationMode === 'cursor'
                      ? 'Cursor Param'
                      : 'Page Param'}
                </label>
                <input
                  type="text"
                  value={pageParam}
                  onChange={(e) => setPageParam(e.target.value)}
                  placeholder={paginationMode}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="mb-0.5 block text-[11px] text-slate-500">Limit Param</label>
                <input
                  type="text"
                  value={limitParam}
                  onChange={(e) => setLimitParam(e.target.value)}
                  placeholder="limit"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="mb-0.5 block text-[11px] text-slate-500">Page Size</label>
                <input
                  type="number"
                  min={1}
                  max={10000}
                  value={pageSize}
                  onChange={(e) => setPageSize(Number(e.target.value) || 100)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="mb-0.5 block text-[11px] text-slate-500">Max Pages Guardrail</label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={maxPages}
                  onChange={(e) => setMaxPages(Math.max(1, Math.min(100, Number(e.target.value) || 10)))}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              {paginationMode === 'cursor' && (
                <div className="sm:col-span-4">
                  <label className="mb-0.5 block text-[11px] text-slate-500">
                    Next Cursor JSON Path
                  </label>
                  <input
                    type="text"
                    value={cursorPath}
                    onChange={(e) => setCursorPath(e.target.value)}
                    placeholder="e.g. meta.next_cursor"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Custom Headers */}
      <div className="rounded-2xl border border-slate-200 p-3 dark:border-slate-800">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => setShowHeaders((v) => !v)}
            className="text-xs font-medium text-slate-700 hover:text-indigo-600 dark:text-slate-300 dark:hover:text-indigo-400"
          >
            {showHeaders ? 'Hide' : 'Add'} Custom HTTP Headers (API Key / Bearer Token)
          </button>
          {showHeaders && (
            <button
              type="button"
              onClick={() => setHeaders((prev) => [...prev, { key: '', value: '' }])}
              className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-indigo-600 hover:bg-indigo-50 dark:text-indigo-400 dark:hover:bg-indigo-950/60"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Header
            </button>
          )}
        </div>

        {showHeaders && (
          <div className="mt-2.5 space-y-2">
            {headers.length === 0 && (
              <p className="text-xs text-slate-500">
                Headers are encrypted at rest locally and never sent back to the browser.
              </p>
            )}
            {headers.map((row, idx) => (
              <div key={idx} className="flex gap-2">
                <input
                  type="text"
                  value={row.key}
                  onChange={(e) =>
                    setHeaders((prev) =>
                      prev.map((item, i) => (i === idx ? { ...item, key: e.target.value } : item)),
                    )
                  }
                  placeholder="Authorization"
                  className="w-1/3 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                />
                <input
                  type="password"
                  value={row.value}
                  onChange={(e) =>
                    setHeaders((prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, value: e.target.value } : item,
                      ),
                    )
                  }
                  placeholder="Bearer ..."
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                />
                <button
                  type="button"
                  onClick={() => setHeaders((prev) => prev.filter((_, i) => i !== idx))}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-rose-600 dark:hover:bg-slate-800"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        )}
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
          disabled={!url.trim() || submitting || previewing}
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
          <span>Connect &amp; Generate Charts</span>
        </button>
      </div>
    </form>
  );
}
