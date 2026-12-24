import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { resolvePythonExecutable } from '../services/curation/pythonBridge.js';
import { getSharedDuckDbWorker, shutdownSharedDuckDbWorker } from '../services/duckdbBridge.js';
import {
  QueryLabValidationError,
  validateDuckDbReadOnlySql,
} from '../services/queryLabService.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-phase5-'));
  tempDirs.push(dir);
  return dir;
}

function writeParquetFromCsv(dir: string, csvPath: string, parquetPath: string): void {
  const scriptPath = path.join(dir, `to_pq_${Math.random().toString(36).slice(2, 8)}.py`);
  fs.writeFileSync(
    scriptPath,
    `
import polars as pl
df = pl.read_csv(${JSON.stringify(csvPath)}, try_parse_dates=True)
df.write_parquet(${JSON.stringify(parquetPath)}, compression="zstd")
`,
    'utf8',
  );
  execFileSync(resolvePythonExecutable(), [scriptPath], { timeout: 30_000 });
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

describe('Phase 5 — SQL / DuckDB Query Lab & Live Multi-Dataset Joins', () => {
  it('blocks write SQL, multi-statements, and DuckDB file/system/network escape functions', async () => {
    const forbidden = [
      'DROP TABLE orders',
      'DELETE FROM orders WHERE id = 1',
      'INSERT INTO orders VALUES (1, 2)',
      'SELECT 1; DROP TABLE orders',
      "SELECT * FROM read_csv('/etc/passwd')",
      "SELECT * FROM read_parquet('secret.parquet')",
      "SELECT * FROM read_json_auto('secret.json')",
      "SELECT * FROM 'secret.parquet'",
      "SELECT * FROM orders JOIN 'other.csv' ON 1=1",
      'SELECT * FROM duckdb_secrets()',
      'SELECT * FROM duckdb_settings()',
      "SELECT getenv('PATH')",
      "SELECT * FROM glob('*')",
      "SELECT * FROM sqlite_scan('analytics.db', 'ai_settings')",
    ];

    for (const sql of forbidden) {
      expect(() => validateDuckDbReadOnlySql(sql)).toThrow(QueryLabValidationError);
    }

    // Engine-level defense in depth: even calling the DuckDB worker directly cannot read unregistered files
    const dir = makeTempDir();
    const secretCsv = path.join(dir, 'secret.csv');
    const secretPq = path.join(dir, 'secret.parquet');
    fs.writeFileSync(secretCsv, 'secret\ntop_secret_token\n', 'utf8');
    writeParquetFromCsv(dir, secretCsv, secretPq);

    const worker = getSharedDuckDbWorker();
    await expect(
      worker.queryLab({
        sql: `SELECT * FROM read_parquet('${secretPq.replace(/\\/g, '/')}')`,
        datasets: [],
        limit: 10,
      }),
    ).rejects.toThrow();
  });

  it('executes live cross-dataset joins across Parquet and SQLite datasets with CTEs and row limits', async () => {
    const dir = makeTempDir();
    const ordersCsv = [
      'order_id,customer_id,amount,order_date',
      '101,C1,250,2025-01-10',
      '102,C2,400,2025-01-12',
      '103,C1,150,2025-02-05',
      '104,C3,600,2025-02-20',
    ].join('\n');
    const ordersCsvPath = path.join(dir, 'orders.csv');
    const ordersPqPath = path.join(dir, 'orders.parquet');
    fs.writeFileSync(ordersCsvPath, ordersCsv, 'utf8');
    writeParquetFromCsv(dir, ordersCsvPath, ordersPqPath);

    const customersCsv = [
      'customer_id,name,segment',
      'C1,Acme Corp,Enterprise',
      'C2,Bright LLC,SMB',
      'C3,Cobalt Inc,Enterprise',
    ].join('\n');

    const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });
    try {
      const ordersRes = await request(app)
        .post('/api/datasets/upload')
        .attach('file', fs.readFileSync(ordersPqPath), 'orders.parquet')
        .field('name', 'Orders')
        .expect(201);
      expect(ordersRes.body.dataset.storageFormat).toBe('parquet');

      const custRes = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(customersCsv, 'utf8'), 'customers.csv')
        .field('name', 'Customers')
        .expect(201);
      expect(custRes.body.dataset.storageFormat).toBe('sqlite');

      // Catalog lists both Parquet and SQLite tables with clean SQL names
      const tablesRes = await request(app).get('/api/query-lab/tables').expect(200);
      expect(tablesRes.body.tables).toHaveLength(2);
      const sqlNames = (tablesRes.body.tables as Array<{ sqlName: string }>).map((t) => t.sqlName);
      expect(sqlNames).toEqual(['orders', 'customers']);

      // Cross-storage CTE + JOIN + GROUP BY
      const execRes = await request(app)
        .post('/api/query-lab/execute')
        .send({
          sql: `
            WITH enriched AS (
              SELECT o.order_id, o.amount, c.segment
              FROM orders o
              INNER JOIN customers c ON o.customer_id = c.customer_id
            )
            SELECT segment, SUM(amount) AS total_revenue, COUNT(*) AS order_count
            FROM enriched
            GROUP BY segment
            ORDER BY total_revenue DESC
          `,
          limit: 100,
        })
        .expect(200);

      expect(execRes.body.truncated).toBe(false);
      expect(execRes.body.rowCount).toBe(2);
      expect(execRes.body.rows[0]).toEqual({
        segment: 'Enterprise',
        total_revenue: 1000,
        order_count: 3,
      });
      expect(execRes.body.rows[1]).toEqual({
        segment: 'SMB',
        total_revenue: 400,
        order_count: 1,
      });

      // Truncation check when limit < total rows
      const truncRes = await request(app)
        .post('/api/query-lab/execute')
        .send({ sql: 'SELECT * FROM orders ORDER BY order_id', limit: 2 })
        .expect(200);
      expect(truncRes.body.rowCount).toBe(2);
      expect(truncRes.body.truncated).toBe(true);

      // API rejects malicious SQL with 400
      await request(app)
        .post('/api/query-lab/execute')
        .send({ sql: 'DROP TABLE orders' })
        .expect(400);
    } finally {
      appDb.close();
    }
  });

  it('auto-detects cross-dataset relationships, generates executable JOIN SQL, and persists saved queries', async () => {
    const dir = makeTempDir();
    const ordersCsv = [
      'order_id,customer_id,amount',
      '1,10,120',
      '2,20,300',
      '3,10,80',
    ].join('\n');
    const customersCsv = [
      'customer_id,company,region',
      '10,Alpha,North',
      '20,Beta,South',
    ].join('\n');

    const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });
    try {
      const oUpload = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(ordersCsv, 'utf8'), 'orders.csv')
        .field('name', 'Sales Orders')
        .expect(201);
      const cUpload = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(customersCsv, 'utf8'), 'customers.csv')
        .field('name', 'Accounts')
        .expect(201);

      // Auto-detect relationship
      const suggestRes = await request(app)
        .post('/api/query-lab/relationships/suggest')
        .expect(200);
      expect(suggestRes.body.suggestions.length).toBeGreaterThanOrEqual(1);
      const top = suggestRes.body.suggestions[0];
      expect(top.leftColumn).toBe('customer_id');
      expect(top.rightColumn).toBe('customer_id');
      expect(top.overlapRatio).toBe(1);

      // Save relationship
      const relRes = await request(app)
        .post('/api/query-lab/relationships')
        .send({
          name: 'Orders to Accounts',
          leftDatasetId: oUpload.body.dataset.id,
          leftColumn: 'customer_id',
          rightDatasetId: cUpload.body.dataset.id,
          rightColumn: 'customer_id',
          joinType: 'inner',
        })
        .expect(201);
      const relId = relRes.body.relationship.id as string;

      // Once saved, suggestRelationships should not re-suggest the same pair
      const suggestAgain = await request(app)
        .post('/api/query-lab/relationships/suggest')
        .expect(200);
      expect(suggestAgain.body.suggestions).toHaveLength(0);

      // Generate JOIN SQL and run it directly!
      const genRes = await request(app)
        .post('/api/query-lab/relationships/generate-sql')
        .send({ relationshipIds: [relId] })
        .expect(200);
      expect(genRes.body.sql).toContain('INNER JOIN');

      const runGen = await request(app)
        .post('/api/query-lab/execute')
        .send({ sql: genRes.body.sql })
        .expect(200);
      expect(runGen.body.rowCount).toBe(3);
      expect(runGen.body.columns.some((c: { name: string }) => c.name === 'company')).toBe(true);

      // Saved Query CRUD
      const createdQ = await request(app)
        .post('/api/query-lab/saved')
        .send({ name: 'Joined Orders', sql: genRes.body.sql })
        .expect(201);
      const qId = createdQ.body.query.id as string;

      const listedQ = await request(app).get('/api/query-lab/saved').expect(200);
      expect(listedQ.body.queries).toHaveLength(1);

      await request(app)
        .patch(`/api/query-lab/saved/${qId}`)
        .send({ name: 'Joined Orders v2' })
        .expect(200);

      await request(app).delete(`/api/query-lab/saved/${qId}`).expect(204);
      await request(app).delete(`/api/query-lab/relationships/${relId}`).expect(204);
    } finally {
      appDb.close();
    }
  });

  it('materializes re-refreshable virtual Parquet datasets and pins query results to dashboards', async () => {
    const dir = makeTempDir();
    const ordersCsv = ['order_id,cust_id,amount', '1,A,100', '2,B,200'].join('\n');
    const custCsvV1 = ['cust_id,tier', 'A,Standard', 'B,Standard'].join('\n');
    const custCsvV2 = ['cust_id,tier', 'A,VIP', 'B,VIP'].join('\n');

    const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });
    try {
      await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(ordersCsv, 'utf8'), 'orders.csv')
        .field('name', 'Orders')
        .expect(201);
      const custUpload = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(custCsvV1, 'utf8'), 'customers.csv')
        .field('name', 'Customers')
        .expect(201);
      const custId = custUpload.body.dataset.id as string;

      const joinSql = `
        SELECT o.order_id, o.amount, c.tier
        FROM orders o
        INNER JOIN customers c ON o.cust_id = c.cust_id
      `;

      // Materialize as Virtual Parquet Dataset
      const matRes = await request(app)
        .post('/api/query-lab/materialize')
        .send({ name: 'Joined View', sql: joinSql })
        .expect(201);
      const virtualDs = matRes.body.dataset;
      expect(virtualDs.sourceType).toBe('virtual');
      expect(virtualDs.sourceSubtype).toBe('query_lab');
      expect(virtualDs.storageFormat).toBe('parquet');
      expect(virtualDs.rowCount).toBe(2);

      // Query chart directly on the materialized virtual dataset
      const chartV1 = await request(app)
        .post(`/api/datasets/${virtualDs.id}/query`)
        .send({
          config: {
            chartType: 'bar',
            title: 'Revenue by Tier',
            xColumn: 'tier',
            yColumn: 'amount',
            aggregation: 'sum',
          },
        })
        .expect(200);
      expect(chartV1.body.categories).toEqual(['Standard']);
      expect(chartV1.body.series[0].values).toEqual([300]);

      // Update underlying Customers file, then refresh the virtual dataset!
      await request(app)
        .post(`/api/datasets/${custId}/replace-file`)
        .attach('file', Buffer.from(custCsvV2, 'utf8'), 'customers_v2.csv')
        .expect(200);

      const refreshed = await request(app)
        .post(`/api/datasets/${virtualDs.id}/refresh`)
        .expect(200);
      expect(refreshed.body.dataset.rowCount).toBe(2);

      const chartV2 = await request(app)
        .post(`/api/datasets/${virtualDs.id}/query`)
        .send({
          config: {
            chartType: 'bar',
            title: 'Revenue by Tier',
            xColumn: 'tier',
            yColumn: 'amount',
            aggregation: 'sum',
          },
        })
        .expect(200);
      expect(chartV2.body.categories).toEqual(['VIP']);
      expect(chartV2.body.series[0].values).toEqual([300]);

      // Pin query result directly to a new Dashboard
      const pinRes = await request(app)
        .post('/api/query-lab/pin')
        .send({
          name: 'Tier Summary View',
          sql: 'SELECT c.tier, SUM(o.amount) AS total_amount FROM orders o INNER JOIN customers c ON o.cust_id = c.cust_id GROUP BY c.tier',
          newDashboardName: 'Query Lab Board',
          widgetTitle: 'Pinned Tier Revenue',
        })
        .expect(201);

      expect(pinRes.body.dashboard.name).toBe('Query Lab Board');
      expect(pinRes.body.dashboard.widgets).toHaveLength(1);
      expect(pinRes.body.widget.title).toBe('Pinned Tier Revenue');
      expect(pinRes.body.dataset.sourceType).toBe('virtual');
    } finally {
      appDb.close();
    }
  });
});
