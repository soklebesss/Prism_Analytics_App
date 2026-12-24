import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { getSharedDuckDbWorker, shutdownSharedDuckDbWorker } from '../services/duckdbBridge.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-phase8-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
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

/**
 * Generates a rich synthetic sales dataset with:
 * - 16 quarters (2022-Q1..2025-Q4) with linear trend + 4-quarter seasonal wave
 * - Exact linear relationship: profit = 0.4 * revenue + 20 (for OLS R^2 = 1.0)
 * - Exact categorical drivers across region & channel
 */
function buildSyntheticAnalyticsCsv(): string {
  const rows: string[] = ['order_date,region,channel,ad_spend,revenue,profit'];
  const seasonal = [40, -10, -30, 0];
  let qIdx = 0;
  for (let yr = 2022; yr <= 2025; yr++) {
    for (let q = 0; q < 4; q++) {
      const month = String(q * 3 + 1).padStart(2, '0');
      const d = `${yr}-${month}-15`;
      const baseQ = 200 + 12 * qIdx + seasonal[q]!;
      // Split across 3 regions with deliberate shift in 2025-Q4 vs 2025-Q3
      const isLast = yr === 2025 && q === 3;
      const split = isLast
        ? [
            { region: 'North', channel: 'Direct', rev: baseQ * 0.6 },
            { region: 'South', channel: 'Partner', rev: baseQ * 0.2 },
            { region: 'West', channel: 'Online', rev: baseQ * 0.2 },
          ]
        : [
            { region: 'North', channel: 'Direct', rev: baseQ * 0.4 },
            { region: 'South', channel: 'Partner', rev: baseQ * 0.35 },
            { region: 'West', channel: 'Online', rev: baseQ * 0.25 },
          ];
      for (const s of split) {
        const rev = Number(s.rev.toFixed(2));
        const spend = Number((rev * 0.25).toFixed(2));
        const profit = Number((0.4 * rev + 20).toFixed(2));
        rows.push(`${d},${s.region},${s.channel},${spend},${rev},${profit}`);
      }
      qIdx++;
    }
  }
  return rows.join('\n');
}

function buildAnomalyCsv(): string {
  const rows: string[] = ['event_date,revenue'];
  for (let day = 1; day <= 18; day++) {
    const d = `2026-03-${String(day).padStart(2, '0')}`;
    let rev = 100 + ((day % 3) - 1) * 2;
    if (day === 11) rev = 340; // injected spike
    if (day === 15) rev = 10; // injected drop
    rows.push(`${d},${rev}`);
  }
  return rows.join('\n');
}

