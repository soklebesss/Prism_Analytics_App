import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { clearChartQueryCache, getChartQueryCacheStats } from '../services/queryEngine.js';
import { assertSafeOutboundUrl, isPrivateOrReservedIp } from '../utils/ssrfGuard.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-phase2-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Phase 2 — Security Hardening, Disk Uploads, Parquet, Caching & Universal Export', () => {
  it('blocks private, loopback, metadata, and non-HTTP URLs via SSRF guard', async () => {
    const prevAllow = process.env.PRISM_ALLOW_PRIVATE_URLS;
    delete process.env.PRISM_ALLOW_PRIVATE_URLS;

    const dir = makeTempDir();
    const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });

    try {
      expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
      expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
      expect(isPrivateOrReservedIp('10.20.30.40')).toBe(true);
      expect(isPrivateOrReservedIp('192.168.1.5')).toBe(true);
      expect(isPrivateOrReservedIp('::1')).toBe(true);
      expect(isPrivateOrReservedIp('::ffff:169.254.169.254')).toBe(true);
      expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);

      await expect(assertSafeOutboundUrl('http://127.0.0.1:4000/api/health')).rejects.toThrow(
        /SSRF/i,
      );
      await expect(
        assertSafeOutboundUrl('http://169.254.169.254/latest/meta-data/'),
      ).rejects.toThrow(/SSRF/i);
      await expect(assertSafeOutboundUrl('http://localhost:11434/api/tags')).rejects.toThrow(
        /SSRF/i,
      );
      await expect(assertSafeOutboundUrl('file:///etc/passwd')).rejects.toThrow(/http/i);

      // Endpoint rejects SSRF with HTTP 400
      const res = await request(app)
        .post('/api/datasets/url/preview')
        .send({ url: 'http://169.254.169.254/latest/meta-data/', format: 'auto' })
        .expect(400);
      expect(String(res.body.error)).toMatch(/SSRF/i);
    } finally {
      if (prevAllow !== undefined) process.env.PRISM_ALLOW_PRIVATE_URLS = prevAllow;
      appDb.close();
    }
  });

  it('enforces hosted-mode local SQLite path lock-down and API rate limiting', async () => {
    const prevHosted = process.env.PRISM_HOSTED_MODE;
    process.env.PRISM_HOSTED_MODE = 'true';

    const dir = makeTempDir();
    const { app, appDb } = createApp({
      dataDir: dir,
      dbPath: path.join(dir, 'test.db'),
      rateLimitMax: 3,
      rateLimitWindowMs: 60_000,
    });

    try {
      // Local sqlitePath blocked in hosted mode
      const blocked = await request(app)
        .post('/api/datasets/sql/inspect')
        .send({ engine: 'sqlite', sqlitePath: path.join(dir, 'test.db') })
        .expect(400);
      expect(String(blocked.body.error)).toMatch(/hosted mode/i);

      // Rate limiter counts API calls (1 already made above -> 2 more allowed, 4th gets 429)
      await request(app).get('/api/datasets').expect(200);
      await request(app).get('/api/datasets').expect(200);
      const limited = await request(app).get('/api/datasets').expect(429);
      expect(String(limited.body.error)).toMatch(/Rate limit exceeded/i);

      // /api/health remains exempt from rate limiting
      await request(app).get('/api/health').expect(200);
    } finally {
      if (prevHosted === undefined) delete process.env.PRISM_HOSTED_MODE;
      else process.env.PRISM_HOSTED_MODE = prevHosted;
      appDb.close();
    }
  });

  it('auto-creates SQLite B-tree indexes and caches + invalidates chart queries via LRU cache', async () => {
    const dir = makeTempDir();
    const { app, appDb, repo } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });
    clearChartQueryCache();

    try {
      const csv1 = [
        'order_date,region,revenue',
        '2025-01-15,North,100',
        '2025-02-15,South,200',
        '2025-03-15,North,300',
      ].join('\n');

      const uploaded = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(csv1, 'utf8'), 'orders.csv')
        .field('name', 'Indexed Orders')
        .expect(201);

      const dsId = uploaded.body.dataset.id as string;
      const stored = repo.getStoredDataset(dsId)!;

      // Verify automatic B-tree indexes exist on the internal dataset table
      const indexes = appDb.db
        .prepare(`PRAGMA index_list("${stored.tableName}")`)
        .all() as Array<{ name: string }>;
      expect(indexes.length).toBeGreaterThanOrEqual(2);

      const queryBody = {
        config: {
          chartType: 'bar',
          title: 'Revenue by Region',
          xColumn: 'region',
          yColumn: 'revenue',
          aggregation: 'sum',
        },
      };

      const r1 = await request(app).post(`/api/datasets/${dsId}/query`).send(queryBody).expect(200);
      const statsAfterFirst = getChartQueryCacheStats();
      const r2 = await request(app).post(`/api/datasets/${dsId}/query`).send(queryBody).expect(200);
      const statsAfterSecond = getChartQueryCacheStats();

      expect(r2.body).toEqual(r1.body);
      expect(statsAfterSecond.hits).toBe(statsAfterFirst.hits + 1);

      // Replace file -> cache must invalidate automatically and reflect updated numbers
      const csv2 = [
        'order_date,region,revenue',
        '2025-01-15,North,999',
        '2025-02-15,South,1',
      ].join('\n');
      await request(app)
        .post(`/api/datasets/${dsId}/replace-file`)
        .attach('file', Buffer.from(csv2, 'utf8'), 'orders_v2.csv')
        .expect(200);

      const r3 = await request(app).post(`/api/datasets/${dsId}/query`).send(queryBody).expect(200);
      const northIdx = (r3.body.categories as string[]).indexOf('North');
      expect(r3.body.series[0].values[northIdx]).toBe(999);
    } finally {
      appDb.close();
    }
  });

  it('exports datasets as CSV/JSON/XLSX/Parquet, ingests Parquet via disk-streaming upload, and cleans temp files', async () => {
    const dir = makeTempDir();
    const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });

    try {
      const csv = 'region,units,revenue\nNorth,10,500\nSouth,20,1200\nWest,5,300\n';
      const created = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(csv, 'utf8'), 'sales.csv')
        .field('name', 'Exportable Sales')
        .expect(201);

      const dsId = created.body.dataset.id as string;

      // 1. CSV export
      const csvRes = await request(app).get(`/api/datasets/${dsId}/export?format=csv`).expect(200);
      expect(csvRes.headers['content-type']).toContain('text/csv');
      expect(csvRes.text).toContain('region,units,revenue');
      expect(csvRes.text).toContain('South,20,1200');

      // 2. JSON export
      const jsonRes = await request(app)
        .get(`/api/datasets/${dsId}/export?format=json`)
        .expect(200);
      expect(Array.isArray(jsonRes.body)).toBe(true);
      expect(jsonRes.body).toHaveLength(3);

      // 3. XLSX export (ZIP magic bytes PK)
      const binaryParser = (
        res: NodeJS.ReadableStream,
        cb: (err: Error | null, body: Buffer) => void,
      ) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer | string) =>
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)),
        );
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      };

      const xlsxRes = await request(app)
        .get(`/api/datasets/${dsId}/export?format=xlsx`)
        .buffer(true)
        .parse(binaryParser)
        .expect(200);
      expect(Buffer.isBuffer(xlsxRes.body)).toBe(true);
      expect((xlsxRes.body as Buffer).subarray(0, 2).toString('utf8')).toBe('PK');

      // 4. Parquet export (PAR1 magic bytes)
      const pqRes = await request(app)
        .get(`/api/datasets/${dsId}/export?format=parquet`)
        .buffer(true)
        .parse(binaryParser)
        .expect(200);
      const pqBuffer = pqRes.body as Buffer;
      expect(pqBuffer.subarray(0, 4).toString('utf8')).toBe('PAR1');

      // 5. Inspect & upload that exact .parquet file back via disk-streaming upload!
      const inspectRes = await request(app)
        .post('/api/datasets/upload/inspect')
        .attach('file', pqBuffer, 'reimported.parquet')
        .expect(200);
      expect(inspectRes.body.detectedFormat).toBe('parquet');
      expect(inspectRes.body.rows).toHaveLength(3);

      const pqUpload = await request(app)
        .post('/api/datasets/upload')
        .attach('file', pqBuffer, 'reimported.parquet')
        .field('name', 'Parquet Reimport')
        .expect(201);
      expect(pqUpload.body.dataset.sourceSubtype).toBe('parquet');
      expect(pqUpload.body.dataset.rowCount).toBe(3);

      // 6. Verify disk-streaming temp dir was cleaned up with zero lingering uploads
      const tmpUploadsDir = path.join(dir, 'tmp_uploads');
      const leftover = fs.existsSync(tmpUploadsDir) ? fs.readdirSync(tmpUploadsDir) : [];
      expect(leftover).toHaveLength(0);
    } finally {
      appDb.close();
    }
  }, 25_000);

  it('exports/imports Dashboard Blueprints onto another dataset, generates offline HTML snapshots, and cleans curation artifacts on delete', async () => {
    const dir = makeTempDir();
    const { app, appDb, ingestion } = createApp({
      dataDir: dir,
      dbPath: path.join(dir, 'test.db'),
    });

    try {
      const csvA = 'region,revenue\nNorth,400\nSouth,600\n';
      const csvB = 'region,revenue\nEast,1500\nWest,2500\n';

      const dsA = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(csvA, 'utf8'), 'q1.csv')
        .field('name', 'Q1 Sales')
        .expect(201);
      const dsB = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(csvB, 'utf8'), 'q2.csv')
        .field('name', 'Q2 Sales')
        .expect(201);

      const dsAId = dsA.body.dataset.id as string;
      const dsBId = dsB.body.dataset.id as string;

      const dash = await request(app)
        .post('/api/dashboards')
        .send({ name: 'Q1 Executive', fromDatasetId: dsAId })
        .expect(201);
      const dashId = dash.body.dashboard.id as string;

      // Export Blueprint
      const bpRes = await request(app).get(`/api/dashboards/${dashId}/blueprint`).expect(200);
      expect(bpRes.body.blueprint.version).toBe(1);
      expect(bpRes.body.blueprint.widgets.length).toBeGreaterThan(0);

      // Import Blueprint re-bound to Q2 Sales dataset
      const impRes = await request(app)
        .post('/api/dashboards/import-blueprint')
        .send({
          blueprint: bpRes.body.blueprint,
          name: 'Q2 Executive (From Blueprint)',
          targetDatasetId: dsBId,
        })
        .expect(201);

      expect(impRes.body.widgetsImported).toBe(bpRes.body.blueprint.widgets.length);
      expect(impRes.body.dashboard.widgets.every((w: { datasetId: string }) => w.datasetId === dsBId)).toBe(
        true,
      );

      // Offline HTML Snapshot
      const snapRes = await request(app).get(`/api/dashboards/${dashId}/snapshot`).expect(200);
      expect(snapRes.headers['content-type']).toContain('text/html');
      expect(snapRes.text).toContain('<!doctype html>');
      expect(snapRes.text).toContain('Q1 Executive');
      expect(snapRes.text).toContain('Offline Snapshot');

      // Dataset delete cleans up linked curation job folder on disk
      const fakeJobId = 'cur_deadbeef1234';
      const jobDir = path.join(dir, 'curation', 'jobs', fakeJobId, 'curated');
      fs.mkdirSync(jobDir, { recursive: true });
      fs.writeFileSync(path.join(jobDir, 'out.parquet'), 'PAR1test', 'utf8');

      const curatedDs = ingestion.createDatasetFromRows({
        name: 'Linked Curated DS',
        sourceType: 'file',
        sourceSubtype: 'csv',
        sourceConfig: { originalFileName: 'a.csv', fileType: 'csv', curationJobId: fakeJobId },
        sourceSummary: 'AI Curated',
        rawRows: [{ a: 1 }],
      });

      expect(fs.existsSync(path.join(dir, 'curation', 'jobs', fakeJobId))).toBe(true);
      await request(app).delete(`/api/datasets/${curatedDs.id}`).expect(204);
      expect(fs.existsSync(path.join(dir, 'curation', 'jobs', fakeJobId))).toBe(false);
    } finally {
      appDb.close();
    }
  });
});
