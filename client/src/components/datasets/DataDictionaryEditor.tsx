import { useEffect, useState } from 'react';
import { BookOpen, Loader2, Save, ShieldAlert } from 'lucide-react';
import type {
  ColumnMetadataOverride,
  DatasetDetail,
  NumberFormatHint,
  PiiType,
  SemanticColumnType,
} from '@prism/shared';
import { api } from '../../api/client';

interface DataDictionaryEditorProps {
  dataset: DatasetDetail;
  onUpdated: (dataset: DatasetDetail) => void;
  onNotify: (message: string) => void;
}

export function DataDictionaryEditor({
  dataset,
  onUpdated,
  onNotify,
}: DataDictionaryEditorProps) {
  const [draft, setDraft] = useState<Record<string, ColumnMetadataOverride>>({});
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    const initial: Record<string, ColumnMetadataOverride> = {};
    for (const col of dataset.columns) {
      const ov = dataset.columnMetadata?.[col.name];
      initial[col.name] = {
        alias: ov?.alias ?? col.alias ?? '',
        description: ov?.description ?? col.description ?? '',
        typeOverride: ov?.typeOverride ?? col.type,
        numberFormatOverride: ov?.numberFormatOverride ?? col.numberFormat ?? 'plain',
        currencySymbolOverride: ov?.currencySymbolOverride ?? col.currencySymbol ?? '',
        isPii: ov?.isPii ?? Boolean(col.isPii),
        piiType: ov?.piiType ?? col.piiType ?? null,
      };
    }
    setDraft(initial);
    setDirty(false);
  }, [dataset]);

  function patchCol(colName: string, partial: Partial<ColumnMetadataOverride>) {
    setDraft((prev) => ({
      ...prev,
      [colName]: { ...(prev[colName] ?? {}), ...partial },
    }));
    setDirty(true);
  }

  async function handleSave() {
    setSaving(true);
    try {
      const payload: Record<string, ColumnMetadataOverride> = {};
      for (const [colName, ov] of Object.entries(draft)) {
        payload[colName] = {
          alias: ov.alias?.trim() || null,
          description: ov.description?.trim() || null,
          typeOverride: ov.typeOverride ?? null,
          numberFormatOverride: ov.numberFormatOverride ?? null,
          currencySymbolOverride: ov.currencySymbolOverride?.trim() || null,
          isPii: Boolean(ov.isPii),
          piiType: ov.isPii ? (ov.piiType ?? 'custom') : null,
        };
      }
      const updated = await api.updateColumnMetadata(dataset.id, payload);
      onUpdated(updated);
      setDirty(false);
      onNotify('Saved Data Dictionary, schema overrides & PII tags');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save Data Dictionary.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="prism-card space-y-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BookOpen className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Data Dictionary, Type Overrides &amp; PII Tagging
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Rename display labels, override inferred types/currency formats, add business context,
              and tag PII columns for automatic masking &amp; Cloud LLM redaction.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void handleSave()}
          disabled={saving || !dirty}
          className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-45"
        >
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
          <span>Save Dictionary</span>
        </button>
      </div>

      <div className="max-h-96 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-slate-100 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            <tr>
              <th className="px-3 py-2 font-semibold">Column</th>
              <th className="px-3 py-2 font-semibold">Display Alias</th>
              <th className="px-3 py-2 font-semibold">Type</th>
              <th className="px-3 py-2 font-semibold">Format</th>
              <th className="px-3 py-2 font-semibold">PII Protection</th>
              <th className="px-3 py-2 font-semibold">Business Description</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {dataset.columns.map((col) => {
              const row = draft[col.name] ?? {};
              return (
                <tr key={col.name}>
                  <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-slate-800 dark:text-slate-200">
                    {col.name}
                  </td>
                  <td className="px-3 py-1.5">
                    <input
                      type="text"
                      value={row.alias ?? ''}
                      onChange={(e) => patchCol(col.name, { alias: e.target.value })}
                      placeholder={col.name}
                      className="w-32 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                    />
                  </td>
                  <td className="px-3 py-1.5">
                    <select
                      value={row.typeOverride ?? col.type}
                      onChange={(e) =>
                        patchCol(col.name, {
                          typeOverride: e.target.value as SemanticColumnType,
                        })
                      }
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value="number">number</option>
                      <option value="date">date</option>
                      <option value="category">category</option>
                      <option value="text">text</option>
                      <option value="boolean">boolean</option>
                    </select>
                  </td>
                  <td className="px-3 py-1.5">
                    <select
                      value={row.numberFormatOverride ?? 'plain'}
                      onChange={(e) =>
                        patchCol(col.name, {
                          numberFormatOverride: e.target.value as NumberFormatHint,
                        })
                      }
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                    >
                      <option value="plain">plain</option>
                      <option value="currency">currency</option>
                      <option value="percent">percent</option>
                    </select>
                  </td>
                  <td className="px-3 py-1.5">
                    <div className="flex items-center gap-1.5">
                      <label className="inline-flex cursor-pointer items-center gap-1">
                        <input
                          type="checkbox"
                          checked={Boolean(row.isPii)}
                          onChange={(e) =>
                            patchCol(col.name, {
                              isPii: e.target.checked,
                              piiType: e.target.checked ? (row.piiType ?? 'custom') : null,
                            })
                          }
                        />
                        <ShieldAlert
                          className={`h-3.5 w-3.5 ${row.isPii ? 'text-amber-500' : 'text-slate-300'}`}
                        />
                      </label>
                      {row.isPii && (
                        <select
                          value={row.piiType ?? 'custom'}
                          onChange={(e) =>
                            patchCol(col.name, { piiType: e.target.value as PiiType })
                          }
                          className="rounded-lg border border-amber-300 bg-amber-50/70 px-1.5 py-0.5 text-[11px] dark:border-amber-800 dark:bg-amber-950/50"
                        >
                          <option value="email">email</option>
                          <option value="phone">phone</option>
                          <option value="ssn">ssn</option>
                          <option value="credit_card">credit_card</option>
                          <option value="iban">iban</option>
                          <option value="ip_address">ip_address</option>
                          <option value="custom">custom</option>
                        </select>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-1.5">
                    <input
                      type="text"
                      value={row.description ?? ''}
                      onChange={(e) => patchCol(col.name, { description: e.target.value })}
                      placeholder="Plain-English business meaning..."
                      className="w-56 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-950"
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
