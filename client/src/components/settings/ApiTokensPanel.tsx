import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  KeyRound,
  Loader2,
  Plus,
  Shield,
  Terminal,
  Trash2,
} from 'lucide-react';
import type { ApiTokenPublic, ApiTokenScope } from '@prism/shared';
import { api } from '../../api/client';

const ALL_SCOPES: Array<{ id: ApiTokenScope; label: string; desc: string }> = [
  { id: 'read', label: 'read', desc: 'List datasets, execute queries & export files' },
  { id: 'write', label: 'write', desc: 'Push/append data via POST /api/v1/datasets/:id/push' },
  { id: 'curate', label: 'curate', desc: 'Run 0-token Recipes & AI Curation jobs' },
  { id: 'admin', label: 'admin', desc: 'Full programmatic access across all v1 endpoints' },
];

export function ApiTokensPanel({ onNotify }: { onNotify: (msg: string) => void }) {
  const [tokens, setTokens] = useState<ApiTokenPublic[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<ApiTokenScope[]>(['read', 'write']);
  const [expiresInDays, setExpiresInDays] = useState('');
  const [creating, setCreating] = useState(false);

  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function refresh() {
    setLoading(true);
    try {
      setTokens(await api.listApiTokens());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load API tokens.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  function toggleScope(scope: ApiTokenScope) {
    setScopes((prev) =>
      prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope],
    );
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || scopes.length === 0) return;
    setCreating(true);
    setError(null);
    try {
      const created = await api.createApiToken({
        name: name.trim(),
        scopes,
        expiresInDays: expiresInDays.trim() ? Number(expiresInDays) : null,
      });
      setRevealedToken(created.rawToken);
      setName('');
      setExpiresInDays('');
      setTokens((prev) => [created.token, ...prev]);
      onNotify(`Created API token "${created.token.name}"`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create token.');
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(id: string) {
    await api.revokeApiToken(id);
    await refresh();
    onNotify('Revoked API token');
  }

  async function handleDelete(id: string) {
    await api.deleteApiToken(id);
    setTokens((prev) => prev.filter((t) => t.id !== id));
    onNotify('Deleted API token');
  }

  async function handleCopyToken() {
    if (!revealedToken) return;
    await navigator.clipboard.writeText(revealedToken);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
    onNotify('Copied Personal API Token');
  }

  return (
    <div className="space-y-5">
      {error && (
        <div className="flex items-start gap-2 rounded-2xl border border-rose-300 bg-rose-50 p-3.5 text-xs text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {revealedToken && (
        <div className="rounded-2xl border border-emerald-300 bg-emerald-50/80 p-5 dark:border-emerald-800 dark:bg-emerald-950/30">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-emerald-800 dark:text-emerald-300">
              <KeyRound className="h-4 w-4" />
              <span>Copy your Personal API Token now — it will never be shown again!</span>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyToken()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied ? 'Copied' : 'Copy Token'}</span>
            </button>
          </div>
          <pre className="mt-2.5 overflow-auto rounded-xl bg-slate-950 p-3 font-mono text-xs text-emerald-300">
            {revealedToken}
          </pre>
          <p className="mt-2 text-[11px] text-emerald-800/80 dark:text-emerald-300/80">
            Use with <code className="font-mono">prism-cli</code> (
            <code className="font-mono">PRISM_TOKEN=...</code>) or HTTP header{' '}
            <code className="font-mono">Authorization: Bearer &lt;token&gt;</code>. Only the
            SHA-256 hash is stored locally.
          </p>
        </div>
      )}

      {/* Create Form */}
      <form
        onSubmit={(e) => void handleCreate(e)}
        className="prism-card space-y-4 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex items-center gap-2">
          <Shield className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Generate Personal API Token (Push API v1 &amp; prism-cli)
          </h2>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
              Token Name
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. GitHub Actions Nightly Push"
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
              Expires In Days (optional)
            </label>
            <input
              type="number"
              min={1}
              max={3650}
              value={expiresInDays}
              onChange={(e) => setExpiresInDays(e.target.value)}
              placeholder="Never"
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
            />
          </div>
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          {ALL_SCOPES.map((s) => (
            <label
              key={s.id}
              className="flex cursor-pointer items-start gap-2 rounded-xl border border-slate-200 p-2.5 text-xs hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40"
            >
              <input
                type="checkbox"
                checked={scopes.includes(s.id)}
                onChange={() => toggleScope(s.id)}
                className="mt-0.5"
              />
              <div>
                <div className="font-mono font-semibold text-slate-900 dark:text-white">
                  {s.label}
                </div>
                <div className="text-[11px] text-slate-500">{s.desc}</div>
              </div>
            </label>
          ))}
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={creating || !name.trim() || scopes.length === 0}
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
          >
            {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
            <span>Generate Token</span>
          </button>
        </div>
      </form>

      {/* Active Tokens */}
      <section className="prism-card overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-200 px-5 py-3 text-xs font-semibold text-slate-700 dark:border-slate-800 dark:text-slate-200">
          Issued API Tokens ({tokens.length})
        </div>
        {loading ? (
          <div className="flex items-center justify-center py-8 text-xs text-slate-500">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            Loading tokens...
          </div>
        ) : tokens.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">
            No API tokens created yet. Generate one above to use Push API v1 or{' '}
            <code className="font-mono">prism-cli</code>.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {tokens.map((t) => (
              <div
                key={t.id}
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-xs"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">{t.name}</span>
                    <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {t.tokenPrefix}
                    </code>
                    {t.revokedAt && (
                      <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                        Revoked
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                    <span>Scopes: {t.scopes.join(', ')}</span>
                    <span>· Created {new Date(t.createdAt).toLocaleDateString()}</span>
                    {t.lastUsedAt && (
                      <span>· Last used {new Date(t.lastUsedAt).toLocaleString()}</span>
                    )}
                    {t.expiresAt && (
                      <span>· Expires {new Date(t.expiresAt).toLocaleDateString()}</span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {!t.revokedAt && (
                    <button
                      type="button"
                      onClick={() => void handleRevoke(t.id)}
                      className="rounded-lg border border-amber-300 px-2.5 py-1 text-[11px] font-semibold text-amber-700 hover:bg-amber-50 dark:border-amber-800 dark:text-amber-300 dark:hover:bg-amber-950/40"
                    >
                      Revoke
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleDelete(t.id)}
                    className="rounded-lg p-1.5 text-slate-400 hover:text-rose-600"
                    title="Delete token"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Quick CLI Reference */}
      <section className="prism-card rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
          <Terminal className="h-4 w-4 text-indigo-500" />
          <span>Push API v1 &amp; prism-cli Quick Reference</span>
        </div>
        <pre className="overflow-auto rounded-xl bg-slate-950 p-3.5 font-mono text-[11px] text-slate-200">
{`export PRISM_URL="http://localhost:4000"
export PRISM_TOKEN="prism_pk_..."

prism push <datasetId> ./daily_sales.csv --mode append
prism recipe run <recipeId> --file ./raw_orders.csv
prism curate ./messy_orders.csv ./customers.json --privacy
prism query <datasetId> --type bar --x region --y revenue --agg sum
prism export <datasetId> --format parquet --out ./snapshot.parquet`}
        </pre>
      </section>
    </div>
  );
}
