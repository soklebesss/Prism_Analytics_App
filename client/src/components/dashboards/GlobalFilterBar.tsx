import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Filter, Plus, RotateCcw, X } from 'lucide-react';
import type {
  ColumnProfile,
  ColumnValuesResponse,
  DashboardFilterDefinition,
  DashboardFilterType,
  DatasetDetail,
  FilterCondition,
} from '@prism/shared';
import { api } from '../../api/client';

export type ActiveFilterValue =
  | string[]
  | { min?: string; max?: string }
  | string;

export type ActiveGlobalFilterMap = Record<string, ActiveFilterValue>;

export function buildActiveFilterConditions(
  definitions: DashboardFilterDefinition[],
  values: ActiveGlobalFilterMap,
  datasetId: string,
): FilterCondition[] {
  const out: FilterCondition[] = [];

  for (const def of definitions) {
    if (
      def.targetDatasetIds &&
      def.targetDatasetIds.length > 0 &&
      !def.targetDatasetIds.includes(datasetId)
    ) {
      continue;
    }

    const val = values[def.id];
    if (val === undefined || val === null) continue;

    if (def.filterType === 'multiselect') {
      if (Array.isArray(val) && val.length > 0) {
        out.push({ column: def.columnName, operator: 'in', value: val });
      }
    } else if (def.filterType === 'date_range' || def.filterType === 'number_range') {
      if (typeof val === 'object' && !Array.isArray(val)) {
        const min = val.min?.trim() || null;
        const max = val.max?.trim() || null;
        if (min !== null || max !== null) {
          out.push({
            column: def.columnName,
            operator: 'between',
            value: [
              def.filterType === 'number_range' && min !== null ? Number(min) : min,
              def.filterType === 'number_range' && max !== null ? Number(max) : max,
            ],
          });
        }
      }
    } else if (def.filterType === 'search') {
      if (typeof val === 'string' && val.trim().length > 0) {
        out.push({ column: def.columnName, operator: 'contains', value: val.trim() });
      }
    }
  }

  return out;
}

interface GlobalFilterBarProps {
  filters: DashboardFilterDefinition[];
  values: ActiveGlobalFilterMap;
  datasets: DatasetDetail[];
  editMode: boolean;
  onChangeValue: (filterId: string, value: ActiveFilterValue) => void;
  onClearAllValues: () => void;
  onAddFilter: (def: DashboardFilterDefinition) => Promise<void>;
  onRemoveFilter: (filterId: string) => Promise<void>;
}

