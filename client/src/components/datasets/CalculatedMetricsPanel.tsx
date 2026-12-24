import { useCallback, useEffect, useState } from 'react';
import { Calculator, Loader2, Pencil, Plus, Trash2, X } from 'lucide-react';
import type {
  ColumnProfile,
  DatasetMetric,
  DatasetMetricInput,
  NumberFormatHint,
} from '@prism/shared';
import { api } from '../../api/client';

interface CalculatedMetricsPanelProps {
  datasetId: string;
  columns: ColumnProfile[];
  onNotify: (msg: string) => void;
}

export function CalculatedMetricsPanel({
  datasetId,
  columns,
  onNotify,
}: CalculatedMetricsPanelProps) {
  const [metrics, setMetrics] = useState<DatasetMetric[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [label, setLabel] = useState('');
  const [expression, setExpression] = useState('');
  const [description, setDescription] = useState('');
  const [numberFormat, setNumberFormat] = useState<NumberFormatHint>('plain');
  const [currencySymbol, setCurrencySymbol] = useState('$');

  const loadMetrics = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.listDatasetMetrics(datasetId);
      setMetrics(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load calculated metrics.');
    } finally {
      setLoading(false);
    }
  }, [datasetId]);

  useEffect(() => {
    void loadMetrics();
  }, [loadMetrics]);

  function resetForm() {
    setEditingId(null);
    setName('');
    setLabel('');
    setExpression('');
    setDescription('');
    setNumberFormat('plain');
    setCurrencySymbol('$');
    setError(null);
  }

  function openCreate() {
    resetForm();
    setFormOpen(true);
  }

  function openEdit(m: DatasetMetric) {
    setEditingId(m.id);
    setName(m.name);
    setLabel(m.label);
    setExpression(m.expression);
    setDescription(m.description ?? '');
    setNumberFormat(m.numberFormat);
    setCurrencySymbol(m.currencySymbol ?? '$');
    setError(null);
    setFormOpen(true);
  }

  async function handleSave() {
    if (!name.trim() || !expression.trim()) {
      setError('Metric name and formula expression are required.');
      return;
    }
    setSaving(true);
    setError(null);
    const payload: DatasetMetricInput = {
      name: name.trim(),
      label: label.trim() || name.trim(),
      expression: expression.trim(),
      description: description.trim() || null,
      numberFormat,
      currencySymbol: numberFormat === 'currency' ? currencySymbol.trim() || '$' : null,
    };

    try {
      if (editingId) {
        await api.updateDatasetMetric(datasetId, editingId, payload);
        onNotify(`Updated calculated metric "${payload.label}"`);
      } else {
        await api.createDatasetMetric(datasetId, payload);
        onNotify(`Created calculated metric "${payload.label}"`);
      }
      setFormOpen(false);
      resetForm();
      await loadMetrics();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save formula.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(m: DatasetMetric) {
    if (!window.confirm(`Delete calculated metric "${m.label}"?`)) return;
    try {
      await api.deleteDatasetMetric(datasetId, m.id);
      onNotify(`Deleted metric "${m.label}"`);
      await loadMetrics();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to delete metric.');
    }
  }

  const numericCols = columns.filter((c) => c.type === 'number').slice(0, 8);

  return (
    <div className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Calculator className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Calculated Metrics &amp; Formulas ({metrics.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Define reusable row-level formulas, aggregate ratios, or What-If scenario expressions
              (using <code className="rounded bg-slate-100 px-1 dark:bg-slate-800">$param</code>)
              that appear directly in Chart Studio.
            </p>
          </div>
        </div>
        {!formOpen && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New Metric</span>
          </button>
        )}
      </div>

      {formOpen && (
        <div className="mt-4 space-y-3 rounded-2xl border border-indigo-200 bg-indigo-50/40 p-4 dark:border-indigo-900/60 dark:bg-indigo-950/20">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-indigo-900 dark:text-indigo-200">
              {editingId ? 'Edit Calculated Metric' : 'Create Calculated Metric'}
            </span>
            <button
              type="button"
              onClick={() => {
                setFormOpen(false);
                resetForm();
              }}
              className="rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Identifier (e.g. gross_margin)
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="net_profit"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Display Label
              </label>
              <input
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Net Profit"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                  Format
                </label>
                <select
                  value={numberFormat}
                  onChange={(e) => setNumberFormat(e.target.value as NumberFormatHint)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="plain">Number</option>
                  <option value="currency">Currency</option>
                  <option value="percent">Percent (%)</option>
                </select>
              </div>
              {numberFormat === 'currency' && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Symbol
                  </label>
                  <input
                    type="text"
                    value={currencySymbol}
                    onChange={(e) => setCurrencySymbol(e.target.value)}
                    maxLength={4}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              )}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Formula Expression
            </label>
            <input
              type="text"
              value={expression}
              onChange={(e) => setExpression(e.target.value)}
              placeholder="SUM(revenue - cost) / NULLIF(SUM(revenue), 0) * 100"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
            />
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
              <span>Supported: +, -, *, /, SUM, AVG, COUNT, MIN, MAX, NULLIF, COALESCE, ABS, ROUND, IF, $param</span>
            </div>
            {numericCols.length > 0 && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                <span className="text-[11px] text-slate-500">Insert column:</span>
                {numericCols.map((c) => (
                  <button
                    key={c.name}
                    type="button"
                    onClick={() => {
                      const token = /\s/.test(c.name) ? `[${c.name}]` : c.name;
                      setExpression((prev) => (prev ? `${prev} ${token}` : token));
                    }}
                    className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-700 hover:border-indigo-400 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    {c.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Description (optional)
            </label>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Explain business definition for team members"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setFormOpen(false);
                resetForm();
              }}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{editingId ? 'Save Changes' : 'Create Metric'}</span>
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="mt-4 flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>Loading metrics...</span>
        </div>
      ) : metrics.length === 0 ? (
        <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
          No calculated metrics defined yet. Example:{' '}
          <code className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">
            revenue - cost
          </code>{' '}
          or{' '}
          <code className="rounded bg-slate-100 px-1.5 py-0.5 dark:bg-slate-800">
            revenue * (1 + $price_lift)
          </code>
          .
        </p>
      ) : (
        <div className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
          {metrics.map((m) => (
            <div key={m.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-slate-900 dark:text-white">
                    {m.label}
                  </span>
                  <code className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {m.name}
                  </code>
                  <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                    {m.isAggregate ? 'Aggregate Ratio' : 'Row-Level'}
                  </span>
                  <span className="text-[10px] uppercase text-slate-400">{m.numberFormat}</span>
                </div>
                <div className="truncate font-mono text-[11px] text-slate-600 dark:text-slate-300">
                  {m.expression}
                </div>
                {m.description && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">{m.description}</p>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => openEdit(m)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-slate-800"
                  title="Edit metric"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete(m)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50"
                  title="Delete metric"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
