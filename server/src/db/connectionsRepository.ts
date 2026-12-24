import crypto from 'node:crypto';
import path from 'node:path';
import type {
  SavedConnectionConfig,
  SavedConnectionCreateInput,
  SavedConnectionKind,
  SavedConnectionPublic,
  SavedConnectionUpdateInput,
  SqlSourceConfig,
  UrlSourceConfig,
} from '@prism/shared';
import type { AppDatabase } from './database.js';
import { decryptJson, encryptJson, maskApiKey, redactSourceConfig } from '../utils/crypto.js';

interface RawSavedConnectionRow {
  id: string;
  name: string;
  kind: SavedConnectionKind;
  description: string | null;
  summary: string;
  config_encrypted: string;
  has_secrets: number;
  created_at: string;
  updated_at: string;
}

export interface StoredSavedConnection extends SavedConnectionPublic {
  decryptedConfig: SavedConnectionConfig;
}

const REDACTED_SENTINEL = '••••••••';

function hasSecretFields(config: SavedConnectionConfig): boolean {
  if (config.password?.trim()) return true;
  if (config.bearerToken?.trim()) return true;
  if (config.apiKeyValue?.trim()) return true;
  if (config.basicPassword?.trim()) return true;
  if (config.connectionString?.trim()) {
    try {
      const parsed = new URL(config.connectionString);
      if (parsed.password) return true;
    } catch {
      return true;
    }
  }
  if (config.headers && Object.keys(config.headers).length > 0) return true;
  return false;
}