describe('Phase 8 — Diagnostic & Predictive Analytics Suite (Deterministic Python/DuckDB)', () => {
  it('runs Forecasting, Key Drivers, Correlations/OLS, and Anomalies with identical SQLite & Parquet parity', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'test.db');
    const { app, appDb, repo } = createApp({ dataDir: dir, dbPath });

    try {
      // 1. Upload CSV -> SQLite dataset
      const csvBuf = Buffer.from(buildSyntheticAnalyticsCsv(), 'utf8');
      const sqRes = await request(app)
        .post('/api/datasets/upload')
        .attach('file', csvBuf, 'quarterly_sales.csv')
        .field('name', 'Sales SQLite')
        .expect(201);
      const sqId = sqRes.body.dataset.id as string;

      // 2. Snapshot SQLite table to real Parquet file & upload as native Parquet dataset
      const storedSq = repo.getStoredDataset(sqId)!;
      const pqFile = path.join(dir, 'quarterly_sales.parquet');
      await getSharedDuckDbWorker().snapshotSqliteToParquet({
        sqliteDbPath: dbPath,
        tableName: storedSq.tableName,
        columns: storedSq.columns,
        outputPath: pqFile,
      });
      const pqRes = await request(app)
        .post('/api/datasets/upload')
        .attach('file', fs.readFileSync(pqFile), 'quarterly_sales.parquet')
        .field('name', 'Sales Parquet')
        .expect(201);
      const pqId = pqRes.body.dataset.id as string;
      expect(pqRes.body.dataset.storageFormat).toBe('parquet');

      // A. Forecasting (SQLite vs Parquet parity + seasonal detection)
      const [fcSq, fcPq] = await Promise.all([
        request(app)
          .post(`/api/datasets/${sqId}/analyze/forecast`)
          .send({
            dateColumn: 'order_date',
            valueColumn: 'revenue',
            aggregation: 'sum',
            dateGranularity: 'quarter',
            horizon: 4,
          })
          .expect(200),
        request(app)
          .post(`/api/datasets/${pqId}/analyze/forecast`)
          .send({
            dateColumn: 'order_date',
            valueColumn: 'revenue',
            aggregation: 'sum',
            dateGranularity: 'quarter',
            horizon: 4,
          })
          .expect(200),
      ]);

      expect(fcSq.body.result.method).toBe('holt_winters_additive');
      expect(fcSq.body.result.seasonalPeriod).toBe(4);
      expect(fcSq.body.result.forecast).toHaveLength(4);
      expect(fcPq.body.result.method).toBe(fcSq.body.result.method);
      expect(fcPq.body.result.forecast[0].value).toBeCloseTo(fcSq.body.result.forecast[0].value, 2);

      // B. Key Drivers / Root-Cause Decomposition (exact sum-to-delta identity)
      const [drvSq, drvPq] = await Promise.all([
        request(app)
          .post(`/api/datasets/${sqId}/analyze/drivers`)
          .send({
            metricColumn: 'revenue',
            aggregation: 'sum',
            dateColumn: 'order_date',
            dateGranularity: 'quarter',
            baselinePeriod: '2025-Q3',
            comparisonPeriod: '2025-Q4',
          })
          .expect(200),
        request(app)
          .post(`/api/datasets/${pqId}/analyze/drivers`)
          .send({
            metricColumn: 'revenue',
            aggregation: 'sum',
            dateColumn: 'order_date',
            dateGranularity: 'quarter',
            baselinePeriod: '2025-Q3',
            comparisonPeriod: '2025-Q4',
          })
          .expect(200),
      ]);

      const dSq = drvSq.body.result;
      const dPq = drvPq.body.result;
      expect(dSq.totalDelta).toBeCloseTo(dPq.totalDelta, 2);
      expect(dSq.dimensions.length).toBeGreaterThanOrEqual(2);
      for (const dim of dSq.dimensions as Array<{
        dimension: string;
        contributors: Array<{ delta: number }>;
        otherDelta: number;
      }>) {
        const summed = dim.contributors.reduce((s, c) => s + c.delta, 0) + dim.otherDelta;
        expect(summed).toBeCloseTo(dSq.totalDelta, 2);
      }

      // Segment comparison mode also works cleanly
      const segRes = await request(app)
        .post(`/api/datasets/${sqId}/analyze/drivers`)
        .send({
          metricColumn: 'revenue',
          aggregation: 'avg',
          segmentColumn: 'region',
          baselineSegment: 'South',
          comparisonSegment: 'North',
        })
        .expect(200);
      expect(segRes.body.result.comparisonMode).toBe('segment');
      expect(segRes.body.result.baselineLabel).toBe('South');
      expect(segRes.body.result.comparisonLabel).toBe('North');

      // C. Correlations & OLS Linear Regression (profit = 0.4 * revenue + 20)
      const [corrSq, corrPq] = await Promise.all([
        request(app)
          .post(`/api/datasets/${sqId}/analyze/correlations`)
          .send({ method: 'pearson', xColumn: 'revenue', yColumn: 'profit' })
          .expect(200),
        request(app)
          .post(`/api/datasets/${pqId}/analyze/correlations`)
          .send({ method: 'pearson', xColumn: 'revenue', yColumn: 'profit' })
          .expect(200),
      ]);

      expect(corrSq.body.result.regression.slope).toBeCloseTo(0.4, 3);
      expect(corrSq.body.result.regression.intercept).toBeCloseTo(20, 2);
      expect(corrSq.body.result.regression.rSquared).toBeCloseTo(1.0, 4);
      expect(corrPq.body.result.regression.slope).toBeCloseTo(corrSq.body.result.regression.slope, 3);
      expect(corrPq.body.result.regression.rSquared).toBeCloseTo(1.0, 4);
    } finally {
      appDb.close();
    }
  }, 30_000);

  it('detects injected spikes & drops via /analyze/anomalies and attaches Chart Overlays (trendline, anomalies, forecast) across SQLite & Parquet', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'test.db');
    const { app, appDb, repo } = createApp({ dataDir: dir, dbPath });

    try {
      const upSq = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(buildAnomalyCsv(), 'utf8'), 'daily_metrics.csv')
        .field('name', 'Daily Metrics SQLite')
        .expect(201);
      const sqId = upSq.body.dataset.id as string;

      // Mirror as Parquet
      const stored = repo.getStoredDataset(sqId)!;
      const pqFile = path.join(dir, 'daily_metrics.parquet');
      await getSharedDuckDbWorker().snapshotSqliteToParquet({
        sqliteDbPath: dbPath,
        tableName: stored.tableName,
        columns: stored.columns,
        outputPath: pqFile,
      });
      const upPq = await request(app)
        .post('/api/datasets/upload')
        .attach('file', fs.readFileSync(pqFile), 'daily_metrics.parquet')
        .field('name', 'Daily Metrics Parquet')
        .expect(201);
      const pqId = upPq.body.dataset.id as string;

      // 1. Standalone Anomaly Detection endpoint
      const [anSq, anPq] = await Promise.all([
        request(app)
          .post(`/api/datasets/${sqId}/analyze/anomalies`)
          .send({ dateColumn: 'event_date', valueColumn: 'revenue', dateGranularity: 'day' })
          .expect(200),
        request(app)
          .post(`/api/datasets/${pqId}/analyze/anomalies`)
          .send({ dateColumn: 'event_date', valueColumn: 'revenue', dateGranularity: 'day' })
          .expect(200),
      ]);

      expect(anSq.body.result.anomalyCount).toBe(2);
      expect(anPq.body.result.anomalyCount).toBe(2);
      const periods = (anSq.body.result.anomalies as Array<{ period: string }>).map((a) => a.period).sort();
      expect(periods).toEqual(['2026-03-11', '2026-03-15']);

      // 2. Chart Query Overlays (showTrendline + showAnomalies + forecastHorizon) on BOTH SQLite & Parquet
      const overlayReq = {
        config: {
          chartType: 'line',
          title: 'Daily Revenue with Overlays',
          xColumn: 'event_date',
          yColumn: 'revenue',
          aggregation: 'sum',
          dateGranularity: 'day',
          sortBy: 'x_asc',
          showTrendline: true,
          showAnomalies: true,
          forecastHorizon: 3,
        },
      };

      const [qSq, qPq] = await Promise.all([
        request(app).post(`/api/datasets/${sqId}/query`).send(overlayReq).expect(200),
        request(app).post(`/api/datasets/${pqId}/query`).send(overlayReq).expect(200),
      ]);

      for (const body of [qSq.body, qPq.body]) {
        expect(body.trendline).toBeTruthy();
        expect(body.trendline.kind).toBe('category');
        expect(body.trendline.values).toHaveLength(18);
        expect(body.anomalies).toHaveLength(2);
        expect(body.forecastOverlay).toBeTruthy();
        expect(body.forecastOverlay.periods).toEqual(['2026-03-19', '2026-03-20', '2026-03-21']);
        expect(body.forecastOverlay.values).toHaveLength(3);
      }

      // 3. Validation guards return 400 cleanly
      await request(app)
        .post(`/api/datasets/${sqId}/analyze/forecast`)
        .send({ dateColumn: 'nonexistent_col', valueColumn: 'revenue' })
        .expect(400);

      await request(app)
        .post(`/api/datasets/${sqId}/analyze/correlations`)
        .send({ method: 'pearson' }) // only 1 numeric column in daily_metrics.csv
        .expect(400);
    } finally {
      appDb.close();
    }
  }, 30_000);
});
