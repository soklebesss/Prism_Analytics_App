import { Calendar, Hash, ToggleLeft, Type, Tag } from 'lucide-react';
import type { ColumnProfile, SemanticColumnType } from '@prism/shared';
import { formatMetricValue } from '../charts/formatters';

interface SchemaProfileGridProps {
  columns: ColumnProfile[];
  totalRows: number;
}

const TYPE_META: Record<
  SemanticColumnType,
  { label: string; icon: typeof Hash; badgeClass: string }
> = {
  number: {
    label: 'Number',
    icon: Hash,
    badgeClass: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300',
  },
  date: {
    label: 'Date',
    icon: Calendar,
    badgeClass: 'bg-sky-50 text-sky-700 dark:bg-sky-950/70 dark:text-sky-300',
  },
  category: {
    label: 'Category',
    icon: Tag,
    badgeClass: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300',
  },
  boolean: {
    label: 'Boolean',
    icon: ToggleLeft,
    badgeClass: 'bg-amber-50 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300',
  },
  text: {
    label: 'Text',
    icon: Type,
    badgeClass: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  },
};

export function SchemaProfileGrid({ columns, totalRows }: SchemaProfileGridProps) {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {columns.map((col) => {
        const meta = TYPE_META[col.type];
        const Icon = meta.icon;
        const fillPct = totalRows > 0 ? Math.round((col.nonNullCount / totalRows) * 100) : 0;

        return (
          <div
            key={col.storageName}
            className="prism-card flex flex-col justify-between rounded-2xl border border-slate-200/90 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="space-y-3">
              {/* Header */}
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h4 className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                    {col.name}
                  </h4>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium ${meta.badgeClass}`}
                    >
                      <Icon className="h-3 w-3" />
                      {meta.label}
                    </span>
                    {col.isLikelyId && (
                      <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                        ID
                      </span>
                    )}
                    {col.numberFormat === 'currency' && (
                      <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                        Currency ({col.currencySymbol ?? '$'})
                      </span>
                    )}
                    {col.numberFormat === 'percent' && (
                      <span className="rounded-md bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
                        Percent
                      </span>
                    )}
                  </div>
                </div>
                <span className="tabular-nums shrink-0 text-xs text-slate-500">
                  {col.distinctCount.toLocaleString()} unique
                </span>
              </div>

              {/* Completeness Bar */}
              <div>
                <div className="mb-1 flex justify-between text-[11px] text-slate-500">
                  <span>Non-null: {fillPct}%</span>
                  {col.nullCount > 0 && (
                    <span className="text-amber-600 dark:text-amber-400">
                      {col.nullCount.toLocaleString()} nulls
                    </span>
                  )}
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                  <div
                    className="h-full rounded-full bg-indigo-500"
                    style={{ width: `${fillPct}%` }}
                  />
                </div>
              </div>

              {/* Type-specific stats */}
              {col.type === 'number' && (
                <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-2.5 text-xs dark:bg-slate-950/60">
                  <div>
                    <div className="text-[10px] uppercase text-slate-400">Min / Max</div>
                    <div className="tabular-nums font-medium text-slate-800 dark:text-slate-200">
                      {formatMetricValue(Number(col.min), col.numberFormat, col.currencySymbol, true)} –{' '}
                      {formatMetricValue(Number(col.max), col.numberFormat, col.currencySymbol, true)}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-slate-400">Mean / Median</div>
                    <div className="tabular-nums font-medium text-slate-800 dark:text-slate-200">
                      {formatMetricValue(col.mean, col.numberFormat, col.currencySymbol, true)} /{' '}
                      {formatMetricValue(col.median, col.numberFormat, col.currencySymbol, true)}
                    </div>
                  </div>
                </div>
              )}

              {col.type === 'date' && (
                <div className="rounded-xl bg-slate-50 p-2.5 text-xs dark:bg-slate-950/60">
                  <div className="text-[10px] uppercase text-slate-400">
                    Range (Recommended: {col.dateGranularity ?? 'month'})
                  </div>
                  <div className="tabular-nums mt-0.5 font-medium text-slate-800 dark:text-slate-200">
                    {String(col.min ?? '').slice(0, 10)} → {String(col.max ?? '').slice(0, 10)}
                  </div>
                </div>
              )}

              {(col.type === 'category' || col.type === 'boolean') &&
                col.topValues &&
                col.topValues.length > 0 && (
                  <div className="space-y-1.5">
                    {col.topValues.slice(0, 4).map((tv) => {
                      const pct =
                        col.nonNullCount > 0 ? Math.round((tv.count / col.nonNullCount) * 100) : 0;
                      return (
                        <div key={tv.value} className="space-y-0.5 text-[11px]">
                          <div className="flex justify-between gap-2">
                            <span className="truncate text-slate-700 dark:text-slate-300">
                              {tv.value}
                            </span>
                            <span className="tabular-nums shrink-0 text-slate-500">
                              {tv.count.toLocaleString()} ({pct}%)
                            </span>
                          </div>
                          <div className="h-1 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                            <div
                              className="h-full rounded-full bg-emerald-500/80"
                              style={{ width: `${Math.max(3, pct)}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

              {col.type === 'text' && col.sampleValues.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {col.sampleValues.slice(0, 4).map((sv, i) => (
                    <span
                      key={i}
                      className="max-w-[160px] truncate rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                    >
                      {String(sv)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
