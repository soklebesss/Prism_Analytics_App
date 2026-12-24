import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { runCli } from '../../../packages/cli/src/client.js';
import { createApp } from '../app.js';
import { resolvePythonExecutable } from '../services/curation/pythonBridge.js';
import { shutdownSharedDuckDbWorker } from '../services/duckdbBridge.js';
import { resolveGoogleSheetsUrl } from '../services/connectors/urlConnector.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-phase10-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore transient Windows file lock
    }
  }
});

afterAll(() => {
  shutdownSharedDuckDbWorker();
});

describe('Phase 10 — Push API v1, Personal API Tokens, Expanded Connectors & prism-cli', () => {
  it('issues SHA-256 Personal API Tokens, enforces scopes & revocation, and executes Push API v1 (push replace/append, query, export, recipe run)', async () => {
    const dir = makeTempDir();
    const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });

    try {
      // Upload initial CSV dataset
      const upRes = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from('id,region,revenue\n1,North,100\n2,South,200\n', 'utf8'), 'sales.csv')
        .field('name', 'V1 Sales')
        .expect(201);
      const dsId = upRes.body.dataset.id as string;

      // Issue read-only token + write/curate token
      const readTokRes = await request(app)
        .post('/api/settings/tokens')
        .send({ name: 'BI Reader', scopes: ['read'] })
        .expect(201);
      const readRaw = readTokRes.body.rawToken as string;
      expect(readRaw.startsWith('prism_pk_')).toBe(true);

      const writerTokRes = await request(app)
        .post('/api/settings/tokens')
        .send({ name: 'ETL Pusher', scopes: ['read', 'write', 'curate'] })
        .expect(201);
      const writerRaw = writerTokRes.body.rawToken as string;
      const writerId = writerTokRes.body.token.id as string;

      // Verify plaintext token is NEVER stored in SQLite or returned by GET /api/settings/tokens
      const dbRow = appDb.db
        .prepare('SELECT token_hash FROM api_tokens WHERE id = ?')
        .get(writerId) as { token_hash: string };
      expect(dbRow.token_hash).toHaveLength(64); // SHA-256 hex
      expect(dbRow.token_hash).not.toContain(writerRaw);

      const listRes = await request(app).get('/api/settings/tokens').expect(200);
      expect(JSON.stringify(listRes.body)).not.toContain(writerRaw);
      expect(JSON.stringify(listRes.body)).not.toContain(readRaw);

      // Missing & invalid tokens -> 401
      await request(app).get('/api/v1/datasets').expect(401);
      await request(app)
        .get('/api/v1/datasets')
        .set('Authorization', 'Bearer prism_pk_invalid')
        .expect(401);

      // Read-only token can query & export, but gets 403 on write push
      const qRes = await request(app)
        .post(`/api/v1/datasets/${dsId}/query`)
        .set('Authorization', `Bearer ${readRaw}`)
        .send({
          config: { chartType: 'kpi', title: 'Rev', yColumn: 'revenue', aggregation: 'sum' },
        })
        .expect(200);
      expect(qRes.body.kpi.value).toBe(300);

      await request(app)
        .post(`/api/v1/datasets/${dsId}/push`)
        .set('Authorization', `Bearer ${readRaw}`)
        .send({ mode: 'append', rows: [{ id: 3, region: 'West', revenue: 50 }] })
        .expect(403);

      // Writer token pushes JSON rows in APPEND mode (2 + 2 = 4 rows, sum = 450)
      const pushAppendRes = await request(app)
        .post(`/api/v1/datasets/${dsId}/push`)
        .set('Authorization', `Bearer ${writerRaw}`)
        .send({
          mode: 'append',
          rows: [
            { id: 3, region: 'East', revenue: 100 },
            { id: 4, region: 'West', revenue: 50 },
          ],
        })
        .expect(200);
      expect(pushAppendRes.body.mode).toBe('append');
      expect(pushAppendRes.body.rowsPushed).toBe(2);
      expect(pushAppendRes.body.totalRows).toBe(4);

      const qAfterAppend = await request(app)
        .post(`/api/v1/datasets/${dsId}/query`)
        .set('Authorization', `Bearer ${readRaw}`)
        .send({
          config: { chartType: 'kpi', title: 'Rev', yColumn: 'revenue', aggregation: 'sum' },
        })
        .expect(200);
      expect(qAfterAppend.body.kpi.value).toBe(450);

      // Writer token runs a 0-token Recipe via /api/v1/recipes/:id/run
      const recipeRes = await request(app)
        .post('/api/recipes')
        .send({
          name: 'Trim Sales',
          kind: 'steps',
          steps: [{ type: 'trim_whitespace' }],
        })
        .expect(201);
      const recipeRunRes = await request(app)
        .post(`/api/v1/recipes/${recipeRes.body.recipe.id}/run`)
        .set('Authorization', `Bearer ${writerRaw}`)
        .attach('file' in {} ? 'file' : 'files', Buffer.from('id,region,revenue\n1, North ,120\n', 'utf8'), 'batch.csv')
        .expect(201);
      expect(recipeRunRes.body.audit_report.status).toBe('success');
      expect(recipeRunRes.body.dataset.rowCount).toBe(1);

      // Export CSV via v1 API
      const expRes = await request(app)
        .get(`/api/v1/datasets/${dsId}/export?format=csv`)
        .set('Authorization', `Bearer ${readRaw}`)
        .expect(200);
      expect(expRes.text).toContain('North');

      // Revoking token immediately blocks further requests (401)
      await request(app).post(`/api/settings/tokens/${writerId}/revoke`).expect(200);
      await request(app)
        .get('/api/v1/datasets')
        .set('Authorization', `Bearer ${writerRaw}`)
        .expect(401);
    } finally {
      appDb.close();
    }
  }, 30_000);

  it('supports .duckdb file uploads, paginated REST APIs (cursor & page + maxPages guardrail), and cloud S3/GCS Parquet URLs', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'test.db');
    const { app, appDb } = createApp({ dataDir: dir, dbPath });

    try {
      // 1. Verify cloud URI resolution (s3:// and gs://)
      expect(resolveGoogleSheetsUrl('s3://my-lake/sales/2026.parquet').resolvedUrl).toBe(
        'https://my-lake.s3.amazonaws.com/sales/2026.parquet',
      );
      expect(resolveGoogleSheetsUrl('gs://my-gcs/data/metrics.csv').resolvedUrl).toBe(
        'https://storage.googleapis.com/my-gcs/data/metrics.csv',
      );

      // 2. Generate a real .duckdb database file + real .parquet file via Python DuckDB
      const sampleDuckDb = path.join(dir, 'warehouse.duckdb');
      const sampleParquet = path.join(dir, 'cloud_orders.parquet');
      const pyBin = resolvePythonExecutable();
      execFileSync(pyBin, [
        '-c',
        [
          'import duckdb, sys',
          'con = duckdb.connect(sys.argv[1])',
          "con.execute(\"CREATE TABLE orders AS SELECT 1 AS id, 'North' AS region, 250.0 AS amount UNION ALL SELECT 2, 'South', 350.0\")",
          "con.execute(\"CREATE TABLE customers AS SELECT 1 AS cid, 'Acme' AS cname\")",
          'con.execute(f"COPY orders TO \'{sys.argv[2]}\' (FORMAT PARQUET)")',
          'con.close()',
        ].join('; '),
        sampleDuckDb,
        sampleParquet,
      ]);

      // Inspect .duckdb upload -> lists both tables & previews rows
      const inspRes = await request(app)
        .post('/api/datasets/upload/inspect')
        .attach('file', fs.readFileSync(sampleDuckDb), 'warehouse.duckdb')
        .field('tableName', 'orders')
        .expect(200);
      expect(inspRes.body.detectedFormat).toBe('duckdb');
      expect(inspRes.body.tables).toEqual(['customers', 'orders']);
      expect(inspRes.body.selectedTable).toBe('orders');
      expect(inspRes.body.rows).toHaveLength(2);

      // Import .duckdb table natively as Parquet-backed dataset
      const duckUpRes = await request(app)
        .post('/api/datasets/upload')
        .attach('file', fs.readFileSync(sampleDuckDb), 'warehouse.duckdb')
        .field('name', 'Warehouse Orders')
        .field('tableName', 'orders')
        .expect(201);
      expect(duckUpRes.body.dataset.storageFormat).toBe('parquet');
      expect(duckUpRes.body.dataset.sourceSubtype).toBe('duckdb');
      expect(duckUpRes.body.dataset.rowCount).toBe(2);

      // 3. Mock global fetch for Paginated REST API (cursor mode) + Cloud Parquet HTTPS URL
      const pqBytes = fs.readFileSync(sampleParquet);
      const seenUrls: string[] = [];
      const realFetch = globalThis.fetch;

      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const u = String(input);
        if (u.startsWith('https://93.184.216.34/api/paginated')) {
          seenUrls.push(u);
          const parsed = new URL(u);
          const cur = parsed.searchParams.get('cursor');
          if (!cur) {
            return new Response(
              JSON.stringify({
                items: [
                  { id: 1, amount: 10 },
                  { id: 2, amount: 20 },
                ],
                meta: { next_cursor: 'c_page2' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          if (cur === 'c_page2') {
            return new Response(
              JSON.stringify({
                items: [
                  { id: 3, amount: 30 },
                  { id: 4, amount: 40 },
                ],
                meta: { next_cursor: 'c_page3' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response(
            JSON.stringify({
              items: [{ id: 5, amount: 50 }],
              meta: { next_cursor: null },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        if (u === 'https://93.184.216.34/lake/cloud_orders.parquet') {
          return new Response(pqBytes, {
            status: 200,
            headers: { 'Content-Type': 'application/vnd.apache.parquet' },
          });
        }

        return realFetch(input, init);
      });

      // Connect Paginated REST API with maxPages=2 guardrail (stops cleanly at 2 pages -> 4 rows!)
      const pagRes = await request(app)
        .post('/api/datasets/url')
        .send({
          name: 'Paginated API Orders',
          url: 'https://93.184.216.34/api/paginated',
          format: 'json',
          jsonPath: 'items',
          pagination: {
            mode: 'cursor',
            pageParam: 'cursor',
            limitParam: 'limit',
            pageSize: 2,
            cursorPath: 'meta.next_cursor',
            maxPages: 2,
          },
        })
        .expect(201);
      expect(pagRes.body.dataset.rowCount).toBe(4);
      expect(seenUrls).toHaveLength(2);
      expect(seenUrls[1]).toContain('cursor=c_page2');

      // Connect Cloud Parquet URL -> native Parquet storage (`storageFormat === 'parquet'`)
      const cloudPqRes = await request(app)
        .post('/api/datasets/url')
        .send({
          name: 'Cloud Lake Orders',
          url: 'https://93.184.216.34/lake/cloud_orders.parquet',
          format: 'parquet',
        })
        .expect(201);
      expect(cloudPqRes.body.dataset.storageFormat).toBe('parquet');
      expect(cloudPqRes.body.dataset.sourceSubtype).toBe('parquet_url');
      expect(cloudPqRes.body.dataset.rowCount).toBe(2);

      // Verify Parquet append via Push API v1 works cleanly with DuckDB UNION ALL BY NAME
      const tokRes = await request(app)
        .post('/api/settings/tokens')
        .send({ name: 'Parquet Pusher', scopes: ['admin'] })
        .expect(201);
      const pqAppendRes = await request(app)
        .post(`/api/v1/datasets/${cloudPqRes.body.dataset.id}/push?mode=append`)
        .set('Authorization', `Bearer ${tokRes.body.rawToken}`)
        .attach('file', pqBytes, 'more_orders.parquet')
        .expect(200);
      expect(pqAppendRes.body.totalRows).toBe(4);
    } finally {
      appDb.close();
    }
  }, 30_000);

  it('executes prism-cli end-to-end against a live Prism HTTP server (datasets, push, query, export)', async () => {
    const dir = makeTempDir();
    const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      const port = (server.address() as AddressInfo).port;
      const baseUrl = `http://127.0.0.1:${port}`;

      // Seed dataset & create admin API token
      const upRes = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from('id,revenue\n1,100\n', 'utf8'), 'cli_sales.csv')
        .field('name', 'CLI Sales')
        .expect(201);
      const dsId = upRes.body.dataset.id as string;

      const tokRes = await request(app)
        .post('/api/settings/tokens')
        .send({ name: 'CLI Admin', scopes: ['admin'] })
        .expect(201);
      const token = tokRes.body.rawToken as string;

      const batchCsv = path.join(dir, 'append_batch.csv');
      fs.writeFileSync(batchCsv, 'id,revenue\n2,250\n3,150\n', 'utf8');
      const exportOut = path.join(dir, 'cli_export.csv');

      const capture = () => {
        const out: string[] = [];
        const err: string[] = [];
        return {
          out,
          err,
          deps: {
            stdout: (s: string) => out.push(s),
            stderr: (s: string) => err.push(s),
            env: { PRISM_URL: baseUrl, PRISM_TOKEN: token },
          },
        };
      };

      // 1. prism push --mode append
      const pushCap = capture();
      expect(await runCli(['push', dsId, batchCsv, '--mode', 'append'], pushCap.deps)).toBe(0);
      const pushJson = JSON.parse(pushCap.out.join('\n')) as { totalRows: number };
      expect(pushJson.totalRows).toBe(3);

      // 2. prism query (KPI sum = 500)
      const queryCap = capture();
      expect(
        await runCli(
          ['query', dsId, '--type', 'kpi', '--y', 'revenue', '--agg', 'sum'],
          queryCap.deps,
        ),
      ).toBe(0);
      const queryJson = JSON.parse(queryCap.out.join('\n')) as { kpi: { value: number } };
      expect(queryJson.kpi.value).toBe(500);

      // 3. prism export --format csv --out ...
      const expCap = capture();
      expect(
        await runCli(['export', dsId, '--format', 'csv', '--out', exportOut], expCap.deps),
      ).toBe(0);
      expect(fs.readFileSync(exportOut, 'utf8')).toContain('250');

      // 4. prism datasets
      const dsCap = capture();
      expect(await runCli(['datasets'], dsCap.deps)).toBe(0);
      expect(dsCap.out.join('\n')).toContain('CLI Sales');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      appDb.close();
    }
  }, 30_000);
});
