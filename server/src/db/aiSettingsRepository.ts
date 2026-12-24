import type {
  AiMode,
  AiProviderId,
  AiSettingsPublic,
  AiSettingsUpdateInput,
} from '@prism/shared';
import type { AppDatabase } from '../db/database.js';
import { decryptString, encryptString, maskApiKey } from '../utils/crypto.js';

const SINGLETON_ID = 'default';
const KEY_VAULT_PREFIX = 'prism_kv1:';

/**
 * Storage slot key inside the encrypted vault.
 * Keeps `custom_openai` keys isolated between Cloud (e.g. OpenRouter) and Local (e.g. vLLM)
 * so a cloud API key can never leak to a local server.
 */
function vaultSlot(provider: AiProviderId, mode: AiMode): string {
  if (provider === 'custom_openai' && mode === 'local') {
    return 'local:custom_openai';
  }
  return provider;
}

interface RawAiSettingsRow {
  id: string;
  mode: AiMode;
  provider: AiProviderId;
  model: string;
  base_url: string | null;
  api_key_encrypted: string | null;
  privacy_mode_schema_only: number;
  max_retries: number;
  max_row_drop_pct: number;
  fallback_enabled?: number | null;
  fallback_mode?: AiMode | null;
  fallback_provider?: AiProviderId | null;
  fallback_model?: string | null;
  fallback_base_url?: string | null;
  max_tokens_per_job?: number | null;
  updated_at: string;
}

export interface ResolvedAiFallbackConfig {
  mode: AiMode;
  provider: AiProviderId;
  model: string;
  base_url: string | null;
  api_key: string | null;
}

export interface ResolvedAiSettings {
  mode: AiMode;
  provider: AiProviderId;
  model: string;
  base_url: string | null;
  api_key: string | null;
  provider_keys: Record<string, string>;
  api_key_encrypted: string | null;
  privacy_mode_schema_only: boolean;
  max_retries: number;
  max_row_drop_pct: number;
  fallback_enabled: boolean;
  fallback_mode: AiMode | null;
  fallback_provider: AiProviderId | null;
  fallback_model: string | null;
  fallback_base_url: string | null;
  fallback: ResolvedAiFallbackConfig | null;
  max_tokens_per_job: number | null;
  updated_at: string;
}

function defaultRawRow(): RawAiSettingsRow {
  return {
    id: SINGLETON_ID,
    mode: 'local',
    provider: 'ollama',
    model: 'qwen2.5-coder:7b',
    base_url: 'http://localhost:11434',
    api_key_encrypted: null,
    privacy_mode_schema_only: 0,
    max_retries: 3,
    max_row_drop_pct: 20.0,
    fallback_enabled: 0,
    fallback_mode: null,
    fallback_provider: null,
    fallback_model: null,
    fallback_base_url: null,
    max_tokens_per_job: null,
    updated_at: new Date().toISOString(),
  };
}

export class AiSettingsRepository {
  constructor(private readonly appDb: AppDatabase) {}

  private getRow(): RawAiSettingsRow {
    const row = this.appDb.db
      .prepare('SELECT * FROM ai_settings WHERE id = ?')
      .get(SINGLETON_ID) as unknown as RawAiSettingsRow | undefined;
    return row ?? defaultRawRow();
  }

