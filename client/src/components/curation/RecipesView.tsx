import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Code2,
  Database,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  CurationRecipe,
  DatasetDetail,
  DatasetSummary,
  RecipeCastType,
  RecipeFilterOperator,
  RecipeStep,
} from '@prism/shared';
import { api } from '../../api/client';

interface RecipesViewProps {
  datasets: DatasetSummary[];
  onDatasetCreated: (dataset: DatasetDetail) => Promise<void>;
  onNotify: (msg: string) => void;
}

export function RecipesView({ datasets, onDatasetCreated, onNotify }: RecipesViewProps) {
  const [recipes, setRecipes] = useState<CurationRecipe[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedCodeId, setExpandedCodeId] = useState<string | null>(null);

  // Step Builder Modal
  const [builderOpen, setBuilderOpen] = useState(false);
  const [builderName, setBuilderName] = useState('');
  const [builderDesc, setBuilderDesc] = useState('');
  const [builderAutoHeal, setBuilderAutoHeal] = useState(true);
  const [steps, setSteps] = useState<RecipeStep[]>([
    { type: 'trim_whitespace' },
    { type: 'deduplicate', keep: 'first' },
  ]);
  const [savingRecipe, setSavingRecipe] = useState(false);

  // Run Recipe Modal
  const [runningRecipe, setRunningRecipe] = useState<CurationRecipe | null>(null);
  const [runTarget, setRunTarget] = useState<'dataset' | 'file'>('dataset');
  const [runDatasetId, setRunDatasetId] = useState<string>(datasets[0]?.id ?? '');
  const [runFiles, setRunFiles] = useState<File[]>([]);
  const [runOutName, setRunOutName] = useState('');
  const [executing, setExecuting] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);

  const loadRecipes = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.listRecipes();
      setRecipes(list);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load recipes.');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadRecipes();
  }, [loadRecipes]);

  function addStep(type: RecipeStep['type']) {
    if (type === 'trim_whitespace') {
      setSteps((s) => [...s, { type: 'trim_whitespace' }]);
    } else if (type === 'deduplicate') {
      setSteps((s) => [...s, { type: 'deduplicate', keep: 'first' }]);
    } else if (type === 'rename') {
      setSteps((s) => [...s, { type: 'rename', mapping: { old_col: 'new_col' } }]);
    } else if (type === 'cast') {
      setSteps((s) => [...s, { type: 'cast', column: 'amount', dtype: 'float' }]);
    } else if (type === 'regex_replace') {
      setSteps((s) => [
        ...s,
        { type: 'regex_replace', column: 'amount', pattern: '[$,]', replacement: '' },
      ]);
    } else if (type === 'filter') {
      setSteps((s) => [...s, { type: 'filter', column: 'amount', operator: 'not_null' }]);
    } else if (type === 'calculated_col') {
      setSteps((s) => [...s, { type: 'calculated_col', name: 'net_value', expression: 'revenue - cost' }]);
    } else if (type === 'pandera_rules') {
      setSteps((s) => [
        ...s,
        { type: 'pandera_rules', rules: [{ column: 'amount', nullable: false, min: 0 }] },
      ]);
    }
  }

  async function handleCreateStepRecipe() {
    if (!builderName.trim() || steps.length === 0) return;
    setSavingRecipe(true);
    try {
      const created = await api.createRecipe({
        name: builderName.trim(),
        description: builderDesc.trim() || null,
        kind: 'steps',
        steps,
        autoHealOnDrift: builderAutoHeal,
      });
      setRecipes((prev) => [created, ...prev]);
      setBuilderOpen(false);
      setBuilderName('');
      setBuilderDesc('');
      onNotify(`Created deterministic recipe "${created.name}" v${created.version}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create recipe.');
    } finally {
      setSavingRecipe(false);
    }
  }

  async function handleToggleAutoHeal(r: CurationRecipe) {
    try {
      const updated = await api.updateRecipe(r.id, { autoHealOnDrift: !r.autoHealOnDrift });
      setRecipes((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      onNotify(
        `Auto-heal on drift ${updated.autoHealOnDrift ? 'enabled' : 'disabled'} for "${updated.name}"`,
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Update failed.');
    }
  }

  async function handleDelete(r: CurationRecipe) {
    if (!window.confirm(`Delete recipe "${r.name}"?`)) return;
    try {
      await api.deleteRecipe(r.id);
      setRecipes((prev) => prev.filter((item) => item.id !== r.id));
      onNotify(`Deleted recipe "${r.name}"`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Delete failed.');
    }
  }

  async function handleExecuteRecipe() {
    if (!runningRecipe) return;
    setExecuting(true);
    setRunError(null);
    try {
      const res =
        runTarget === 'file'
          ? await api.runRecipeOnFiles(runningRecipe.id, runFiles, runOutName.trim() || undefined)
          : await api.runRecipeOnDataset(
              runningRecipe.id,
              runDatasetId,
              runOutName.trim() || undefined,
            );

      setRecipes((prev) => prev.map((item) => (item.id === res.recipe.id ? res.recipe : item)));

      if (res.audit_report.status === 'failed' || !res.dataset) {
        setRunError(res.audit_report.error_summary || 'Recipe failed verification.');
        return;
      }

      setRunningRecipe(null);
      onNotify(
        res.usedLlmAutoHeal
          ? `Recipe auto-healed to v${res.recipe.version} & produced "${res.dataset.name}"`
          : `Ran "${res.recipe.name}" with 0 LLM tokens → "${res.dataset.name}"`,
      );
      await onDatasetCreated(res.dataset);
    } catch (err) {
      setRunError(err instanceof Error ? err.message : 'Recipe execution failed.');
    } finally {
      setExecuting(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Header */}
      <header className="shrink-0 border-b border-slate-200 bg-white px-6 py-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400">
              <BookOpen className="h-4 w-4" />
            </div>
            <div>
              <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">
                Curation Recipes
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Replay verified Polars + Pandera pipelines with 0 LLM tokens — optionally auto-heal
                only when schema drift occurs.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setBuilderOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-indigo-700"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New Step Recipe</span>
          </button>
        </div>
      </header>

      {/* Body */}
      <div className="flex-1 overflow-y-auto bg-slate-50 p-6 dark:bg-slate-950">
        {loading ? (
          <div className="flex items-center gap-2 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
            <span>Loading recipes...</span>
          </div>
        ) : recipes.length === 0 ? (
          <div className="mx-auto mt-10 max-w-lg rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
            <BookOpen className="mx-auto mb-3 h-8 w-8 text-emerald-500" />
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              No Reusable Curation Recipes Yet
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Save any verified AI Curation Audit script as a recipe, or assemble a zero-token
              deterministic step recipe right here.
            </p>
            <button
              type="button"
              onClick={() => setBuilderOpen(true)}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              <Plus className="h-4 w-4" />
              <span>Create Step Recipe</span>
            </button>
          </div>
        ) : (
          <div className="mx-auto max-w-5xl space-y-4">
            {recipes.map((r) => {
              const codeOpen = expandedCodeId === r.id;
              return (
                <div
                  key={r.id}
                  className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                          {r.name}
                        </h3>
                        <span className="rounded-full bg-indigo-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                          v{r.version}
                        </span>
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {r.kind === 'steps' ? `${r.steps.length} steps` : 'verified script'}
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {r.runCount} run{r.runCount === 1 ? '' : 's'}
                          {r.lastRunAt ? ` · last ${new Date(r.lastRunAt).toLocaleDateString()}` : ''}
                        </span>
                      </div>
                      {r.description && (
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {r.description}
                        </p>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleToggleAutoHeal(r)}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                          r.autoHealOnDrift
                            ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                            : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                        }`}
                        title="Invoke AI self-healing only when Pandera/Polars detects schema drift"
                      >
                        <Sparkles className="h-3 w-3" />
                        <span>Auto-Heal: {r.autoHealOnDrift ? 'ON' : 'OFF'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setExpandedCodeId(codeOpen ? null : r.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        <Code2 className="h-3.5 w-3.5" />
                        <span>{codeOpen ? 'Hide Code' : 'Script'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setRunningRecipe(r);
                          setRunTarget(datasets.length > 0 ? 'dataset' : 'file');
                          setRunDatasetId(datasets[0]?.id ?? '');
                          setRunFiles([]);
                          setRunOutName('');
                          setRunError(null);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>Run (0 Tokens)</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleDelete(r)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/50"
                        title="Delete recipe"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  {codeOpen && (
                    <pre className="mt-4 max-h-80 overflow-auto rounded-xl bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-200">
                      {r.scriptCode}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Step Recipe Builder Modal */}
      {builderOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4 dark:border-slate-800">
              <div>
                <h2 className="text-base font-semibold">Build Deterministic Step Recipe</h2>
                <p className="text-xs text-slate-500">
                  Compiles directly to a verified Polars + Pandera script requiring 0 LLM tokens.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBuilderOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-6">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold">Recipe Name</label>
                  <input
                    type="text"
                    value={builderName}
                    onChange={(e) => setBuilderName(e.target.value)}
                    placeholder="e.g. Standard Orders Cleanse"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold">Description (optional)</label>
                  <input
                    type="text"
                    value={builderDesc}
                    onChange={(e) => setBuilderDesc(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>

              <label className="flex cursor-pointer items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs dark:border-slate-800 dark:bg-slate-950">
                <span className="font-medium">
                  Auto-Heal on Schema Drift (invoke AI only if Pandera/Polars fails)
                </span>
                <input
                  type="checkbox"
                  checked={builderAutoHeal}
                  onChange={(e) => setBuilderAutoHeal(e.target.checked)}
                />
              </label>

              {/* Step list */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                    Pipeline Steps ({steps.length})
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {(
                      [
                        ['trim_whitespace', '+ Trim'],
                        ['rename', '+ Rename'],
                        ['regex_replace', '+ Regex'],
                        ['cast', '+ Cast'],
                        ['filter', '+ Filter'],
                        ['deduplicate', '+ Dedup'],
                        ['calculated_col', '+ Calc Col'],
                        ['pandera_rules', '+ Pandera'],
                      ] as Array<[RecipeStep['type'], string]>
                    ).map(([kind, lbl]) => (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => addStep(kind)}
                        className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium hover:border-indigo-400 hover:text-indigo-700 dark:border-slate-700 dark:bg-slate-800"
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                {steps.map((step, idx) => (
                  <div
                    key={idx}
                    className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs dark:border-slate-800 dark:bg-slate-950/50"
                  >
                    <span className="rounded bg-indigo-100 px-2 py-0.5 font-mono text-[10px] font-bold uppercase text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                      {idx + 1}. {step.type}
                    </span>

                    {step.type === 'trim_whitespace' && (
                      <span className="flex-1 text-slate-600 dark:text-slate-300">
                        Trim leading &amp; trailing spaces on all string columns
                      </span>
                    )}

                    {step.type === 'deduplicate' && (
                      <span className="flex-1 text-slate-600 dark:text-slate-300">
                        Remove exact duplicate rows (keep {step.keep ?? 'first'})
                      </span>
                    )}

                    {step.type === 'rename' && (
                      <div className="flex flex-1 gap-1.5">
                        <input
                          type="text"
                          value={Object.keys(step.mapping)[0] ?? ''}
                          onChange={(e) => {
                            const val = Object.values(step.mapping)[0] ?? 'new_col';
                            setSteps((prev) =>
                              prev.map((s, i) =>
                                i === idx ? { type: 'rename', mapping: { [e.target.value]: val } } : s,
                              ),
                            );
                          }}
                          placeholder="From column"
                          className="w-32 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                        <span className="self-center">→</span>
                        <input
                          type="text"
                          value={Object.values(step.mapping)[0] ?? ''}
                          onChange={(e) => {
                            const key = Object.keys(step.mapping)[0] ?? 'old_col';
                            setSteps((prev) =>
                              prev.map((s, i) =>
                                i === idx ? { type: 'rename', mapping: { [key]: e.target.value } } : s,
                              ),
                            );
                          }}
                          placeholder="To column"
                          className="w-32 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                      </div>
                    )}

                    {step.type === 'cast' && (
                      <div className="flex flex-1 gap-1.5">
                        <input
                          type="text"
                          value={step.column}
                          onChange={(e) =>
                            setSteps((prev) =>
                              prev.map((s, i) =>
                                i === idx && s.type === 'cast' ? { ...s, column: e.target.value } : s,
                              ),
                            )
                          }
                          placeholder="Column"
                          className="w-36 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                        <select
                          value={step.dtype}
                          onChange={(e) =>
                            setSteps((prev) =>
                              prev.map((s, i) =>
                                i === idx && s.type === 'cast'
                                  ? { ...s, dtype: e.target.value as RecipeCastType }
                                  : s,
                              ),
                            )
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
                        >
                          <option value="float">float</option>
                          <option value="int">int</option>
                          <option value="string">string</option>
                          <option value="date">date</option>
                          <option value="boolean">boolean</option>
                        </select>
                      </div>
                    )}

                    {step.type === 'regex_replace' && (
                      <div className="flex flex-1 flex-wrap gap-1.5">
                        <input
                          type="text"
                          value={step.column}
                          onChange={(e) =>
                            setSteps((prev) =>
                              prev.map((s, i) =>
                                i === idx && s.type === 'regex_replace'
                                  ? { ...s, column: e.target.value }
                                  : s,
                              ),
                            )
                          }
                          placeholder="Column"
                          className="w-28 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                        <input
                          type="text"
                          value={step.pattern}
                          onChange={(e) =>
                            setSteps((prev) =>
                              prev.map((s, i) =>
                                i === idx && s.type === 'regex_replace'
                                  ? { ...s, pattern: e.target.value }
                                  : s,
                              ),
                            )
                          }
                          placeholder="Regex pattern"
                          className="w-28 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                        <input
                          type="text"
                          value={step.replacement}
                          onChange={(e) =>
                            setSteps((prev) =>
                              prev.map((s, i) =>
                                i === idx && s.type === 'regex_replace'
                                  ? { ...s, replacement: e.target.value }
                                  : s,
                              ),
                            )
                          }
                          placeholder="Replacement"
                          className="w-24 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                      </div>
                    )}

                    {step.type === 'filter' && (
                      <div className="flex flex-1 flex-wrap gap-1.5">
                        <input
                          type="text"
                          value={step.column}
                          onChange={(e) =>
                            setSteps((prev) =>
                              prev.map((s, i) =>
                                i === idx && s.type === 'filter'
                                  ? { ...s, column: e.target.value }
                                  : s,
                              ),
                            )
                          }
                          placeholder="Column"
                          className="w-28 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                        <select
                          value={step.operator}
                          onChange={(e) =>
                            setSteps((prev) =>
                              prev.map((s, i) =>
                                i === idx && s.type === 'filter'
                                  ? { ...s, operator: e.target.value as RecipeFilterOperator }
                                  : s,
                              ),
                            )
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
                        >
                          <option value="not_null">is not null</option>
                          <option value="eq">=</option>
                          <option value="neq">!=</option>
                          <option value="gt">&gt;</option>
                          <option value="gte">&gt;=</option>
                          <option value="lt">&lt;</option>
                          <option value="lte">&lt;=</option>
                          <option value="contains">contains</option>
                        </select>
                        {step.operator !== 'not_null' && (
                          <input
                            type="text"
                            value={String(step.value ?? '')}
                            onChange={(e) =>
                              setSteps((prev) =>
                                prev.map((s, i) =>
                                  i === idx && s.type === 'filter'
                                    ? {
                                        ...s,
                                        value: Number.isFinite(Number(e.target.value)) && e.target.value !== ''
                                          ? Number(e.target.value)
                                          : e.target.value,
                                      }
                                    : s,
                                ),
                              )
                            }
                            placeholder="Value"
                            className="w-24 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                          />
                        )}
                      </div>
                    )}

                    {step.type === 'calculated_col' && (
                      <div className="flex flex-1 flex-wrap gap-1.5">
                        <input
                          type="text"
                          value={step.name}
                          onChange={(e) =>
                            setSteps((prev) =>
                              prev.map((s, i) =>
                                i === idx && s.type === 'calculated_col'
                                  ? { ...s, name: e.target.value }
                                  : s,
                              ),
                            )
                          }
                          placeholder="New col name"
                          className="w-28 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                        <input
                          type="text"
                          value={step.expression}
                          onChange={(e) =>
                            setSteps((prev) =>
                              prev.map((s, i) =>
                                i === idx && s.type === 'calculated_col'
                                  ? { ...s, expression: e.target.value }
                                  : s,
                              ),
                            )
                          }
                          placeholder="e.g. revenue - cost"
                          className="min-w-[140px] flex-1 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                      </div>
                    )}

                    {step.type === 'pandera_rules' && step.rules[0] && (
                      <div className="flex flex-1 flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={step.rules[0].column}
                          onChange={(e) =>
                            setSteps((prev) =>
                              prev.map((s, i) =>
                                i === idx && s.type === 'pandera_rules'
                                  ? { ...s, rules: [{ ...s.rules[0]!, column: e.target.value }] }
                                  : s,
                              ),
                            )
                          }
                          placeholder="Column"
                          className="w-28 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                        />
                        <label className="flex items-center gap-1 text-[11px]">
                          <input
                            type="checkbox"
                            checked={step.rules[0].nullable === false}
                            onChange={(e) =>
                              setSteps((prev) =>
                                prev.map((s, i) =>
                                  i === idx && s.type === 'pandera_rules'
                                    ? {
                                        ...s,
                                        rules: [{ ...s.rules[0]!, nullable: !e.target.checked }],
                                      }
                                    : s,
                                ),
                              )
                            }
                          />
                          <span>Non-null</span>
                        </label>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={() => setSteps((prev) => prev.filter((_, i) => i !== idx))}
                      className="rounded p-1 text-slate-400 hover:text-rose-500"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-200 px-6 py-4 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setBuilderOpen(false)}
                className="rounded-lg px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={savingRecipe || !builderName.trim() || steps.length === 0}
                onClick={() => void handleCreateStepRecipe()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {savingRecipe && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Compile &amp; Save Recipe</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Run Recipe Modal */}
      {runningRecipe && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold">Run Recipe: {runningRecipe.name}</h2>
                <p className="text-xs text-slate-500">
                  v{runningRecipe.version} · 0 LLM tokens
                  {runningRecipe.autoHealOnDrift ? ' (Auto-Heal enabled on drift)' : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setRunningRecipe(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs font-semibold dark:border-slate-800 dark:bg-slate-950">
                <button
                  type="button"
                  onClick={() => setRunTarget('dataset')}
                  className={`flex items-center justify-center gap-1 rounded-lg py-1.5 ${
                    runTarget === 'dataset'
                      ? 'bg-white text-indigo-700 shadow-xs dark:bg-slate-800 dark:text-indigo-300'
                      : 'text-slate-500'
                  }`}
                >
                  <Database className="h-3.5 w-3.5" />
                  <span>Workspace Dataset</span>
                </button>
                <button
                  type="button"
                  onClick={() => setRunTarget('file')}
                  className={`flex items-center justify-center gap-1 rounded-lg py-1.5 ${
                    runTarget === 'file'
                      ? 'bg-white text-indigo-700 shadow-xs dark:bg-slate-800 dark:text-indigo-300'
                      : 'text-slate-500'
                  }`}
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>Upload File(s)</span>
                </button>
              </div>

              {runTarget === 'dataset' ? (
                <div>
                  <label className="mb-1 block text-xs font-medium">Source Dataset</label>
                  <select
                    value={runDatasetId}
                    onChange={(e) => setRunDatasetId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  >
                    {datasets.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.rowCount.toLocaleString()} rows)
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="mb-1 block text-xs font-medium">Raw Input Files</label>
                  <input
                    type="file"
                    multiple
                    accept=".csv,.tsv,.parquet,.json,.ndjson,.jsonl,.xlsx"
                    onChange={(e) => setRunFiles(Array.from(e.target.files ?? []))}
                    className="w-full text-xs"
                  />
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-medium">Output Dataset Name (optional)</label>
                <input
                  type="text"
                  value={runOutName}
                  onChange={(e) => setRunOutName(e.target.value)}
                  placeholder="Defaults to source + recipe name"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              {runError && (
                <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{runError}</span>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRunningRecipe(null)}
                  className="rounded-lg px-3.5 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    executing ||
                    (runTarget === 'dataset' ? !runDatasetId : runFiles.length === 0)
                  }
                  onClick={() => void handleExecuteRecipe()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {executing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>Execute Recipe</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
