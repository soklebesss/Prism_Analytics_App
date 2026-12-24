import { ArrowRight, Database, FileSpreadsheet, Globe, LayoutDashboard, Sparkles } from 'lucide-react';
import type { DashboardSummary, DatasetSummary } from '@prism/shared';

interface EmptyWorkspaceProps {
  datasets: DatasetSummary[];
  dashboards: DashboardSummary[];
  onOpenConnect: (tab: 'file' | 'url' | 'sql' | 'curate') => void;
  onSelectDataset: (id: string) => void;
  onSelectDashboard: (id: string) => void;
  onCreateDashboard: () => void;
}

export function EmptyWorkspace({
  datasets,
  dashboards,
  onOpenConnect,
  onSelectDataset,
  onSelectDashboard,
  onCreateDashboard,
}: EmptyWorkspaceProps) {
  const connectors = [
    {
      tab: 'file' as const,
      title: 'Upload Local File',
      badge: 'CSV • Excel .xlsx • JSON',
      description:
        'Drag & drop spreadsheets or structured JSON. Multi-sheet Excel picker, auto-delimiter detection, and instant schema profiling.',
      icon: FileSpreadsheet,
      accent:
        'bg-emerald-50 text-emerald-600 ring-emerald-500/20 dark:bg-emerald-950/60 dark:text-emerald-400',
    },
    {
      tab: 'url' as const,
      title: 'Remote URL or Google Sheet',
      badge: 'REST JSON • CSV • Sheets',
      description:
        'Connect any public Google Sheet link, CSV download feed, or JSON API with optional headers, JSON path extraction, and 1-click refresh.',
      icon: Globe,
      accent: 'bg-rose-50 text-rose-500 ring-rose-500/20 dark:bg-rose-950/50 dark:text-rose-400',
    },
    {
      tab: 'sql' as const,
      title: 'SQL Database',
      badge: 'PostgreSQL • MySQL • SQLite',
      description:
        'Browse tables & views or run read-only SELECT queries safely. Credentials are encrypted locally and never exposed to the browser.',
      icon: Database,
      accent:
        'bg-indigo-50 text-indigo-600 ring-indigo-500/20 dark:bg-indigo-950/60 dark:text-indigo-400',
    },
    {
      tab: 'curate' as const,
      title: 'AI Curate & Clean',
      badge: 'DuckDB • Polars • Pandera',
      description:
        'Upload messy single or multi-file datasets (CSV, Parquet, JSON, Excel). An AI planner builds verified Polars scripts with an Audit Report.',
      icon: Sparkles,
      accent:
        'bg-amber-50 text-amber-600 ring-amber-500/25 dark:bg-amber-500/15 dark:text-amber-300',
    },
  ];

  return (
    <div className="flex-1 overflow-y-auto px-6 py-10 sm:px-10">
      <div className="mx-auto max-w-5xl space-y-10">
        {/* Hero */}
        <div className="prism-ambient-banner prism-card rounded-2xl border border-slate-200/80 p-7 sm:p-8 dark:border-slate-800">
          <div className="inline-flex items-center gap-1.5 rounded-full border border-amber-200/90 bg-amber-50 px-3 py-1 text-xs font-medium text-amber-700 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300">
            <Sparkles className="h-3.5 w-3.5" />
            <span>Smart auto-suggested charts &amp; interactive dashboards</span>
          </div>
          <h1 className="mt-3 text-3xl font-bold tracking-tight text-slate-900 dark:text-white sm:text-4xl">
            Connect your datasets. Visualize instantly.
          </h1>
          <p className="mt-2 max-w-2xl text-base text-slate-600 dark:text-slate-300">
            Import files, live APIs, Google Sheets, or SQL databases. Prism profiles your schema
            automatically, recommends the most informative graphs, and lets you assemble
            multi-chart dashboards with global filters.
          </p>
        </div>

        {/* 4 Connector Launch Cards */}
        <div className="grid gap-5 md:grid-cols-2">
          {connectors.map((c) => {
            const Icon = c.icon;
            return (
              <button
                key={c.tab}
                type="button"
                onClick={() => onOpenConnect(c.tab)}
                className="prism-card group flex flex-col justify-between rounded-2xl border border-slate-200/90 bg-white p-6 text-left transition hover:-translate-y-0.5 hover:border-indigo-400 hover:shadow-md dark:border-slate-800 dark:bg-slate-900 dark:hover:border-indigo-500/70"
              >
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div className={`flex h-11 w-11 items-center justify-center rounded-xl ring-1 ${c.accent}`}>
                      <Icon className="h-5 w-5" />
                    </div>
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {c.badge}
                    </span>
                  </div>
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                      {c.title}
                    </h2>
                    <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                      {c.description}
                    </p>
                  </div>
                </div>
                <div className="mt-6 flex items-center gap-1.5 text-sm font-medium text-indigo-600 group-hover:gap-2.5 dark:text-indigo-400">
                  <span>Connect source</span>
                  <ArrowRight className="h-4 w-4 transition-all" />
                </div>
              </button>
            );
          })}
        </div>

        {/* Existing Datasets / Dashboards Quick Access (when user already connected data) */}
        {(datasets.length > 0 || dashboards.length > 0) && (
          <div className="grid gap-6 pt-2 md:grid-cols-2">
            <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Recent Datasets
                </h3>
                <span className="text-xs text-slate-500">{datasets.length} connected</span>
              </div>
              {datasets.length === 0 ? (
                <p className="text-sm text-slate-500">Connect a data source above to begin.</p>
              ) : (
                <div className="space-y-2">
                  {datasets.slice(0, 5).map((ds) => (
                    <button
                      key={ds.id}
                      type="button"
                      onClick={() => onSelectDataset(ds.id)}
                      className="flex w-full items-center justify-between rounded-xl border border-slate-100 px-3.5 py-2.5 text-left transition hover:border-indigo-300 hover:bg-indigo-50/40 dark:border-slate-800 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/30"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-sm font-medium text-slate-900 dark:text-white">
                          {ds.name}
                        </div>
                        <div className="truncate text-xs text-slate-500 dark:text-slate-400">
                          {ds.sourceSummary}
                        </div>
                      </div>
                      <span className="tabular-nums ml-3 shrink-0 text-xs font-medium text-slate-500">
                        {ds.rowCount.toLocaleString()} rows
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">Dashboards</h3>
                <button
                  type="button"
                  onClick={onCreateDashboard}
                  className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                >
                  + New Dashboard
                </button>
              </div>
              {dashboards.length === 0 ? (
                <p className="text-sm text-slate-500">
                  No dashboards yet. Open any dataset to generate one in 1 click or create an empty
                  dashboard.
                </p>
              ) : (
                <div className="space-y-2">
                  {dashboards.slice(0, 5).map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => onSelectDashboard(d.id)}
                      className="flex w-full items-center justify-between rounded-xl border border-slate-100 px-3.5 py-2.5 text-left transition hover:border-indigo-300 hover:bg-indigo-50/40 dark:border-slate-800 dark:hover:border-indigo-700 dark:hover:bg-indigo-950/30"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <LayoutDashboard className="h-4 w-4 shrink-0 text-indigo-500" />
                        <span className="truncate text-sm font-medium text-slate-900 dark:text-white">
                          {d.name}
                        </span>
                      </div>
                      <span className="tabular-nums ml-3 shrink-0 text-xs text-slate-500">
                        {d.widgetCount} widgets
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