function buildConnectionSummary(kind: SavedConnectionKind, config: SavedConnectionConfig): string {
  if (kind === 'sqlite') {
    const base = config.sqlitePath ? path.basename(config.sqlitePath) : 'Local SQLite';
    return `SQLite • ${base}`;
  }
  if (kind === 'rest_api') {
    let host = 'REST API';
    if (config.baseUrl) {
      try {
        host = new URL(config.baseUrl).hostname;
      } catch {
        host = config.baseUrl.slice(0, 40);
      }
    }
    const authLabel =
      config.authType === 'bearer'
        ? 'Bearer'
        : config.authType === 'api_key'
          ? `API Key (${config.apiKeyHeader || 'X-API-Key'})`
          : config.authType === 'basic'
            ? 'Basic Auth'
            : 'Headers / Open';
    return `REST API • ${host} • ${authLabel}`;
  }
  const label = kind === 'postgres' ? 'PostgreSQL' : 'MySQL';
  if (config.connectionString) {
    try {
      const parsed = new URL(config.connectionString);
      const db = parsed.pathname.replace(/^\//, '');
      return `${label} • ${parsed.hostname}${db ? `/${db}` : ''}`;
    } catch {
      return `${label} • Connection URI`;
    }
  }
  const host = config.host || 'localhost';
  const db = config.database ? `/${config.database}` : '';
  return `${label} • ${host}${db}`;
}

export function maskConnectionConfig(config: SavedConnectionConfig): Record<string, unknown> {
  const base = redactSourceConfig(config as unknown as Record<string, unknown>);
  if (typeof config.bearerToken === 'string' && config.bearerToken.trim()) {
    base.bearerToken = maskApiKey(config.bearerToken) ?? REDACTED_SENTINEL;
  }
  if (typeof config.apiKeyValue === 'string' && config.apiKeyValue.trim()) {
    base.apiKeyValue = maskApiKey(config.apiKeyValue) ?? REDACTED_SENTINEL;
  }
  if (typeof config.basicPassword === 'string' && config.basicPassword.trim()) {
    base.basicPassword = REDACTED_SENTINEL;
  }
  return base;
}

function mergeSecretConfig(
  existing: SavedConnectionConfig,
  incoming: SavedConnectionConfig,
): SavedConnectionConfig {
  const merged: SavedConnectionConfig = { ...existing, ...incoming };
  // Preserve existing secrets if update omitted them or sent a masked placeholder
  const secretKeys: Array<keyof SavedConnectionConfig> = [
    'password',
    'bearerToken',
    'apiKeyValue',
    'basicPassword',
    'connectionString',
  ];
  for (const key of secretKeys) {
    const val = incoming[key];
    if (
      val === undefined ||
      val === '' ||
      (typeof val === 'string' && (val === REDACTED_SENTINEL || val.includes('••••')))
    ) {
      if (existing[key] !== undefined) {
        (merged as Record<string, unknown>)[key] = existing[key];
      }
    }
  }
  return merged;
}

export function buildRestAuthHeaders(config: SavedConnectionConfig): Record<string, string> {
  const headers: Record<string, string> = { ...(config.headers ?? {}) };
  if (config.authType === 'bearer' && config.bearerToken?.trim()) {
    const tok = config.bearerToken.trim();
    headers.Authorization = /^bearer\s+/i.test(tok) ? tok : `Bearer ${tok}`;
  } else if (config.authType === 'api_key' && config.apiKeyValue?.trim()) {
    const headerName = config.apiKeyHeader?.trim() || 'X-API-Key';
    headers[headerName] = config.apiKeyValue.trim();
  } else if (config.authType === 'basic' && (config.basicUsername || config.basicPassword)) {
    const encoded = Buffer.from(
      `${config.basicUsername ?? ''}:${config.basicPassword ?? ''}`,
      'utf8',
    ).toString('base64');
    headers.Authorization = `Basic ${encoded}`;
  }
  return headers;
}

export class ConnectionsRepository {
  constructor(private readonly appDb: AppDatabase) {}

  private mapStored(row: RawSavedConnectionRow): StoredSavedConnection {
    const decrypted = decryptJson<SavedConnectionConfig>(row.config_encrypted, this.appDb.dataDir);
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      description: row.description,
      summary: row.summary,
      configMasked: maskConnectionConfig(decrypted),
      hasSecrets: Boolean(row.has_secrets),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      decryptedConfig: decrypted,
    };
  }

  private toPublic(stored: StoredSavedConnection): SavedConnectionPublic {
    const { decryptedConfig: _d, ...pub } = stored;
    return pub;
  }

  public list(kind?: SavedConnectionKind): SavedConnectionPublic[] {
    const rows = kind
      ? (this.appDb.db
          .prepare('SELECT * FROM saved_connections WHERE kind = ? ORDER BY updated_at DESC')
          .all(kind) as unknown as RawSavedConnectionRow[])
      : (this.appDb.db
          .prepare('SELECT * FROM saved_connections ORDER BY updated_at DESC')
          .all() as unknown as RawSavedConnectionRow[]);
    return rows.map((r) => this.toPublic(this.mapStored(r)));
  }

  public getStored(id: string): StoredSavedConnection | null {
    const row = this.appDb.db
      .prepare('SELECT * FROM saved_connections WHERE id = ?')
      .get(id) as unknown as RawSavedConnectionRow | undefined;
    if (!row) return null;
    return this.mapStored(row);
  }

  public getPublic(id: string): SavedConnectionPublic | null {
    const stored = this.getStored(id);
    return stored ? this.toPublic(stored) : null;
  }

  public create(input: SavedConnectionCreateInput): SavedConnectionPublic {
    const id = `conn_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    const summary = buildConnectionSummary(input.kind, input.config);
    const encrypted = encryptJson(input.config, this.appDb.dataDir);
    const hasSec = hasSecretFields(input.config) ? 1 : 0;

    this.appDb.db
      .prepare(
        `INSERT INTO saved_connections (
          id, name, kind, description, summary, config_encrypted, has_secrets, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name.trim(),
        input.kind,
        input.description?.trim() || null,
        summary,
        encrypted,
        hasSec,
        now,
        now,
      );

    return this.getPublic(id)!;
  }

  public update(id: string, input: SavedConnectionUpdateInput): SavedConnectionPublic | null {
    const existing = this.getStored(id);
    if (!existing) return null;

    const nextConfig = input.config
      ? mergeSecretConfig(existing.decryptedConfig, input.config)
      : existing.decryptedConfig;
    const nextName = input.name?.trim() || existing.name;
    const nextDesc =
      input.description !== undefined ? (input.description?.trim() || null) : existing.description;
    const summary = buildConnectionSummary(existing.kind, nextConfig);
    const encrypted = encryptJson(nextConfig, this.appDb.dataDir);
    const hasSec = hasSecretFields(nextConfig) ? 1 : 0;
    const now = new Date().toISOString();

    this.appDb.db
      .prepare(
        `UPDATE saved_connections
         SET name = ?, description = ?, summary = ?, config_encrypted = ?, has_secrets = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(nextName, nextDesc, summary, encrypted, hasSec, now, id);

    return this.getPublic(id);
  }

  public delete(id: string): boolean {
    const res = this.appDb.db.prepare('DELETE FROM saved_connections WHERE id = ?').run(id);
    return Number(res.changes ?? 0) > 0;
  }

  /**
   * Resolves a saved SQL connection ID into a SqlSourceConfig while keeping secrets server-side.
   */
  public resolveSqlConfig<T extends Partial<SqlSourceConfig>>(
    connectionId: string | undefined,
    overrides: T,
  ): T {
    if (!connectionId) return overrides;
    const stored = this.getStored(connectionId);
    if (!stored) {
      throw new Error(`Saved connection "${connectionId}" was not found.`);
    }
    if (stored.kind !== 'postgres' && stored.kind !== 'mysql' && stored.kind !== 'sqlite') {
      throw new Error(`Saved connection "${stored.name}" is not a SQL database connection.`);
    }
    const c = stored.decryptedConfig;
    return {
      ...overrides,
      connectionId: stored.id,
      engine: stored.kind,
      connectionString: overrides.connectionString || c.connectionString,
      host: overrides.host || c.host,
      port: overrides.port ?? c.port,
      database: overrides.database || c.database,
      user: overrides.user || c.user,
      password: overrides.password || c.password,
      ssl: overrides.ssl ?? c.ssl,
      sqlitePath: overrides.sqlitePath || c.sqlitePath,
    };
  }

  /**
   * Merges saved REST API auth headers (Bearer / API Key / Basic / custom) into a URL source config.
   */
  public resolveUrlConfig<T extends Partial<UrlSourceConfig>>(
    connectionId: string | undefined,
    overrides: T,
  ): T {
    if (!connectionId) return overrides;
    const stored = this.getStored(connectionId);
    if (!stored) {
      throw new Error(`Saved connection "${connectionId}" was not found.`);
    }
    if (stored.kind !== 'rest_api') {
      throw new Error(`Saved connection "${stored.name}" is not a REST API profile.`);
    }
    const authHeaders = buildRestAuthHeaders(stored.decryptedConfig);
    return {
      ...overrides,
      connectionId: stored.id,
      headers: {
        ...authHeaders,
        ...(overrides.headers ?? {}),
      },
    };
  }
}