  private decryptKeyVault(
    encoded: string | null,
    fallbackProvider: AiProviderId,
    fallbackMode: AiMode,
  ): Record<string, string> {
    const plain = decryptString(encoded, this.appDb.dataDir);
    if (!plain) return {};
    if (plain.startsWith(KEY_VAULT_PREFIX)) {
      try {
        const parsed = JSON.parse(plain.slice(KEY_VAULT_PREFIX.length)) as Record<string, unknown>;
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === 'string' && v.trim().length > 0) {
            out[k] = v.trim();
          }
        }
        return out;
      } catch {
        return {};
      }
    }
    // Backwards compatibility with legacy single-key format
    return plain.trim().length > 0 ? { [vaultSlot(fallbackProvider, fallbackMode)]: plain.trim() } : {};
  }

  private encryptKeyVault(vault: Record<string, string>): string | null {
    const cleaned: Record<string, string> = {};
    for (const [k, v] of Object.entries(vault)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        cleaned[k] = v.trim();
      }
    }
    if (Object.keys(cleaned).length === 0) return null;
    return encryptString(`${KEY_VAULT_PREFIX}${JSON.stringify(cleaned)}`, this.appDb.dataDir);
  }

  public getResolvedSettings(): ResolvedAiSettings {
    const row = this.getRow();
    const vault = this.decryptKeyVault(row.api_key_encrypted, row.provider, row.mode);
    const activeKey = vault[vaultSlot(row.provider, row.mode)] ?? null;
    const fallbackEnabled = Boolean(row.fallback_enabled);
    const fallbackMode = row.fallback_mode ?? null;
    const fallbackProvider = row.fallback_provider ?? null;
    const fallbackModel = row.fallback_model?.trim() ? row.fallback_model.trim() : null;
    const fallbackBaseUrl = row.fallback_base_url?.trim() ? row.fallback_base_url.trim() : null;

    const fallback: ResolvedAiFallbackConfig | null =
      fallbackEnabled && fallbackMode && fallbackProvider && fallbackModel
        ? {
            mode: fallbackMode,
            provider: fallbackProvider,
            model: fallbackModel,
            base_url: fallbackBaseUrl,
            api_key: vault[vaultSlot(fallbackProvider, fallbackMode)] ?? null,
          }
        : null;

    return {
      mode: row.mode,
      provider: row.provider,
      model: row.model,
      base_url: row.base_url,
      api_key: activeKey,
      provider_keys: vault,
      api_key_encrypted: row.api_key_encrypted,
      privacy_mode_schema_only: Boolean(row.privacy_mode_schema_only),
      max_retries: Number(row.max_retries),
      max_row_drop_pct: Number(row.max_row_drop_pct),
      fallback_enabled: fallbackEnabled,
      fallback_mode: fallbackMode,
      fallback_provider: fallbackProvider,
      fallback_model: fallbackModel,
      fallback_base_url: fallbackBaseUrl,
      fallback,
      max_tokens_per_job:
        row.max_tokens_per_job !== null && row.max_tokens_per_job !== undefined
          ? Number(row.max_tokens_per_job)
          : null,
      updated_at: row.updated_at,
    };
  }

  public getKeyForProvider(provider: AiProviderId, mode: AiMode = 'cloud'): string | null {
    const resolved = this.getResolvedSettings();
    return resolved.provider_keys[vaultSlot(provider, mode)] ?? null;
  }

  public getPublicSettings(): AiSettingsPublic {
    const resolved = this.getResolvedSettings();
    const providerKeysMasked: Partial<Record<AiProviderId, string>> = {};
    for (const [slot, key] of Object.entries(resolved.provider_keys)) {
      // Only expose cloud-scoped slots in provider_keys_masked keyed by AiProviderId;
      // local:custom_openai is surfaced via api_key_masked when local custom_openai is active
      if (slot.startsWith('local:')) continue;
      const masked = maskApiKey(key);
      if (masked) providerKeysMasked[slot as AiProviderId] = masked;
    }

    const activeMasked = maskApiKey(resolved.api_key);
    return {
      mode: resolved.mode,
      provider: resolved.provider,
      model: resolved.model,
      base_url: resolved.base_url,
      has_api_key: Boolean(activeMasked),
      api_key_masked: activeMasked,
      provider_keys_masked: providerKeysMasked,
      privacy_mode_schema_only: resolved.privacy_mode_schema_only,
      max_retries: resolved.max_retries,
      max_row_drop_pct: resolved.max_row_drop_pct,
      fallback_enabled: resolved.fallback_enabled,
      fallback_mode: resolved.fallback_mode,
      fallback_provider: resolved.fallback_provider,
      fallback_model: resolved.fallback_model,
      fallback_base_url: resolved.fallback_base_url,
      max_tokens_per_job: resolved.max_tokens_per_job,
      updated_at: resolved.updated_at,
    };
  }

  public saveSettings(input: AiSettingsUpdateInput): AiSettingsPublic {
    const existing = this.getRow();
    const now = new Date().toISOString();
    const vault = this.decryptKeyVault(existing.api_key_encrypted, existing.provider, existing.mode);
    const slot = vaultSlot(input.provider, input.mode);

    if (input.clear_api_key) {
      delete vault[slot];
    } else if (typeof input.api_key === 'string' && input.api_key.trim().length > 0) {
      vault[slot] = input.api_key.trim();
    }

    const nextFallbackEnabled =
      input.fallback_enabled !== undefined
        ? input.fallback_enabled
        : Boolean(existing.fallback_enabled);
    const nextFallbackMode =
      input.fallback_mode !== undefined ? input.fallback_mode : (existing.fallback_mode ?? null);
    const nextFallbackProvider =
      input.fallback_provider !== undefined
        ? input.fallback_provider
        : (existing.fallback_provider ?? null);
    const nextFallbackModel =
      input.fallback_model !== undefined
        ? (input.fallback_model?.trim() || null)
        : (existing.fallback_model ?? null);
    const nextFallbackBaseUrl =
      input.fallback_base_url !== undefined
        ? (input.fallback_base_url?.trim() || null)
        : (existing.fallback_base_url ?? null);
    const nextMaxTokensPerJob =
      input.max_tokens_per_job !== undefined
        ? input.max_tokens_per_job
        : (existing.max_tokens_per_job ?? null);

    if (
      nextFallbackProvider &&
      nextFallbackMode &&
      typeof input.fallback_api_key === 'string' &&
      input.fallback_api_key.trim().length > 0
    ) {
      vault[vaultSlot(nextFallbackProvider, nextFallbackMode)] = input.fallback_api_key.trim();
    }

    const nextEncryptedKey = this.encryptKeyVault(vault);
    const baseUrl =
      typeof input.base_url === 'string' && input.base_url.trim().length > 0
        ? input.base_url.trim()
        : null;

    this.appDb.db
      .prepare(
        `INSERT INTO ai_settings (
          id, mode, provider, model, base_url, api_key_encrypted,
          privacy_mode_schema_only, max_retries, max_row_drop_pct,
          fallback_enabled, fallback_mode, fallback_provider, fallback_model,
          fallback_base_url, max_tokens_per_job, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          mode = excluded.mode,
          provider = excluded.provider,
          model = excluded.model,
          base_url = excluded.base_url,
          api_key_encrypted = excluded.api_key_encrypted,
          privacy_mode_schema_only = excluded.privacy_mode_schema_only,
          max_retries = excluded.max_retries,
          max_row_drop_pct = excluded.max_row_drop_pct,
          fallback_enabled = excluded.fallback_enabled,
          fallback_mode = excluded.fallback_mode,
          fallback_provider = excluded.fallback_provider,
          fallback_model = excluded.fallback_model,
          fallback_base_url = excluded.fallback_base_url,
          max_tokens_per_job = excluded.max_tokens_per_job,
          updated_at = excluded.updated_at`,
      )
      .run(
        SINGLETON_ID,
        input.mode,
        input.provider,
        input.model.trim(),
        baseUrl,
        nextEncryptedKey,
        input.privacy_mode_schema_only ? 1 : 0,
        input.max_retries,
        input.max_row_drop_pct,
        nextFallbackEnabled ? 1 : 0,
        nextFallbackMode,
        nextFallbackProvider,
        nextFallbackModel,
        nextFallbackBaseUrl,
        nextMaxTokensPerJob,
        now,
      );

    return this.getPublicSettings();
  }
}
