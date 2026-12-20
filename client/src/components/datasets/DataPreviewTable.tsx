import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Loader2, Search } from 'lucide-react';
import type { TableQueryResult } from '@prism/shared';
import { api } from '../../api/client';

interface DataPreviewTableProps {
  datasetId: string;
  refreshKey?: string;
}

export function DataPreviewTable({ datasetId, refreshKey }: DataPreviewTableProps) {
  const [data, setData] = useState<TableQueryResult | null>(null);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [sortBy, setSortBy] = useState<string | undefined>(undefined);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 220);
    return () => window.clearTimeout(t);
  }, [search]);

  useEffect(() => {
    setPage(1);
    setSortBy(undefined);
    setSearch('');
  }, [datasetId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .getDatasetRows(datasetId, {
        page,
        pageSize: 50,
        sortBy,
        sortDir,
        search: debouncedSearch || undefined,
      })
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [datasetId, page, sortBy, sortDir, debouncedSearch, refreshKey]);

  function toggleSort(colName: string) {
    if (sortBy === colName) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(colName);
      setSortDir('asc');
    }
    setPage(1);
  }

  const totalPages = data ? Math.max(1, Math.ceil(data.totalRows / data.pageSize)) : 1;

  return (
    <div className="prism-card space-y-3 rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search across all columns..."
            className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pr-3 pl-9 text-xs focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
          />
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-500">
          {loading && <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-500" />}
          {data && (
            <span className="tabular-nums">
              {data.totalRows.toLocaleString()} matching rows • Page {page} of {totalPages}
            </span>
          )}
          <div className="flex gap-1">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded-lg border border-slate-200 p-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="rounded-lg border border-slate-200 p-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      <div className="max-h-[480px] overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200">
            <tr>
              {(data?.columns ?? []).map((col) => {
                const isSorted = sortBy === col.name;
                return (
                  <th
                    key={col.storageName}
                    className="whitespace-nowrap border-b border-slate-200 px-3 py-2.5 font-semibold dark:border-slate-700"
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort(col.name)}
                      className="inline-flex items-center gap-1 hover:text-indigo-600 dark:hover:text-indigo-400"
                    >
                      <span>{col.name}</span>
                      {isSorted &&
                        (sortDir === 'asc' ? (
                          <ArrowUp className="h-3 w-3 text-indigo-500" />
                        ) : (
                          <ArrowDown className="h-3 w-3 text-indigo-500" />
                        ))}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {(data?.rows ?? []).map((row, idx) => (
              <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                {(data?.columns ?? []).map((col) => {
                  const val = row[col.name];
                  return (
                    <td
                      key={col.storageName}
                      className={`max-w-[240px] truncate whitespace-nowrap px-3 py-2 text-slate-700 dark:text-slate-300 ${
                        col.type === 'number' ? 'tabular-nums' : ''
                      }`}
                      title={val === null || val === undefined ? '' : String(val)}
                    >
                      {val === null || val === undefined ? (
                        <span className="italic text-slate-400">null</span>
                      ) : (
                        String(val)
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
