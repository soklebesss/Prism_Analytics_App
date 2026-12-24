import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { resolvePythonExecutable } from '../services/curation/pythonBridge.js';
import { getSharedDuckDbWorker, shutdownSharedDuckDbWorker } from '../services/duckdbBridge.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-phase3-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

afterAll(() => {
  shutdownSharedDuckDbWorker();
});

describe('Phase 3 — Persistent DuckDB Parquet Engine, Data Dictionary, PII & Quality Scanner', () => {
  it(
    'ingests and queries a 250,000-row Parquet dataset natively via persistent DuckDB worker (no 200k SQLite cap)',
    async () => {
      const dir = makeTempDir();
      const bigParquetPath = path.join(dir, 'big_250k.parquet');

      // Generate a real 250,000-row Parquet file in Python using Polars (takes ~150ms)
      const genScript = path.join(dir, 'gen_big.py');
      fs.writeFileSync(
        genScript,
        `
import polars as pl
n = 250_000
regions = ["North", "South", "East", "West"]
df = pl.DataFrame({
    "order_date": [f"2025-{(i % 12) + 1:02d}-{(i % 28) + 1:02d}" for i in range(n)],
    "region": [regions[i % 4] for i in range(n)],
    "revenue": [float((i % 100) + 1) for i in range(n)],
    "units": [(i % 5) + 1 for i in range(n)],
})
df.write_parquet(${JSON.stringify(bigParquetPath)}, compression="zstd")
`,
        'utf8',
      );
      execFileSync(resolvePythonExecutable(), [genScript], { timeout: 30_000 });
      expect(fs.existsSync(bigParquetPath)).toBe(true);

      const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });
      try {
        // Warm up persistent worker
        const ping = await getSharedDuckDbWorker().ping();
        expect(ping.ok).toBe(true);

        const pqBuf = fs.readFileSync(bigParquetPath);
        const uploadRes = await request(app)
          .post('/api/datasets/upload')
          .attach('file', pqBuf, 'big_250k.parquet')
          .field('name', 'Big 250k Orders')
          .expect(201);

        const ds = uploadRes.body.dataset;
        expect(ds.storageFormat).toBe('parquet');
        expect(ds.rowCount).toBe(250_000);
        expect(ds.suggestions.length).toBeGreaterThan(0);

        // Bar query over all 250,000 rows directly in DuckDB
        const t0 = Date.now();
        const barRes = await request(app)
          .post(`/api/datasets/${ds.id}/query`)
          .send({
            config: {
              chartType: 'bar',
              title: 'Revenue by Region',
              xColumn: 'region',
              yColumn: 'revenue',
              aggregation: 'sum',
            },
          })
          .expect(200);
        const queryMs = Date.now() - t0;
        expect(barRes.body.filteredRowCount).toBe(250_000);
        expect(barRes.body.categories).toHaveLength(4);
        // Average of 1..100 is 50.5 -> 250,000 * 50.5 = 12,625,000 total across 4 regions
        const totalRev = (barRes.body.series[0].values as number[]).reduce((a, b) => a + b, 0);
        expect(Math.round(totalRev)).toBe(12_625_000);
        expect(queryMs).toBeLessThan(5_000);

        // KPI with filter
        const kpiRes = await request(app)
          .post(`/api/datasets/${ds.id}/query`)
          .send({
            config: {
              chartType: 'kpi',
              title: 'North Revenue',
              yColumn: 'revenue',
              aggregation: 'sum',
            },
            filters: [{ column: 'region', operator: 'eq', value: 'North' }],
          })
          .expect(200);
        expect(kpiRes.body.filteredRowCount).toBe(62_500);

        // Histogram + Column values + Paginated rows
        const histRes = await request(app)
          .post(`/api/datasets/${ds.id}/query`)
          .send({
            config: {
              chartType: 'histogram',
              title: 'Revenue Distribution',
              xColumn: 'revenue',
              aggregation: 'count',
              binCount: 10,
            },
          })
          .expect(200);
        expect(histRes.body.histogramBins).toHaveLength(10);

        const colVals = await request(app)
          .get(`/api/datasets/${ds.id}/columns/region/values`)
          .expect(200);
        expect(colVals.body.values).toHaveLength(4);

        const rowsRes = await request(app)
          .get(`/api/datasets/${ds.id}/rows?page=1&pageSize=10`)
          .expect(200);
        expect(rowsRes.body.totalRows).toBe(250_000);
        expect(rowsRes.body.rows).toHaveLength(10);
      } finally {
        appDb.close();
      }
    },
    30_000,
  );

  it('auto-detects PII, masks rows by default, and persists Data Dictionary & schema overrides', async () => {
    const dir = makeTempDir();
    const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });

    try {
      const csv = [
        'customer_id,customer_email,phone,secret_note,amount',
        'C1,alice@example.com,555-123-4567,VIP-alpha,120.5',
        'C2,bob@company.org,555-987-6543,VIP-beta,240.0',
      ].join('\n');

      const uploaded = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(csv, 'utf8'), 'customers.csv')
        .field('name', 'Customers')
        .expect(201);

      const ds = uploaded.body.dataset;
      const emailCol = ds.columns.find((c: { name: string }) => c.name === 'customer_email');
      const phoneCol = ds.columns.find((c: { name: string }) => c.name === 'phone');
      expect(emailCol?.isPii).toBe(true);
      expect(emailCol?.piiType).toBe('email');
      expect(phoneCol?.isPii).toBe(true);

      // Default rows endpoint masks PII
      const maskedRows = await request(app).get(`/api/datasets/${ds.id}/rows`).expect(200);
      expect(maskedRows.body.rows[0].customer_email).toBe('a***@example.com');
      expect(maskedRows.body.rows[0].phone).toBe('***-***-4567');

      // Explicit ?maskPii=false reveals raw values when requested
      const rawRows = await request(app)
        .get(`/api/datasets/${ds.id}/rows?maskPii=false`)
        .expect(200);
      expect(rawRows.body.rows[0].customer_email).toBe('alice@example.com');

      // Persist Data Dictionary overrides + manual PII tag on secret_note
      const patched = await request(app)
        .patch(`/api/datasets/${ds.id}/columns/metadata`)
        .send({
          columns: {
            amount: {
              alias: 'Gross Spend',
              description: 'Total billed customer spend in EUR',
              numberFormatOverride: 'currency',
              currencySymbolOverride: '€',
            },
            secret_note: {
              isPii: true,
              piiType: 'custom',
            },
          },
        })
        .expect(200);

      const updatedAmount = patched.body.dataset.columns.find(
        (c: { name: string }) => c.name === 'amount',
      );
      expect(updatedAmount.alias).toBe('Gross Spend');
      expect(updatedAmount.description).toContain('EUR');
      expect(updatedAmount.numberFormat).toBe('currency');
      expect(updatedAmount.currencySymbol).toBe('€');

      const maskedAfterTag = await request(app).get(`/api/datasets/${ds.id}/rows`).expect(200);
      expect(maskedAfterTag.body.rows[0].secret_note).toBe('[REDACTED_PII]');
    } finally {
      appDb.close();
    }
  });

  it('runs zero-token DuckDB Data Quality Scan detecting duplicates, outliers, casing drift, PII, and cross-dataset join keys', async () => {
    const dir = makeTempDir();
    const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });

    try {
      const ordersCsv = [
        'order_id,customer_id,region,contact_email,amount',
        '1,C1,North,a@acme.io,100',
        '1,C1,North,a@acme.io,100', // exact duplicate!
        '2,C2, north ,b@acme.io,110', // whitespace + casing variant!
        '3,C3,NORTH,c@acme.io,105',
        '4,C1,South,a@acme.io,95',
        '5,C2,South,b@acme.io,102',
        '6,C3,North,c@acme.io,98',
        '7,C1,South,a@acme.io,108',
        '8,C2,North,b@acme.io,99',
        '9,C3,South,c@acme.io,99999', // extreme IQR outlier!
      ].join('\n');

      const customersCsv = [
        'customer_id,tier',
        'C1,Enterprise',
        'C2,Pro',
        'C3,Starter',
      ].join('\n');

      const ordersRes = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(ordersCsv, 'utf8'), 'orders.csv')
        .field('name', 'Dirty Orders')
        .expect(201);
      await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(customersCsv, 'utf8'), 'customers.csv')
        .field('name', 'Customers')
        .expect(201);

      const ordersId = ordersRes.body.dataset.id as string;
      const scanRes = await request(app)
        .post(`/api/datasets/${ordersId}/quality-scan`)
        .expect(200);

      const report = scanRes.body.report;
      expect(report.rowCount).toBe(10);
      expect(report.exactDuplicateRows).toBe(1);
      expect(report.overallScore).toBeLessThan(100);
      expect(report.piiColumns.some((p: { column: string }) => p.column === 'contact_email')).toBe(
        true,
      );

      const amountReport = report.columns.find((c: { column: string }) => c.column === 'amount');
      expect(amountReport.outlierCount).toBeGreaterThanOrEqual(1);

      const regionReport = report.columns.find((c: { column: string }) => c.column === 'region');
      expect(regionReport.casingVariantCount).toBeGreaterThanOrEqual(1);

      expect(
        report.candidateJoinKeys.some(
          (jk: { sourceColumn: string; targetColumn: string; targetDatasetName: string }) =>
            jk.sourceColumn === 'customer_id' &&
            jk.targetColumn === 'customer_id' &&
            jk.targetDatasetName === 'Customers',
        ),
      ).toBe(true);
    } finally {
      appDb.close();
    }
  }, 25_000);
});
