import { useRef, useState } from 'react';
import { AlertCircle, FileSpreadsheet, Loader2, Upload } from 'lucide-react';
import type { DataPreviewResult, DatasetDetail } from '@prism/shared';
import { api } from '../../api/client';
import { DataPreviewTableMini } from './DataPreviewTableMini';

interface FileUploadFormProps {
  onSuccess: (dataset: DatasetDetail) => void;
  onCancel: () => void;
}

export function FileUploadForm({ onSuccess, onCancel }: FileUploadFormProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [sheetName, setSheetName] = useState('');
  const [tableName, setTableName] = useState('');
  const [jsonPath, setJsonPath] = useState('');
  const [preview, setPreview] = useState<DataPreviewResult | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isJson = file ? /\.(json|ndjson|jsonl)$/i.test(file.name) : false;

  async function inspectFile(
    targetFile: File,
    opts?: { sheetName?: string; tableName?: string; jsonPath?: string },
  ) {
    setInspecting(true);
    setError(null);
    try {
      const result = await api.inspectUploadedFile(targetFile, opts);
      setPreview(result);
      if (result.selectedSheet) {
        setSheetName(result.selectedSheet);
      }
      if (result.selectedTable) {
        setTableName(result.selectedTable);
      }
    } catch (err) {
      setPreview(null);
      setError(err instanceof Error ? err.message : 'Failed to inspect file.');
    } finally {
      setInspecting(false);
    }
  }

  function handleFileSelected(selected: File | null) {
    if (!selected) return;
    setFile(selected);
    setSheetName('');
    setTableName('');
    setJsonPath('');
    const baseName = selected.name.replace(/\.[^.]+$/, '');
    setName(baseName || selected.name);
    void inspectFile(selected);
  }

  async function handleSheetChange(nextSheet: string) {
    setSheetName(nextSheet);
    if (file) {
      await inspectFile(file, { sheetName: nextSheet });
    }
  }

  async function handleTableChange(nextTable: string) {
    setTableName(nextTable);
    if (file) {
      await inspectFile(file, { tableName: nextTable });
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) {
      setError('Select a CSV, Excel (.xlsx), JSON, Parquet, or DuckDB file first.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const dataset = await api.uploadFileDataset(file, {
        name: name.trim() || undefined,
        sheetName: sheetName || undefined,
        tableName: tableName || undefined,
        jsonPath: jsonPath.trim() || undefined,
      });
      onSuccess(dataset);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import file.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {/* Dropzone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          const dropped = e.dataTransfer.files?.[0] ?? null;
          handleFileSelected(dropped);
        }}
        onClick={() => inputRef.current?.click()}
        className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-8 text-center transition ${
          dragActive
            ? 'border-indigo-500 bg-indigo-50/60 dark:bg-indigo-950/30'
            : 'border-slate-300 bg-slate-50/70 hover:border-indigo-400 dark:border-slate-700 dark:bg-slate-950/40 dark:hover:border-indigo-500'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".csv,.tsv,.xlsx,.json,.ndjson,.jsonl,.parquet,.pq,.duckdb,.txt"
          className="hidden"
          onChange={(e) => handleFileSelected(e.target.files?.[0] ?? null)}
        />
        {file ? (
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-400">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div className="text-left">
              <div className="text-sm font-semibold text-slate-900 dark:text-white">{file.name}</div>
              <div className="text-xs text-slate-500">
                {(file.size / 1024).toFixed(1)} KB • Click or drop another file to replace
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="mb-2.5 flex h-11 w-11 items-center justify-center rounded-full bg-indigo-50 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-400">
              <Upload className="h-5 w-5" />
            </div>
            <div className="text-sm font-medium text-slate-900 dark:text-white">
              Drop your file here, or <span className="text-indigo-600 dark:text-indigo-400">browse</span>
            </div>
            <div className="mt-1 text-xs text-slate-500">
              Supports CSV, TSV, Excel (.xlsx), JSON, NDJSON, Parquet (.parquet), and DuckDB (.duckdb) up to 100 MB
            </div>
          </>
        )}
      </div>

      {/* Options */}
      {file && (
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Dataset Name
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Quarterly Sales"
              required
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
            />
          </div>

          {preview?.sheets && preview.sheets.length > 1 && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Excel Worksheet
              </label>
              <select
                value={sheetName}
                onChange={(e) => void handleSheetChange(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              >
                {preview.sheets.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
          )}

          {preview?.tables && preview.tables.length > 0 && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                DuckDB Table ({preview.tables.length})
              </label>
              <select
                value={tableName}
                onChange={(e) => void handleTableChange(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              >
                {preview.tables.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
          )}

          {isJson && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                JSON Path (optional)
              </label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={jsonPath}
                  onChange={(e) => setJsonPath(e.target.value)}
                  placeholder="e.g. data.items"
                  className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
                <button
                  type="button"
                  onClick={() => void inspectFile(file, { jsonPath })}
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  Apply
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {inspecting && (
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
          <span>Inspecting file structure...</span>
        </div>
      )}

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
          disabled={!file || submitting || inspecting}
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
          <span>Connect &amp; Generate Charts</span>
        </button>
      </div>
    </form>
  );
}
