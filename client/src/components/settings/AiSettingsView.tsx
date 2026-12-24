import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Cloud,
  Cpu,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  PlugZap,
  RefreshCw,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  AiMode,
  AiProviderId,
  AiProviderPreset,
  AiSettingsPublic,
  AiTestConnectionResult,
  AiUsageSummary,
  LocalModelInfo,
} from '@prism/shared';
import { api } from '../../api/client';

interface AiSettingsViewProps {
  embedded?: boolean;
  onSettingsUpdated: (settings: AiSettingsPublic) => void;
  onNotify: (message: string) => void;
}

function formatBytesGb(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  const gb = bytes / (1024 ** 3);
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${(bytes / (1024 ** 2)).toFixed(0)} MB`;
}

function normalizeUserBaseUrl(raw: string, mode: AiMode): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (mode === 'local' && !/^https?:\/\//i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  return trimmed;
}

export function AiSettingsView({
  embedded = false,
  onSettingsUpdated,
  onNotify,
}: AiSettingsViewProps) {
  const [loading, setLoading] = useState(true);
  const [presets, setPresets] = useState<AiProviderPreset[]>([]);
  const [stored, setStored] = useState<AiSettingsPublic | null>(null);

  // Editable form state
  const [mode, setMode] = useState<AiMode>('local');
  const [provider, setProvider] = useState<AiProviderId>('ollama');
  const [model, setModel] = useState('qwen2.5-coder:7b');
  const [customModelMode, setCustomModelMode] = useState(false);
  const [baseUrl, setBaseUrl] = useState('http://localhost:11434');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [privacyMode, setPrivacyMode] = useState(false);
  const [maxRetries, setMaxRetries] = useState(3);
  const [maxRowDropPct, setMaxRowDropPct] = useState(20);

  // Fallback & token cap state
  const [fallbackEnabled, setFallbackEnabled] = useState(false);
  const [fallbackMode, setFallbackMode] = useState<AiMode>('local');
  const [fallbackProvider, setFallbackProvider] = useState<AiProviderId>('ollama');
  const [fallbackModel, setFallbackModel] = useState('qwen2.5-coder:7b');
  const [fallbackBaseUrl, setFallbackBaseUrl] = useState('http://localhost:11434');
  const [fallbackApiKeyInput, setFallbackApiKeyInput] = useState('');
  const [maxTokensPerJob, setMaxTokensPerJob] = useState('');
  const [testingFallback, setTestingFallback] = useState(false);
  const [fallbackTestResult, setFallbackTestResult] = useState<AiTestConnectionResult | null>(null);

  // Usage telemetry state
  const [usage, setUsage] = useState<AiUsageSummary | null>(null);
  const [loadingUsage, setLoadingUsage] = useState(false);

  // Local discovery & Test Connection state
  const [localModels, setLocalModels] = useState<LocalModelInfo[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [localFetchError, setLocalFetchError] = useState<string | null>(null);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AiTestConnectionResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function loadUsage() {
    setLoadingUsage(true);
    try {
      const summary = await api.getAiUsage(30);
      setUsage(summary);
    } catch {
      // ignore non-fatal telemetry load error
    } finally {
      setLoadingUsage(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([api.getAiSettings(), api.getAiUsage(30).catch(() => null)])
      .then(([res, usageRes]) => {
        if (cancelled) return;
        setPresets(res.presets);
        setStored(res.settings);
        setMode(res.settings.mode);
        setProvider(res.settings.provider);
        setModel(res.settings.model);
        setBaseUrl(res.settings.base_url ?? '');
        setPrivacyMode(res.settings.privacy_mode_schema_only);
        setMaxRetries(res.settings.max_retries);
        setMaxRowDropPct(res.settings.max_row_drop_pct);

        setFallbackEnabled(Boolean(res.settings.fallback_enabled));
        setFallbackMode(res.settings.fallback_mode ?? 'local');
        setFallbackProvider(res.settings.fallback_provider ?? 'ollama');
        setFallbackModel(res.settings.fallback_model ?? 'qwen2.5-coder:7b');
        setFallbackBaseUrl(res.settings.fallback_base_url ?? 'http://localhost:11434');
        setMaxTokensPerJob(
          res.settings.max_tokens_per_job ? String(res.settings.max_tokens_per_job) : '',
        );

        if (usageRes) setUsage(usageRes);

        const match = res.presets.find(
          (p) => p.id === res.settings.provider && p.mode === res.settings.mode,
        );
        if (match && !match.suggestedModels.includes(res.settings.model)) {
          setCustomModelMode(true);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load AI settings.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const modePresets = useMemo(
    () => presets.filter((p) => p.mode === mode),
    [presets, mode],
  );

  const activePreset = useMemo(
    () => modePresets.find((p) => p.id === provider) ?? modePresets[0] ?? null,
    [modePresets, provider],
  );

  const fallbackModePresets = useMemo(
    () => presets.filter((p) => p.mode === fallbackMode),
    [presets, fallbackMode],
  );

  function handleModeSwitch(nextMode: AiMode) {
    if (nextMode === mode) return;
    setMode(nextMode);
    setApiKeyInput('');
    setShowKey(false);
    setTestResult(null);
    setLocalFetchError(null);
    setLocalModels([]);
    const first = presets.find((p) => p.mode === nextMode);
    if (first) {
      setProvider(first.id);
      setModel(first.defaultModel);
      setBaseUrl(first.defaultBaseUrl ?? '');
      setCustomModelMode(false);
    }
  }

  function handleSelectProvider(preset: AiProviderPreset) {
    setProvider(preset.id);
    setModel(preset.defaultModel);
    setBaseUrl(preset.defaultBaseUrl ?? '');
    setApiKeyInput('');
    setShowKey(false);
    setCustomModelMode(false);
    setTestResult(null);
    setLocalFetchError(null);
    setLocalModels([]);
  }

  async function handleFetchLocalModels() {
    if (mode !== 'local') return;
    const localProv =
      provider === 'ollama' || provider === 'lmstudio' || provider === 'custom_openai'
        ? provider
        : 'ollama';
    const normalizedBase = normalizeUserBaseUrl(baseUrl, mode);
    if (normalizedBase && normalizedBase !== baseUrl) {
      setBaseUrl(normalizedBase);
    }
    setFetchingModels(true);
    setLocalFetchError(null);
    try {
      const res = await api.fetchLocalModels({
        provider: localProv,
        base_url: normalizedBase || undefined,
        api_key: localProv === 'custom_openai' && apiKeyInput.trim() ? apiKeyInput.trim() : undefined,
      });
      if (res.base_url) {
        setBaseUrl(res.base_url);
      }
      setLocalModels(res.models);
      if (res.models.length === 0) {
        setLocalFetchError(
          localProv === 'ollama'
            ? 'Connected to Ollama, but no models are pulled yet. Run e.g. "ollama pull qwen2.5-coder:7b".'
            : localProv === 'lmstudio'
              ? 'Connected to LM Studio, but no chat/coding model is loaded yet. Load a model in LM Studio first.'
              : 'Connected to the local server, but it reported 0 loaded models.',
        );
      } else {
        if (!res.models.some((m) => m.id === model)) {
          setModel(res.models[0]!.id);
          setCustomModelMode(false);
        }
        onNotify(`Discovered ${res.models.length} local model${res.models.length > 1 ? 's' : ''}`);
      }
    } catch (err) {
      setLocalModels([]);
      setLocalFetchError(err instanceof Error ? err.message : 'Could not fetch local models.');
    } finally {
      setFetchingModels(false);
    }
  }

  async function handleTestConnection() {
    setTesting(true);
    setTestResult(null);
    setError(null);
    const normalizedBase = normalizeUserBaseUrl(baseUrl, mode);
    if (normalizedBase && normalizedBase !== baseUrl) {
      setBaseUrl(normalizedBase);
    }
    try {
      const res = await api.testAiConnection({
        mode,
        provider,
        model: model.trim(),
        base_url: normalizedBase,
        api_key: apiKeyInput.trim() || undefined,
      });
      setTestResult(res);
      void loadUsage();
    } catch (err) {
      setTestResult({
        ok: false,
        provider,
        model,
        latency_ms: 0,
        error: err instanceof Error ? err.message : 'Test connection failed.',
      });
    } finally {
      setTesting(false);
    }
  }

  async function handleTestFallback() {
    setTestingFallback(true);
    setFallbackTestResult(null);
    const normalizedFbBase = normalizeUserBaseUrl(fallbackBaseUrl, fallbackMode);
    if (normalizedFbBase && normalizedFbBase !== fallbackBaseUrl) {
      setFallbackBaseUrl(normalizedFbBase);
    }
    try {
      const res = await api.testAiConnection({
        mode: fallbackMode,
        provider: fallbackProvider,
        model: fallbackModel.trim(),
        base_url: normalizedFbBase,
        api_key: fallbackApiKeyInput.trim() || undefined,
      });
      setFallbackTestResult(res);
      void loadUsage();
    } catch (err) {
      setFallbackTestResult({
        ok: false,
        provider: fallbackProvider,
        model: fallbackModel,
        latency_ms: 0,
        error: err instanceof Error ? err.message : 'Fallback test failed.',
      });
    } finally {
      setTestingFallback(false);
    }
  }

  async function handleClearUsage() {
    try {
      await api.clearAiUsage();
      await loadUsage();
      onNotify('Cleared AI usage telemetry log');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear usage logs.');
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!model.trim()) {
      setError('Please enter or select a model ID.');
      return;
    }
    const normalizedBase = normalizeUserBaseUrl(baseUrl, mode);
    if (normalizedBase && normalizedBase !== baseUrl) {
      setBaseUrl(normalizedBase);
    }
    const normalizedFbBase = fallbackEnabled
      ? normalizeUserBaseUrl(fallbackBaseUrl, fallbackMode)
      : null;
    const parsedMaxTok = maxTokensPerJob.trim() ? Number(maxTokensPerJob.trim()) : null;
    setSaving(true);
    setError(null);
    try {
      const res = await api.updateAiSettings({
        mode,
        provider,
        model: model.trim(),
        base_url: normalizedBase,
        api_key: apiKeyInput.trim() ? apiKeyInput.trim() : undefined,
        privacy_mode_schema_only: privacyMode,
        max_retries: maxRetries,
        max_row_drop_pct: maxRowDropPct,
        fallback_enabled: fallbackEnabled,
        fallback_mode: fallbackEnabled ? fallbackMode : null,
        fallback_provider: fallbackEnabled ? fallbackProvider : null,
        fallback_model: fallbackEnabled ? fallbackModel.trim() || null : null,
        fallback_base_url: fallbackEnabled ? normalizedFbBase : null,
        fallback_api_key:
          fallbackEnabled && fallbackApiKeyInput.trim() ? fallbackApiKeyInput.trim() : undefined,
        max_tokens_per_job:
          parsedMaxTok && Number.isFinite(parsedMaxTok) ? Math.round(parsedMaxTok) : null,
      });
      setStored(res.settings);
      setApiKeyInput('');
      setFallbackApiKeyInput('');
      onSettingsUpdated(res.settings);
      onNotify(`Saved AI Settings (${res.settings.provider} · ${res.settings.model})`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save AI settings.');
    } finally {
      setSaving(false);
    }
  }

  async function handleClearApiKey() {
    setSaving(true);
    setError(null);
    try {
      const res = await api.updateAiSettings({
        mode,
        provider,
        model: model.trim() || activePreset?.defaultModel || 'qwen2.5-coder:7b',
        base_url: baseUrl.trim() || null,
        clear_api_key: true,
        privacy_mode_schema_only: privacyMode,
        max_retries: maxRetries,
        max_row_drop_pct: maxRowDropPct,
      });
      setStored(res.settings);
      setApiKeyInput('');
      onSettingsUpdated(res.settings);
      onNotify('Cleared stored API key');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear API key.');
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 text-sm text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin text-indigo-600" />
        <span>Loading AI Provider Settings...</span>
      </div>
    );
  }

  const selectableModels =
    mode === 'local' && localModels.length > 0
      ? localModels.map((m) => ({
          id: m.id,
          label: m.size_bytes ? `${m.name} (${formatBytesGb(m.size_bytes)})` : m.name,
        }))
      : (activePreset?.suggestedModels ?? []).map((m) => ({
          id: m,
          label: activePreset?.suggestedModelLabels?.[m] ?? m,
        }));

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* Header (hidden when embedded inside SettingsView tabs) */}
      {!embedded && (
        <header className="shrink-0 border-b border-slate-200 bg-white px-6 py-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                  AI Provider &amp; Curation Settings
                </h1>
                {stored && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950/70 dark:text-indigo-300">
                    <Sparkles className="h-3 w-3" />
                    {stored.mode === 'cloud' ? 'Cloud' : 'Local'} · {stored.provider}
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Configure the planner LLM for automated DuckDB/Polars/Pandera dataset curation. Raw
                datasets never leave your workspace unless sample previews are enabled.
              </p>
            </div>
          </div>
        </header>
      )}

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-6 py-6">
        <form onSubmit={handleSave} className="mx-auto max-w-4xl space-y-5">
          {/* Card 1: Cloud AI vs Local LLM */}
          <section className="prism-card rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  1. Execution Mode &amp; Provider
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Switch seamlessly between Cloud APIs (BYO API key) and private Local LLMs.
                </p>
              </div>

              <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-slate-700 dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => handleModeSwitch('cloud')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                    mode === 'cloud'
                      ? 'bg-white text-indigo-700 shadow-xs dark:bg-slate-900 dark:text-indigo-400'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                  }`}
                >
                  <Cloud className="h-3.5 w-3.5" />
                  <span>Cloud AI</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleModeSwitch('local')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                    mode === 'local'
                      ? 'bg-white text-emerald-700 shadow-xs dark:bg-slate-900 dark:text-emerald-400'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                  }`}
                >
                  <Cpu className="h-3.5 w-3.5" />
                  <span>Local LLM</span>
                </button>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              {modePresets.map((preset) => {
                const selected = preset.id === provider;
                return (
                  <button
                    key={`${preset.mode}-${preset.id}`}
                    type="button"
                    onClick={() => handleSelectProvider(preset)}
                    className={`rounded-2xl border p-4 text-left transition ${
                      selected
                        ? 'border-indigo-500 bg-indigo-50/60 ring-2 ring-indigo-500/15 dark:border-indigo-500 dark:bg-indigo-950/40'
                        : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-950/40 dark:hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-slate-900 dark:text-white">
                        {preset.label}
                      </span>
                      <span
                        className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                          preset.requiresApiKey
                            ? 'bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
                            : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                        }`}
                      >
                        {preset.requiresApiKey ? 'API Key' : 'No Key Needed'}
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                      {preset.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Card 2: Credentials, Endpoint & Model */}
          <section className="prism-card space-y-4 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                2. Connection &amp; Model Configuration
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Planner calls always use deterministic <code className="font-mono">temperature=0</code>.
              </p>
            </div>

            {/* Base URL (always visible for Local & Custom OpenAI; optional override for others) */}
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                {mode === 'local'
                  ? 'Local Server Base URL'
                  : provider === 'custom_openai'
                    ? 'OpenAI-Compatible Base URL'
                    : 'Base URL Override (optional)'}
              </label>
              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  inputMode="url"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  onBlur={() => {
                    const normalized = normalizeUserBaseUrl(baseUrl, mode);
                    if (normalized && normalized !== baseUrl) setBaseUrl(normalized);
                  }}
                  placeholder={activePreset?.defaultBaseUrl ?? 'https://api.example.com/v1'}
                  required={mode === 'local' || provider === 'custom_openai'}
                  className="min-w-[240px] flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
                {mode === 'local' && (
                  <button
                    type="button"
                    onClick={() => void handleFetchLocalModels()}
                    disabled={fetchingModels}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-700 transition hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${fetchingModels ? 'animate-spin' : ''}`} />
                    <span>Fetch Available Local Models</span>
                  </button>
                )}
              </div>
              {localFetchError && (
                <div className="mt-2 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{localFetchError}</span>
                </div>
              )}
            </div>

            {/* Model ID selector + custom override */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Model ID
                  {mode === 'local' && localModels.length > 0 && (
                    <span className="ml-2 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                      {localModels.length} discovered live
                    </span>
                  )}
                </label>
                <button
                  type="button"
                  onClick={() => setCustomModelMode((v) => !v)}
                  className="text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                >
                  {customModelMode ? 'Choose from presets' : 'Enter custom model ID'}
                </button>
              </div>

              {!customModelMode && selectableModels.length > 0 ? (
                <select
                  value={selectableModels.some((m) => m.id === model) ? model : '__custom__'}
                  onChange={(e) => {
                    if (e.target.value === '__custom__') {
                      setCustomModelMode(true);
                    } else {
                      setModel(e.target.value);
                    }
                  }}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                >
                  {selectableModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                  <option value="__custom__">Other (custom model ID)...</option>
                </select>
              ) : (
                <input
                  type="text"
                  required
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="e.g. gemini-4-hydrogen, claude-sonnet-5-5, gpt-6.2-sol, or qwen2.5-coder:7b"
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
              )}
            </div>

            {/* API Key (Cloud mode or optional custom local OpenAI auth e.g. vLLM/LocalAI/LiteLLM) */}
            {(mode === 'cloud' || provider === 'custom_openai') && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300">
                    <KeyRound className="h-3.5 w-3.5 text-indigo-500" />
                    <span>
                      {mode === 'local' ? 'API Key / Bearer Token (optional)' : 'API Key'}
                    </span>
                  </label>

                  {(() => {
                    const maskedForSelected =
                      mode === 'local'
                        ? stored?.mode === 'local' && stored?.provider === provider
                          ? stored.api_key_masked
                          : null
                        : (stored?.provider_keys_masked?.[provider] ??
                          (stored?.mode === 'cloud' && stored?.provider === provider
                            ? stored.api_key_masked
                            : null));
                    if (!maskedForSelected) return null;
                    return (
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                          <CheckCircle2 className="h-3 w-3" />
                          Stored: {maskedForSelected}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleClearApiKey()}
                          disabled={saving}
                          className="inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11px] font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/50"
                        >
                          <Trash2 className="h-3 w-3" />
                          Clear
                        </button>
                      </div>
                    );
                  })()}
                </div>

                <div className="relative">
                  <input
                    type={showKey ? 'text' : 'password'}
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder={
                      (mode === 'local'
                        ? stored?.mode === 'local' && stored?.provider === provider
                          ? stored.api_key_masked
                          : null
                        : (stored?.provider_keys_masked?.[provider] ??
                          (stored?.mode === 'cloud' && stored?.provider === provider
                            ? stored.api_key_masked
                            : null)))
                        ? 'Leave blank to keep your encrypted API key, or paste a new key to replace it'
                        : mode === 'local'
                          ? 'Optional — only needed if your local server (e.g. vLLM / LiteLLM) requires a Bearer token'
                          : 'Paste your provider API key (encrypted at rest with AES-256-GCM)'
                    }
                    autoComplete="off"
                    className="w-full rounded-xl border border-slate-300 bg-white py-2 pr-10 pl-3 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    title={showKey ? 'Hide key' : 'Show key'}
                  >
                    {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  API keys are encrypted locally using AES-256-GCM, never returned in plaintext to
                  the browser, and never injected into Python scripts or server logs.
                </p>
              </div>
            )}
          </section>

          {/* Card 3: Privacy & Curation Guardrails */}
          <section className="prism-card space-y-5 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                3. Privacy &amp; Verification Guardrails
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Control what metadata the planner LLM sees and how strictly outputs are verified.
              </p>
            </div>

            {/* Schema-Only Privacy Mode */}
            <div className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
              <div className="min-w-[240px] flex-1 space-y-1">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                  <span className="text-sm font-semibold text-slate-900 dark:text-white">
                    Schema-Only Privacy Mode
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                      privacyMode
                        ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300'
                        : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    {privacyMode ? 'Strict (No Samples)' : 'Standard (≤5 Samples)'}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                  When enabled, sample rows and unique categorical string values are omitted from
                  prompts—only column names, inferred types, null percentages, distinct counts, and
                  numeric quantiles are sent to the LLM. Recommended for sensitive data with Cloud
                  AI providers.
                </p>
              </div>

              <label className="relative inline-flex cursor-pointer items-center">
                <input
                  type="checkbox"
                  checked={privacyMode}
                  onChange={(e) => setPrivacyMode(e.target.checked)}
                  className="peer sr-only"
                />
                <div className="h-6 w-11 rounded-full bg-slate-300 transition peer-checked:bg-emerald-600 dark:bg-slate-700" />
                <div className="absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow-xs transition peer-checked:translate-x-5" />
              </label>
            </div>

            {/* Threshold sliders */}
            <div className="grid gap-5 sm:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    Max Self-Healing Retries
                  </span>
                  <span className="tabular-nums rounded-md bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300">
                    {maxRetries} {maxRetries === 1 ? 'attempt' : 'attempts'}
                  </span>
                </div>
                <input
                  type="range"
                  min={1}
                  max={5}
                  step={1}
                  value={maxRetries}
                  onChange={(e) => setMaxRetries(Number(e.target.value))}
                  className="w-full accent-indigo-600"
                />
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  If Polars execution or Pandera validation fails, stderr is fed back to repair the
                  script up to this limit.
                </p>
              </div>

              <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    Max Silent Row-Drop Threshold
                  </span>
                  <span className="tabular-nums rounded-md bg-amber-50 px-2 py-0.5 font-semibold text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                    {maxRowDropPct}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  value={maxRowDropPct}
                  onChange={(e) => setMaxRowDropPct(Number(e.target.value))}
                  className="w-full accent-amber-500"
                />
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  Independent DuckDB verification gate flags or fails jobs that drop more than this
                  percentage of rows without explicit deduplication/null-drop justification.
                </p>
              </div>
            </div>

            {/* Per-job Token Budget Cap */}
            <div className="rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Max Tokens per Job (optional safety cap)
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    Leave blank for unlimited. Stops retry loops early if cumulative prompt +
                    completion tokens exceed this threshold.
                  </p>
                </div>
                <input
                  type="number"
                  min={1000}
                  max={2000000}
                  step={1000}
                  value={maxTokensPerJob}
                  onChange={(e) => setMaxTokensPerJob(e.target.value)}
                  placeholder="Unlimited"
                  className="w-36 rounded-xl border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                />
              </div>
            </div>
          </section>

          {/* Card 4: Automatic Fallback Provider */}
          <section className="prism-card space-y-4 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  4. Automatic Fallback Provider
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  If your primary model hits rate limits (HTTP 429), quota exhaustion, timeouts, or
                  5xx errors, Prism automatically fails over to this secondary provider.
                </p>
              </div>
              <label className="relative inline-flex cursor-pointer items-center">
                <input
                  type="checkbox"
                  checked={fallbackEnabled}
                  onChange={(e) => setFallbackEnabled(e.target.checked)}
                  className="peer sr-only"
                />
                <div className="h-6 w-11 rounded-full bg-slate-300 transition peer-checked:bg-indigo-600 dark:bg-slate-700" />
                <div className="absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow-xs transition peer-checked:translate-x-5" />
              </label>
            </div>

            {fallbackEnabled && (
              <div className="space-y-3 rounded-2xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/50">
                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Fallback Mode
                    </label>
                    <select
                      value={fallbackMode}
                      onChange={(e) => {
                        const nextMode = e.target.value as AiMode;
                        setFallbackMode(nextMode);
                        const first = presets.find((p) => p.mode === nextMode);
                        if (first) {
                          setFallbackProvider(first.id);
                          setFallbackModel(first.defaultModel);
                          setFallbackBaseUrl(first.defaultBaseUrl ?? '');
                        }
                      }}
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    >
                      <option value="local">Local LLM (Recommended)</option>
                      <option value="cloud">Cloud AI</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Fallback Provider
                    </label>
                    <select
                      value={fallbackProvider}
                      onChange={(e) => {
                        const id = e.target.value as AiProviderId;
                        setFallbackProvider(id);
                        const preset = fallbackModePresets.find((p) => p.id === id);
                        if (preset) {
                          setFallbackModel(preset.defaultModel);
                          setFallbackBaseUrl(preset.defaultBaseUrl ?? '');
                        }
                      }}
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    >
                      {fallbackModePresets.map((p) => (
                        <option key={`${p.mode}-${p.id}`} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Fallback Model ID
                    </label>
                    <input
                      type="text"
                      value={fallbackModel}
                      onChange={(e) => setFallbackModel(e.target.value)}
                      placeholder="e.g. qwen2.5-coder:7b"
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Fallback Base URL
                    </label>
                    <input
                      type="text"
                      inputMode="url"
                      value={fallbackBaseUrl}
                      onChange={(e) => setFallbackBaseUrl(e.target.value)}
                      placeholder={
                        fallbackMode === 'local' ? 'http://localhost:11434' : 'Optional override'
                      }
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </div>

                  {(fallbackMode === 'cloud' || fallbackProvider === 'custom_openai') && (
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Fallback API Key{' '}
                        {stored?.provider_keys_masked?.[fallbackProvider] && (
                          <span className="font-mono text-emerald-600 dark:text-emerald-400">
                            (Stored: {stored.provider_keys_masked[fallbackProvider]})
                          </span>
                        )}
                      </label>
                      <input
                        type="password"
                        value={fallbackApiKeyInput}
                        onChange={(e) => setFallbackApiKeyInput(e.target.value)}
                        placeholder="Leave blank to reuse stored key for this provider"
                        autoComplete="off"
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void handleTestFallback()}
                    disabled={testingFallback || !fallbackModel.trim()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    {testingFallback ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <PlugZap className="h-3.5 w-3.5 text-indigo-500" />
                    )}
                    <span>Test Fallback</span>
                  </button>

                  {fallbackTestResult && (
                    <span
                      className={`text-xs font-medium ${
                        fallbackTestResult.ok
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {fallbackTestResult.ok
                        ? `Verified in ${fallbackTestResult.latency_ms} ms`
                        : fallbackTestResult.error}
                    </span>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* Card 5: AI Usage & Cost Telemetry */}
          <section className="prism-card space-y-4 rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    5. AI Usage &amp; Cost Telemetry
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Token volume, latency, failover events, and approximate spend tracked locally.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void loadUsage()}
                  disabled={loadingUsage}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                >
                  <RefreshCw className={`h-3 w-3 ${loadingUsage ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
                {usage && usage.total_calls > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleClearUsage()}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-2.5 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/40"
                  >
                    <Trash2 className="h-3 w-3" />
                    Clear Log
                  </button>
                )}
              </div>
            </div>

            {usage ? (
              <>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                  <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/50">
                    <div className="text-[11px] text-slate-500">Total Calls</div>
                    <div className="mt-0.5 text-base font-bold tabular-nums text-slate-900 dark:text-white">
                      {usage.total_calls.toLocaleString()}
                    </div>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/50">
                    <div className="text-[11px] text-slate-500">Total Tokens</div>
                    <div className="mt-0.5 text-base font-bold tabular-nums text-slate-900 dark:text-white">
                      {usage.total_tokens.toLocaleString()}
                    </div>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/50">
                    <div className="text-[11px] text-slate-500">Failovers</div>
                    <div className="mt-0.5 text-base font-bold tabular-nums text-amber-600 dark:text-amber-400">
                      {usage.fallback_calls.toLocaleString()}
                    </div>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/50">
                    <div className="text-[11px] text-slate-500">Avg Latency</div>
                    <div className="mt-0.5 text-base font-bold tabular-nums text-slate-900 dark:text-white">
                      {usage.avg_latency_ms} ms
                    </div>
                  </div>
                  <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/50">
                    <div className="text-[11px] text-slate-500">Est. Spend</div>
                    <div className="mt-0.5 text-base font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                      ${usage.total_estimated_cost_usd.toFixed(4)}
                    </div>
                  </div>
                </div>

                {usage.recent.length > 0 ? (
                  <div className="max-h-52 overflow-auto rounded-xl border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 bg-slate-50 text-[11px] text-slate-500 dark:bg-slate-950">
                        <tr>
                          <th className="px-3 py-2 font-semibold">Operation</th>
                          <th className="px-3 py-2 font-semibold">Provider / Model</th>
                          <th className="px-3 py-2 text-right font-semibold">Tokens</th>
                          <th className="px-3 py-2 text-right font-semibold">Latency</th>
                          <th className="px-3 py-2 font-semibold">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                        {usage.recent.slice(0, 15).map((row) => (
                          <tr key={row.id}>
                            <td className="px-3 py-1.5 font-mono text-[11px]">
                              {row.operation}
                              {row.used_fallback && (
                                <span className="ml-1.5 rounded bg-amber-100 px-1 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                                  fallback
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-1.5 text-slate-700 dark:text-slate-300">
                              {row.provider} · <span className="font-mono">{row.model}</span>
                            </td>
                            <td className="px-3 py-1.5 text-right tabular-nums">
                              {row.total_tokens.toLocaleString()}
                            </td>
                            <td className="px-3 py-1.5 text-right tabular-nums">
                              {row.latency_ms} ms
                            </td>
                            <td className="px-3 py-1.5">
                              <span
                                className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  row.status === 'success'
                                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                    : 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                                }`}
                              >
                                {row.status}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">
                    No AI calls recorded yet. Run &ldquo;Test Connection&rdquo; or an AI Curation
                    job to populate telemetry.
                  </p>
                )}
              </>
            ) : (
              <p className="text-xs text-slate-500">Telemetry unavailable.</p>
            )}
          </section>

          {/* Test Connection Result Banner */}
          {testResult && (
            <div
              className={`prism-card flex items-start gap-3 rounded-2xl border p-4 text-xs ${
                testResult.ok
                  ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
                  : 'border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
              )}
              <div className="space-y-0.5">
                <div className="font-semibold">
                  {testResult.ok
                    ? `Connection verified in ${testResult.latency_ms} ms (${testResult.provider} · ${testResult.model})`
                    : `Connection failed (${testResult.provider} · ${testResult.model})`}
                </div>
                <div>
                  {testResult.ok
                    ? `Health-check response: "${testResult.reply_preview ?? 'OK'}"`
                    : testResult.error}
                </div>
              </div>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2 rounded-2xl border border-rose-300 bg-rose-50 p-3.5 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Action Bar */}
          <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
            <button
              type="button"
              onClick={() => void handleTestConnection()}
              disabled={testing || !model.trim()}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-800 shadow-2xs transition hover:border-indigo-400 hover:bg-indigo-50/40 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              {testing ? (
                <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
              ) : (
                <PlugZap className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
              )}
              <span>Test Connection</span>
            </button>

            <button
              type="submit"
              disabled={saving || !model.trim()}
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#1f5bf5] to-[#2e78ff] px-5 py-2.5 text-xs font-semibold text-white shadow-sm shadow-indigo-500/20 transition hover:from-[#1746cc] hover:to-[#1f5bf5] disabled:opacity-50"
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              <span>Save AI Settings</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