function MultiselectControl({
  filter,
  selected,
  datasets,
  onChange,
}: {
  filter: DashboardFilterDefinition;
  selected: string[];
  datasets: DatasetDetail[];
  onChange: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [options, setOptions] = useState<Array<{ value: string; count: number }>>([]);
  const [loaded, setLoaded] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const matchingDatasets = useMemo(
    () =>
      datasets.filter(
        (ds) =>
          (!filter.targetDatasetIds?.length || filter.targetDatasetIds.includes(ds.id)) &&
          ds.columns.some((c) => c.name === filter.columnName),
      ),
    [datasets, filter.columnName, filter.targetDatasetIds],
  );

  useEffect(() => {
    if (!open || loaded) return;
    let cancelled = false;
    Promise.all(
      matchingDatasets.map((ds) =>
        api.getColumnValues(ds.id, filter.columnName).catch(() => null),
      ),
    ).then((results) => {
      if (cancelled) return;
      const merged = new Map<string, number>();
      for (const res of results) {
        if (res?.values) {
          for (const item of res.values) {
            merged.set(item.value, (merged.get(item.value) ?? 0) + item.count);
          }
        }
      }
      setOptions(
        Array.from(merged.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([value, count]) => ({ value, count })),
      );
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, [open, loaded, matchingDatasets, filter.columnName]);

  useEffect(() => {
    setLoaded(false);
  }, [datasets.length, filter.columnName]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const filteredOpts = search.trim()
    ? options.filter((o) => o.value.toLowerCase().includes(search.trim().toLowerCase()))
    : options;

  const toggleVal = (val: string) => {
    if (selected.includes(val)) onChange(selected.filter((v) => v !== val));
    else onChange([...selected, val]);
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
          selected.length > 0
            ? 'border-amber-400 bg-amber-100 text-amber-700 dark:border-amber-500/60 dark:bg-amber-500/20 dark:text-amber-200'
            : 'border-slate-300 bg-white text-slate-800 shadow-2xs hover:border-indigo-500 hover:bg-indigo-50/50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100'
        }`}
      >
        <span>{filter.label}</span>
        {selected.length > 0 && (
          <span className="rounded-full bg-amber-500 px-1.5 py-0.2 text-[10px] font-semibold text-white">
            {selected.length === 1 ? selected[0] : `${selected.length} selected`}
          </span>
        )}
        <ChevronDown className="h-3.5 w-3.5 opacity-70" />
      </button>

      {open && (
        <div className="absolute top-full left-0 z-40 mt-1.5 w-64 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl dark:border-slate-700 dark:bg-slate-900">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`Search ${filter.label}...`}
            className="mb-2 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950"
          />
          <div className="mb-1.5 flex justify-between px-1 text-[11px]">
            <button
              type="button"
              onClick={() => onChange(filteredOpts.map((o) => o.value))}
              className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
            >
              Select all
            </button>
            <button
              type="button"
              onClick={() => onChange([])}
              className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
            >
              Clear
            </button>
          </div>
          <div className="max-h-52 space-y-0.5 overflow-y-auto">
            {filteredOpts.length === 0 ? (
              <div className="px-2 py-3 text-center text-xs text-slate-400">No values found</div>
            ) : (
              filteredOpts.map((opt) => {
                const checked = selected.includes(opt.value);
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => toggleVal(opt.value)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                          checked
                            ? 'border-indigo-600 bg-indigo-600 text-white'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                      >
                        {checked && <Check className="h-3 w-3" />}
                      </span>
                      <span className="truncate text-slate-800 dark:text-slate-200">
                        {opt.value}
                      </span>
                    </span>
                    <span className="tabular-nums shrink-0 text-[10px] text-slate-400">
                      {opt.count.toLocaleString()}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function GlobalFilterBar({
  filters,
  values,
  datasets,
  editMode,
  onChangeValue,
  onClearAllValues,
  onAddFilter,
  onRemoveFilter,
}: GlobalFilterBarProps) {
  const [addingOpen, setAddingOpen] = useState(false);
  const [selectedColKey, setSelectedColKey] = useState('');
  const [selectedType, setSelectedType] = useState<DashboardFilterType>('multiselect');
  const [customLabel, setCustomLabel] = useState('');
  const [boundsCache, setBoundsCache] = useState<Record<string, ColumnValuesResponse>>({});

  // Deduplicated columns available across dashboard datasets
  const availableColumns = useMemo(() => {
    const map = new Map<string, ColumnProfile>();
    for (const ds of datasets) {
      for (const col of ds.columns) {
        if (!map.has(col.name)) map.set(col.name, col);
      }
    }
    return Array.from(map.values());
  }, [datasets]);

  // Fetch min/max bounds for date_range & number_range filters
  useEffect(() => {
    for (const f of filters) {
      if (f.filterType !== 'date_range' && f.filterType !== 'number_range') continue;
      if (boundsCache[f.id]) continue;
      const ds = datasets.find((d) => d.columns.some((c) => c.name === f.columnName));
      if (!ds) continue;
      api
        .getColumnValues(ds.id, f.columnName)
        .then((res) => setBoundsCache((prev) => ({ ...prev, [f.id]: res })))
        .catch(() => {});
    }
  }, [filters, datasets, boundsCache]);

  const hasActiveValues = Object.values(values).some((v) => {
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === 'string') return v.trim().length > 0;
    if (v && typeof v === 'object') return Boolean(v.min?.trim() || v.max?.trim());
    return false;
  });

  function openAddPopover() {
    const first = availableColumns[0];
    if (first) {
      setSelectedColKey(first.name);
      setCustomLabel(first.name);
      setSelectedType(
        first.type === 'date'
          ? 'date_range'
          : first.type === 'number'
            ? 'number_range'
            : first.type === 'text'
              ? 'search'
              : 'multiselect',
      );
    }
    setAddingOpen(true);
  }

  async function handleConfirmAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedColKey) return;
    const def: DashboardFilterDefinition = {
      id: `flt-${Math.random().toString(36).slice(2, 10)}`,
      label: customLabel.trim() || selectedColKey,
      columnName: selectedColKey,
      filterType: selectedType,
    };
    await onAddFilter(def);
    setAddingOpen(false);
  }

  if (filters.length === 0 && availableColumns.length === 0) {
    return null;
  }

  return (
    <div className="prism-frost-strip shrink-0 border-b border-slate-200/80 px-6 py-2.5 dark:border-slate-800">
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 dark:text-slate-400">
          <Filter className="h-3.5 w-3.5" />
          <span>Global Filters</span>
        </div>

        {filters.map((f) => {
          const val = values[f.id];
          const bounds = boundsCache[f.id];

          return (
            <div key={f.id} className="inline-flex items-center gap-1">
              {f.filterType === 'multiselect' && (
                <MultiselectControl
                  filter={f}
                  selected={Array.isArray(val) ? val : []}
                  datasets={datasets}
                  onChange={(next) => onChangeValue(f.id, next)}
                />
              )}

              {f.filterType === 'date_range' && (
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-900">
                  <span className="font-medium text-slate-600 dark:text-slate-300">{f.label}:</span>
                  <input
                    type="date"
                    value={typeof val === 'object' && !Array.isArray(val) ? (val.min ?? '') : ''}
                    min={bounds?.min ? String(bounds.min).slice(0, 10) : undefined}
                    max={bounds?.max ? String(bounds.max).slice(0, 10) : undefined}
                    onChange={(e) =>
                      onChangeValue(f.id, {
                        ...(typeof val === 'object' && !Array.isArray(val) ? val : {}),
                        min: e.target.value,
                      })
                    }
                    className="bg-transparent text-xs focus:outline-none"
                  />
                  <span className="text-slate-400">→</span>
                  <input
                    type="date"
                    value={typeof val === 'object' && !Array.isArray(val) ? (val.max ?? '') : ''}
                    min={bounds?.min ? String(bounds.min).slice(0, 10) : undefined}
                    max={bounds?.max ? String(bounds.max).slice(0, 10) : undefined}
                    onChange={(e) =>
                      onChangeValue(f.id, {
                        ...(typeof val === 'object' && !Array.isArray(val) ? val : {}),
                        max: e.target.value,
                      })
                    }
                    className="bg-transparent text-xs focus:outline-none"
                  />
                </div>
              )}

              {f.filterType === 'number_range' && (
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-900">
                  <span className="font-medium text-slate-600 dark:text-slate-300">{f.label}:</span>
                  <input
                    type="number"
                    placeholder={bounds?.min !== undefined && bounds.min !== null ? String(bounds.min) : 'Min'}
                    value={typeof val === 'object' && !Array.isArray(val) ? (val.min ?? '') : ''}
                    onChange={(e) =>
                      onChangeValue(f.id, {
                        ...(typeof val === 'object' && !Array.isArray(val) ? val : {}),
                        min: e.target.value,
                      })
                    }
                    className="w-20 bg-transparent text-xs focus:outline-none"
                  />
                  <span className="text-slate-400">–</span>
                  <input
                    type="number"
                    placeholder={bounds?.max !== undefined && bounds.max !== null ? String(bounds.max) : 'Max'}
                    value={typeof val === 'object' && !Array.isArray(val) ? (val.max ?? '') : ''}
                    onChange={(e) =>
                      onChangeValue(f.id, {
                        ...(typeof val === 'object' && !Array.isArray(val) ? val : {}),
                        max: e.target.value,
                      })
                    }
                    className="w-20 bg-transparent text-xs focus:outline-none"
                  />
                </div>
              )}

              {f.filterType === 'search' && (
                <div className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs dark:border-slate-700 dark:bg-slate-900">
                  <span className="font-medium text-slate-600 dark:text-slate-300">{f.label}:</span>
                  <input
                    type="text"
                    placeholder="Contains..."
                    value={typeof val === 'string' ? val : ''}
                    onChange={(e) => onChangeValue(f.id, e.target.value)}
                    className="w-28 bg-transparent text-xs focus:outline-none"
                  />
                </div>
              )}

              {editMode && (
                <button
                  type="button"
                  onClick={() => void onRemoveFilter(f.id)}
                  title="Remove global filter"
                  className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/60"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          );
        })}

        {availableColumns.length > 0 && (
          <div className="relative">
            <button
              type="button"
              onClick={openAddPopover}
              className="inline-flex items-center gap-1 rounded-lg border border-dashed border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:border-indigo-400 hover:text-indigo-600 dark:border-slate-700 dark:text-slate-300 dark:hover:text-indigo-400"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Filter</span>
            </button>

            {addingOpen && (
              <form
                onSubmit={handleConfirmAdd}
                className="absolute top-full left-0 z-40 mt-1.5 w-72 space-y-3 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xl dark:border-slate-700 dark:bg-slate-900"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold">Add Global Filter</span>
                  <button
                    type="button"
                    onClick={() => setAddingOpen(false)}
                    className="text-slate-400 hover:text-slate-600"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Column
                  </label>
                  <select
                    value={selectedColKey}
                    onChange={(e) => {
                      const colName = e.target.value;
                      setSelectedColKey(colName);
                      setCustomLabel(colName);
                      const prof = availableColumns.find((c) => c.name === colName);
                      if (prof) {
                        setSelectedType(
                          prof.type === 'date'
                            ? 'date_range'
                            : prof.type === 'number'
                              ? 'number_range'
                              : prof.type === 'text'
                                ? 'search'
                                : 'multiselect',
                        );
                      }
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    {availableColumns.map((col) => (
                      <option key={col.name} value={col.name}>
                        {col.name} ({col.type})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Control Type
                  </label>
                  <select
                    value={selectedType}
                    onChange={(e) => setSelectedType(e.target.value as DashboardFilterType)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                  >
                    <option value="multiselect">Multi-select Dropdown</option>
                    <option value="date_range">Date Range</option>
                    <option value="number_range">Numeric Range</option>
                    <option value="search">Text Search</option>
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                    Display Label
                  </label>
                  <input
                    type="text"
                    value={customLabel}
                    onChange={(e) => setCustomLabel(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>

                <div className="flex justify-end gap-1.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setAddingOpen(false)}
                    className="rounded-lg px-2.5 py-1 text-xs text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-indigo-600 px-3 py-1 text-xs font-semibold text-white hover:bg-indigo-700"
                  >
                    Add Filter
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        {hasActiveValues && (
          <button
            type="button"
            onClick={onClearAllValues}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/50"
          >
            <RotateCcw className="h-3 w-3" />
            <span>Reset</span>
          </button>
        )}
      </div>
    </div>
  );
}
