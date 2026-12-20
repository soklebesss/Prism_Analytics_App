import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client as PgClient } from 'pg';
import mysql from 'mysql2/promise';
import type { DataPreviewResult, SqlSourceConfig, SqlTableInfo } from '@prism/shared';

const FORBIDDEN_SQL_KEYWORDS = [
  'INSERT',
  'UPDATE',
  'DELETE',
  'DROP',
  'ALTER',
  'TRUNCATE',
  'CREATE',
  'REPLACE',
  'MERGE',
  'GRANT',
  'REVOKE',
  'ATTACH',
  'DETACH',
  'VACUUM',
  'COPY',
  'CALL',
  'EXEC',
  'EXECUTE',
  'PRAGMA',
  'SET',
  'LOCK',
  'UNLOCK',
  'LOAD',
  'OUTFILE',
  'DUMPFILE',
];

function stripSqlCommentsAndStrings(sql: string): { withoutComments: string; withoutStrings: string } {
  let withoutComments = '';
  let withoutStrings = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;

  while (i < sql.length) {
    const ch = sql[i]!;
    const next = sql[i + 1];

    if (!inSingle && !inDouble && ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
      withoutComments += ' ';
      withoutStrings += ' ';
      continue;
    }

    if (!inSingle && !inDouble && ch === '/' && next === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i += 2;
      withoutComments += ' ';
      withoutStrings += ' ';
      continue;
    }

    if (ch === "'" && !inDouble) {
      if (inSingle && next === "'") {
        withoutComments += "''";
        i += 2;
        continue;
      }
      inSingle = !inSingle;
      withoutComments += ch;
      withoutStrings += ' ';
      i++;
      continue;
    }

    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      withoutComments += ch;
      withoutStrings += inDouble ? ' ' : ' ';
      i++;
      continue;
    }

    withoutComments += ch;
    withoutStrings += inSingle ? ' ' : ch;
    i++;
  }

  return { withoutComments, withoutStrings };
}

export function validateReadOnlySql(rawSql: string): string {
  const trimmed = rawSql.trim();
  if (!trimmed) {
    throw new Error('SQL query cannot be empty.');
  }

  const { withoutComments, withoutStrings } = stripSqlCommentsAndStrings(trimmed);
  const cleaned = withoutComments.trim().replace(/;\s*$/, '').trim();
  const inspectable = withoutStrings.trim().replace(/;\s*$/, '').trim();

  if (!cleaned) {
    throw new Error('SQL query cannot be empty.');
  }

  if (inspectable.includes(';')) {
    throw new Error('Multiple SQL statements are not allowed. Provide a single SELECT query.');
  }

  if (!/^(SELECT|WITH)\b/i.test(inspectable)) {
    throw new Error('Only read-only SELECT (or WITH ... SELECT) queries are permitted.');
  }

  for (const kw of FORBIDDEN_SQL_KEYWORDS) {
    const re = new RegExp(`\\b${kw}\\b`, 'i');
    if (re.test(inspectable)) {
      throw new Error(`Disallowed SQL keyword "${kw}" detected. Only read-only SELECT queries are permitted.`);
    }
  }

  return cleaned;
}

function quotePgOrSqliteIdent(ident: string): string {
  return `"${ident.replace(/"/g, '""')}"`;
}

function quoteMysqlIdent(ident: string): string {
  return `\`${ident.replace(/`/g, '``')}\``;
}

function normalizeRowObjects(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.map((row) => {
    const clean: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(row)) {
      if (val instanceof Uint8Array || Buffer.isBuffer(val)) {
        clean[key] = `<binary ${val.byteLength} bytes>`;
      } else if (typeof val === 'bigint') {
        clean[key] = Number(val);
      } else {
        clean[key] = val;
      }
    }
    return clean;
  });
}

