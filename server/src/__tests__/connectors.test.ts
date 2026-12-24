import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppDatabase } from '../db/database.js';
import { AnalyticsRepository } from '../db/repository.js';
import { IngestionService } from '../services/ingestion.js';
import {
  inspectUploadedFile,
  parseCsvText,
  parseJsonText,
  parseUploadedFile,
} from '../services/connectors/fileConnector.js';
import {
  fetchUrlData,
  resolveGoogleSheetsUrl,
} from '../services/connectors/urlConnector.js';
import {
  fetchSqlSource,
  inspectSqlSource,
  validateReadOnlySql,
} from '../services/connectors/sqlConnector.js';

describe('Connectors, Storage, and Ingestion', () => {
  let tmpDir: string;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-step2-'));
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('parses CSV with automatic comma and semicolon delimiter detection', () => {
    const semiCsv = '\uFEFFDate;Region;Sales\n2025-01-01;EMEA;1200\n2025-02-01;APAC;1500';
    const res = parseCsvText(semiCsv);
    expect(res.delimiter).toBe(';');
    expect(res.rows).toHaveLength(2);
    expect(res.rows[0]?.Region).toBe('EMEA');
  });

  it('inspects and parses multi-sheet Excel (.xlsx) files', async () => {
    const wb = new ExcelJS.Workbook();
    const s1 = wb.addWorksheet('Summary');
    s1.addRow(['KPI', 'Value']);
    s1.addRow(['Total', 999]);

    const s2 = wb.addWorksheet('Sales');
    s2.addRow(['Month', 'Product', 'Revenue']);
    s2.addRow(['2025-01-01', 'Alpha', 420]);
    s2.addRow(['2025-02-01', 'Beta', 680]);

    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    const preview = await inspectUploadedFile('quarterly.xlsx', buffer);
    expect(preview.sheets).toEqual(['Summary', 'Sales']);
    expect(preview.selectedSheet).toBe('Summary');

    const salesParsed = await parseUploadedFile('quarterly.xlsx', buffer, { sheetName: 'Sales' });
    expect(salesParsed.selectedSheet).toBe('Sales');
    expect(salesParsed.rows).toHaveLength(2);
    expect(salesParsed.rows[1]?.Product).toBe('Beta');
    expect(salesParsed.rows[1]?.Revenue).toBe(680);
  });

  it('parses nested JSON with auto-discovery, dot-paths, flattening, and NDJSON', () => {
    const payload = JSON.stringify({
      meta: { ok: true },
      data: {
        items: [
          { id: 1, customer: { name: 'Acme', tier: 'Pro' }, amount: 250 },
          { id: 2, customer: { name: 'Globex', tier: 'Free' }, amount: 80 },
        ],
      },
    });

    const autoRows = parseJsonText(payload);
    expect(autoRows).toHaveLength(2);
    expect(autoRows[0]?.['customer.tier']).toBe('Pro');

    const pathRows = parseJsonText(payload, { jsonPath: '$.data.items' });
    expect(pathRows).toHaveLength(2);

    const ndjson = '{"city":"Athens","score":9}\n{"city":"Berlin","score":8}';
    expect(parseJsonText(ndjson)).toHaveLength(2);
  });

  it('rewrites Google Sheets links into CSV export URLs cleanly', () => {
    const editLink =
      'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit?usp=sharing#gid=12345';
    const resolved = resolveGoogleSheetsUrl(editLink);
    expect(resolved.isGoogleSheet).toBe(true);
    expect(resolved.resolvedUrl).toBe(
      'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/export?format=csv&gid=12345',
    );
  });

  it('fetches JSON/CSV over HTTP with custom headers, encrypts secrets, and refreshes live data', async () => {
    let version = 1;
    let receivedAuth: string | undefined;

    const server = http.createServer((req, res) => {
      receivedAuth = req.headers.authorization;
      if (req.url === '/api/metrics') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            results: [
              { date: '2025-01-01', channel: 'Web', revenue: 100 * version },
              { date: '2025-02-01', channel: 'Mobile', revenue: 200 * version },
            ],
          }),
        );
        return;
      }
      if (req.url === '/page') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<!DOCTYPE html><html><body>Login</body></html>');
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    const appDb = new AppDatabase({
      dbPath: path.join(tmpDir, 'app.db'),
      dataDir: tmpDir,
    });
    const repo = new AnalyticsRepository(appDb);
    const ingestion = new IngestionService(appDb, repo);

    const prevAllowPrivate = process.env.PRISM_ALLOW_PRIVATE_URLS;
    process.env.PRISM_ALLOW_PRIVATE_URLS = 'true';

    try {
      const url = `http://127.0.0.1:${port}/api/metrics`;
      const fetched = await fetchUrlData({
        url,
        format: 'auto',
        headers: { Authorization: 'Bearer super-secret-token' },
      });

      expect(receivedAuth).toBe('Bearer super-secret-token');
      expect(fetched.detectedFormat).toBe('json');
      expect(fetched.rows).toHaveLength(2);

      const dataset = ingestion.createDatasetFromRows({
        name: 'API Metrics',
        sourceType: 'url',
        sourceSubtype: fetched.sourceSubtype,
        sourceConfig: {
          url,
          format: 'auto',
          headers: { Authorization: 'Bearer super-secret-token' },
        },
        sourceSummary: 'URL (JSON) • 127.0.0.1',
        rawRows: fetched.rows,
      });

      // Secret header MUST be redacted on public detail object
      const headers = dataset.sourceConfig.headers as Record<string, string>;
      expect(headers.Authorization).toBe('••••••••');
      expect(dataset.suggestions.length).toBeGreaterThan(0);

      // Update upstream payload and refresh dataset
      version = 3;
      const refreshed = await ingestion.refreshDataset(dataset.id);
      const revCol = refreshed.columns.find((c) => c.name === 'revenue');
      expect(revCol?.sum).toBe(900);

      // HTML page must be rejected with clear error
      await expect(
        fetchUrlData({ url: `http://127.0.0.1:${port}/page`, format: 'auto' }),
      ).rejects.toThrow(/HTML webpage/i);
    } finally {
      if (prevAllowPrivate === undefined) {
        delete process.env.PRISM_ALLOW_PRIVATE_URLS;
      } else {
        process.env.PRISM_ALLOW_PRIVATE_URLS = prevAllowPrivate;
      }
      appDb.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('enforces read-only SQL validation and connects to a local SQLite database', async () => {
    // Reject dangerous queries
    expect(() => validateReadOnlySql('DROP TABLE users')).toThrow(/SELECT/i);
    expect(() => validateReadOnlySql('SELECT 1; DELETE FROM users')).toThrow(/Multiple SQL/i);
    expect(() => validateReadOnlySql('SELECT * FROM t; -- ok\nINSERT INTO t VALUES (1)')).toThrow();
    expect(() => validateReadOnlySql('PRAGMA user_version = 1')).toThrow(/SELECT/i);
    expect(() =>
      validateReadOnlySql('WITH cte AS (SELECT 1 AS a) DELETE FROM orders'),
    ).toThrow(/DELETE/i);

    // Allow clean SELECT and CTE queries (including keywords inside string literals!)
    expect(validateReadOnlySql("SELECT 'DROP TABLE' AS label, amount FROM orders;")).toContain(
      'SELECT',
    );

    // Build a temporary external SQLite database
    const extDbPath = path.join(tmpDir, 'external.sqlite');
    const extDb = new DatabaseSync(extDbPath);
    extDb.exec(`
      CREATE TABLE orders (id INTEGER PRIMARY KEY, region TEXT, total REAL);
      INSERT INTO orders (region, total) VALUES ('North', 120.5), ('South', 89.5), ('North', 200);
      CREATE VIEW region_totals AS SELECT region, SUM(total) AS total FROM orders GROUP BY region;
    `);
    extDb.close();

    const inspected = await inspectSqlSource(
      { engine: 'sqlite', sqlitePath: extDbPath, mode: 'table' },
      tmpDir,
    );
    expect(inspected.tables.map((t) => t.name)).toEqual(['orders', 'region_totals']);

    const tableRows = await fetchSqlSource(
      { engine: 'sqlite', sqlitePath: extDbPath, mode: 'table', tableName: 'orders' },
      tmpDir,
    );
    expect(tableRows).toHaveLength(3);

    const queryRows = await fetchSqlSource(
      {
        engine: 'sqlite',
        sqlitePath: extDbPath,
        mode: 'query',
        sqlQuery: 'WITH agg AS (SELECT region, SUM(total) AS rev FROM orders GROUP BY region) SELECT * FROM agg ORDER BY rev DESC',
      },
      tmpDir,
    );
    expect(queryRows).toHaveLength(2);
    expect(queryRows[0]?.region).toBe('North');
    expect(queryRows[0]?.rev).toBe(320.5);
  });
});
