import crypto from 'node:crypto';
import type {
  ApiTokenPublic,
  ApiTokenScope,
  CreateApiTokenInput,
  CreateApiTokenResult,
} from '@prism/shared';
import type { AppDatabase } from './database.js';

interface RawApiTokenRow {
  id: string;
  name: string;
  token_prefix: string;
  token_hash: string;
  scopes_json: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface VerifiedApiToken {
  id: string;
  name: string;
  scopes: ApiTokenScope[];
}

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

function buildTokenPrefix(rawToken: string): string {
  return `${rawToken.slice(0, 14)}...${rawToken.slice(-4)}`;
}

export class ApiTokensRepository {
  constructor(private readonly appDb: AppDatabase) {}

  private mapRow(row: RawApiTokenRow): ApiTokenPublic {
    let scopes: ApiTokenScope[] = ['read'];
    try {
      const parsed = JSON.parse(row.scopes_json);
      if (Array.isArray(parsed)) {
        scopes = parsed as ApiTokenScope[];
      }
    } catch {
      scopes = ['read'];
    }
    return {
      id: row.id,
      name: row.name,
      tokenPrefix: row.token_prefix,
      scopes,
      lastUsedAt: row.last_used_at,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      createdAt: row.created_at,
    };
  }

  public list(): ApiTokenPublic[] {
    const rows = this.appDb.db
      .prepare('SELECT * FROM api_tokens ORDER BY created_at DESC')
      .all() as unknown as RawApiTokenRow[];
    return rows.map((r) => this.mapRow(r));
  }

  public create(input: CreateApiTokenInput): CreateApiTokenResult {
    const id = `tok_${crypto.randomBytes(6).toString('hex')}`;
    const rawToken = `prism_pk_${crypto.randomBytes(24).toString('hex')}`;
    const tokenHash = hashToken(rawToken);
    const tokenPrefix = buildTokenPrefix(rawToken);
    const uniqueScopes = Array.from(new Set(input.scopes));
    const now = new Date();
    const createdAt = now.toISOString();
    const expiresAt =
      typeof input.expiresInDays === 'number' && input.expiresInDays > 0
        ? new Date(now.getTime() + input.expiresInDays * 86_400_000).toISOString()
        : null;

    this.appDb.db
      .prepare(
        `INSERT INTO api_tokens (
          id, name, token_prefix, token_hash, scopes_json, expires_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name.trim(),
        tokenPrefix,
        tokenHash,
        JSON.stringify(uniqueScopes),
        expiresAt,
        createdAt,
      );

    const row = this.appDb.db
      .prepare('SELECT * FROM api_tokens WHERE id = ?')
      .get(id) as unknown as RawApiTokenRow;

    return {
      token: this.mapRow(row),
      rawToken,
    };
  }

  public revoke(id: string): boolean {
    const now = new Date().toISOString();
    const res = this.appDb.db
      .prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(now, id);
    return Number(res.changes) > 0;
  }

  public delete(id: string): boolean {
    const res = this.appDb.db.prepare('DELETE FROM api_tokens WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  public verifyBearerToken(rawToken: string): VerifiedApiToken | null {
    const trimmed = rawToken.trim();
    if (!trimmed) return null;
    const hashed = hashToken(trimmed);

    const row = this.appDb.db
      .prepare('SELECT * FROM api_tokens WHERE token_hash = ?')
      .get(hashed) as unknown as RawApiTokenRow | undefined;
    if (!row) return null;
    if (row.revoked_at) return null;
    if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
      return null;
    }

    const mapped = this.mapRow(row);
    this.appDb.db
      .prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?')
      .run(new Date().toISOString(), row.id);

    return {
      id: mapped.id,
      name: mapped.name,
      scopes: mapped.scopes,
    };
  }
}

export function hasRequiredScope(
  tokenScopes: ApiTokenScope[],
  required: ApiTokenScope,
): boolean {
  return tokenScopes.includes('admin') || tokenScopes.includes(required);
}