function resolveSqlitePath(config: SqlSourceConfig, dataDir: string): string {
  if (config.uploadedSqliteFile) {
    const safeBase = path.basename(config.uploadedSqliteFile);
    const uploadsDir = path.resolve(dataDir, 'uploads');
    const resolved = path.resolve(uploadsDir, safeBase);
    if (!resolved.startsWith(uploadsDir)) {
      throw new Error('Invalid uploaded SQLite file reference.');
    }
    if (!fs.existsSync(resolved)) {
      throw new Error('Uploaded SQLite file was not found.');
    }
    return resolved;
  }

  if (!config.sqlitePath || !config.sqlitePath.trim()) {
    throw new Error('Provide a local SQLite file path or upload a .sqlite / .db file.');
  }

  const resolved = path.resolve(config.sqlitePath.trim());
  if (!fs.existsSync(resolved)) {
    throw new Error(`SQLite database file not found at "${resolved}".`);
  }
  return resolved;
}

function buildQueryFromConfig(config: SqlSourceConfig, limit: number): string {
  const safeLimit = Math.max(1, Math.min(200000, Math.floor(limit)));
  if (config.mode === 'query') {
    const cleanQuery = validateReadOnlySql(config.sqlQuery ?? '');
    return `SELECT * FROM (${cleanQuery}) AS _prism_q LIMIT ${safeLimit}`;
  }

  if (!config.tableName?.trim()) {
    throw new Error('Select a table or switch to Custom SQL Query mode.');
  }

  if (config.engine === 'mysql') {
    const qualified = config.schemaName
      ? `${quoteMysqlIdent(config.schemaName)}.${quoteMysqlIdent(config.tableName)}`
      : quoteMysqlIdent(config.tableName);
    return `SELECT * FROM ${qualified} LIMIT ${safeLimit}`;
  }

  const qualified = config.schemaName
    ? `${quotePgOrSqliteIdent(config.schemaName)}.${quotePgOrSqliteIdent(config.tableName)}`
    : quotePgOrSqliteIdent(config.tableName);
  return `SELECT * FROM ${qualified} LIMIT ${safeLimit}`;
}

