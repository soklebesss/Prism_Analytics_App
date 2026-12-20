import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { TableQueryResult } from '@prism/shared';

interface DataTableWidgetProps {
  table: TableQueryResult;
  onPageChange?: (page: number) => void;
}

export function DataTableWidget({ table, onPageChange }: DataTableWidgetProps) {
  const totalPages = Math.max(1, Math.ceil(table.totalRows / table.pageSize));

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            <tr>
              {table.columns.map((col) => (
                <th
                  key={col.name}
                  className="whitespace-nowrap border-b border-slate-200 px-3 py-2 font-semibold dark:border-slate-700"
                >
                  {col.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {table.rows.map((row, idx) => (
              <tr key={idx} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                {table.columns.map((col) => {
                  const val = row[col.name];
                  return (
                    <td
                      key={col.name}
                      className={`max-w-[200px] truncate whitespace-nowrap px-3 py-1.5 text-slate-700 dark:text-slate-300 ${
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

      {totalPages > 1 && onPageChange && (
        <div className="mt-2 flex items-center justify-between text-xs text-slate-500">
          <span className="tabular-nums">
            Page {table.page} of {totalPages} ({table.totalRows.toLocaleString()} rows)
          </span>
          <div className="flex gap-1">
            <button
              type="button"
              disabled={table.page <= 1}
              onClick={() => onPageChange(table.page - 1)}
              className="rounded border border-slate-200 p-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={table.page >= totalPages}
              onClick={() => onPageChange(table.page + 1)}
              className="rounded border border-slate-200 p-1 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
