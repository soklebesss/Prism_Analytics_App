import type { DataPreviewResult } from '@prism/shared';
import { CheckCircle2, Table2 } from 'lucide-react';

interface DataPreviewTableMiniProps {
  preview: DataPreviewResult;
}

export function DataPreviewTableMini({ preview }: DataPreviewTableMiniProps) {
  return (
    <div className="space-y-2 rounded-2xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
          <CheckCircle2 className="h-4 w-4" />
          <span>
            Preview ready: {preview.columns.length} columns • showing {preview.rows.length} rows
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {preview.isGoogleSheet && (
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
              Google Sheet CSV
            </span>
          )}
          {preview.detectedFormat && (
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-200/80 px-2 py-0.5 text-[11px] font-medium uppercase text-slate-700 dark:bg-slate-800 dark:text-slate-300">
              <Table2 className="h-3 w-3" />
              {preview.detectedFormat}
            </span>
          )}
        </div>
      </div>

      <div className="max-h-56 overflow-auto rounded-lg border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <table className="w-full border-collapse text-left text-xs">
          <thead className="sticky top-0 bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            <tr>
              {preview.columns.map((col) => (
                <th
                  key={col}
                  className="whitespace-nowrap border-b border-slate-200 px-3 py-2 font-semibold dark:border-slate-700"
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {preview.rows.slice(0, 12).map((row, rIdx) => (
              <tr key={rIdx} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                {preview.columns.map((col) => {
                  const val = row[col];
                  return (
                    <td
                      key={col}
                      className="max-w-[200px] truncate whitespace-nowrap px-3 py-1.5 text-slate-700 dark:text-slate-300"
                      title={val === null || val === undefined ? '' : String(val)}
                    >
                      {val === null || val === undefined ? (
                        <span className="text-slate-400 italic">null</span>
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