async function withPgClient<T>(
  config: SqlSourceConfig,
  fn: (client: PgClient) => Promise<T>,
): Promise<T> {
  const client = new PgClient(
    config.connectionString
      ? {
          connectionString: config.connectionString,
          ssl: config.ssl ? { rejectUnauthorized: false } : undefined,
          connectionTimeoutMillis: 10000,
        }
      : {
          host: config.host || 'localhost',
          port: config.port ?? 5432,
          database: config.database,
          user: config.user,
          password: config.password,
          ssl: config.ssl ? { rejectUnauthorized: false } : undefined,
          connectionTimeoutMillis: 10000,
        },
  );
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

async function withMysqlConnection<T>(
  config: SqlSourceConfig,
  fn: (conn: mysql.Connection) => Promise<T>,
): Promise<T> {
  const conn = config.connectionString
    ? await mysql.createConnection(config.connectionString)
    : await mysql.createConnection({
        host: config.host || 'localhost',
        port: config.port ?? 3306,
        database: config.database,
        user: config.user,
        password: config.password,
        ssl: config.ssl ? { rejectUnauthorized: false } : undefined,
        connectTimeout: 10000,
      });
  try {
    return await fn(conn);
  } finally {
    await conn.end().catch(() => {});
  }
}

export async function inspectSqlSource(
  config: SqlSourceConfig,
  dataDir: string,
): Promise<{ tables: SqlTableInfo[] }> {
  if (config.engine === 'sqlite') {
    const filePath = resolveSqlitePath(config, dataDir);
    const db = new DatabaseSync(filePath, { readOnly: true });
    try {
      const rows = db
        .prepare(
          `SELECT name, type FROM sqlite_master
           WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
           ORDER BY type ASC, name ASC`,
        )
        .all() as Array<{ name: string; type: string }>;

      const tables: SqlTableInfo[] = rows.map((r) => ({
        name: r.name,
        type: r.type === 'view' ? 'view' : 'table',
      }));
      return { tables };
    } finally {
      db.close();
    }
  }

  if (config.engine === 'postgres') {
    return withPgClient(config, async (client) => {
      const res = await client.query<{
        table_schema: string;
        table_name: string;
        table_type: string;
      }>(`
        SELECT table_schema, table_name, table_type
        FROM information_schema.tables
        WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
        ORDER BY table_schema ASC, table_name ASC
      `);
      return {
        tables: res.rows.map((r) => ({
          schema: r.table_schema,
          name: r.table_name,
          type: r.table_type.toUpperCase().includes('VIEW') ? 'view' : 'table',
        })),
      };
    });
  }

  // MySQL
  return withMysqlConnection(config, async (conn) => {
    const [rows] = await conn.query<mysql.RowDataPacket[]>(
      `SELECT TABLE_SCHEMA AS table_schema, TABLE_NAME AS table_name, TABLE_TYPE AS table_type, TABLE_ROWS AS table_rows
       FROM information_schema.tables
       WHERE TABLE_SCHEMA = COALESCE(DATABASE(), TABLE_SCHEMA)
         AND TABLE_SCHEMA NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys')
       ORDER BY TABLE_NAME ASC`,
    );
    return {
      tables: rows.map((r) => ({
        schema: String(r.table_schema),
        name: String(r.table_name),
        type: String(r.table_type).toUpperCase().includes('VIEW') ? 'view' : 'table',
        estimatedRows: r.table_rows !== null && r.table_rows !== undefined ? Number(r.table_rows) : null,
      })),
    };
  });
}

export async function fetchSqlSource(
  config: SqlSourceConfig,
  dataDir: string,
  overrideLimit?: number,
): Promise<Record<string, unknown>[]> {
  const limit = overrideLimit ?? config.maxRows ?? 50000;
  const sql = buildQueryFromConfig(config, limit);

  if (config.engine === 'sqlite') {
    const filePath = resolveSqlitePath(config, dataDir);
    const db = new DatabaseSync(filePath, { readOnly: true });
    try {
      const rows = db.prepare(sql).all() as Record<string, unknown>[];
      return normalizeRowObjects(rows);
    } finally {
      db.close();
    }
  }

  if (config.engine === 'postgres') {
    return withPgClient(config, async (client) => {
      await client.query('BEGIN TRANSACTION READ ONLY');
      try {
        const res = await client.query(sql);
        return normalizeRowObjects(res.rows as Record<string, unknown>[]);
      } finally {
        await client.query('ROLLBACK').catch(() => {});
      }
    });
  }

  // MySQL
  return withMysqlConnection(config, async (conn) => {
    await conn.query('SET TRANSACTION READ ONLY');
    await conn.beginTransaction();
    try {
      const [rows] = await conn.query<mysql.RowDataPacket[]>(sql);
      return normalizeRowObjects(rows as unknown as Record<string, unknown>[]);
    } finally {
      await conn.rollback().catch(() => {});
    }
  });
}

export async function previewSqlSource(
  config: SqlSourceConfig,
  dataDir: string,
): Promise<DataPreviewResult> {
  const rows = await fetchSqlSource(config, dataDir, 25);
  const columns = rows[0] ? Object.keys(rows[0]) : [];
  return {
    columns,
    rows,
    totalPreviewRows: rows.length,
    detectedFormat: config.engine,
  };
}

export function buildSqlSourceSummary(config: SqlSourceConfig): string {
  const target =
    config.mode === 'table'
      ? config.schemaName
        ? `${config.schemaName}.${config.tableName}`
        : (config.tableName ?? 'table')
      : 'Custom SQL Query';

  if (config.engine === 'sqlite') {
    const fileName = config.uploadedSqliteFile
      ? config.uploadedSqliteFile
      : config.sqlitePath
        ? path.basename(config.sqlitePath)
        : 'sqlite.db';
    return `SQLite • ${fileName} • ${target}`;
  }

  let hostLabel = config.host || 'localhost';
  let dbLabel = config.database || '';
  if (config.connectionString) {
    try {
      const parsed = new URL(config.connectionString);
      hostLabel = parsed.hostname || hostLabel;
      dbLabel = parsed.pathname.replace(/^\//, '') || dbLabel;
    } catch {
      // Keep fallback
    }
  }

  const engineLabel = config.engine === 'postgres' ? 'PostgreSQL' : 'MySQL';
  return `${engineLabel} • ${hostLabel}${dbLabel ? `/${dbLabel}` : ''} • ${target}`;
}
