import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { resolvePythonExecutable } from '../services/curation/pythonBridge.js';
import { shutdownSharedDuckDbWorker } from '../services/duckdbBridge.js';
import { compileFormula, FormulaValidationError } from '../services/formulaCompiler.js';
import type { ColumnProfile } from '@prism/shared';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-phase4-'));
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

describe('Phase 4 — Advanced BI Engine, Calculated Metrics, Funnels, Cohorts & What-If Scenarios', () => {
  it('validates formulas strictly via AST allowlist and blocks SQL injection & nested aggregates', () => {
    const cols: ColumnProfile[] = [
      {
        name: 'revenue',
        storageName: 'c_0',
        type: 'number',
        nonNullCount: 10,
        nullCount: 0,
        distinctCount: 10,
        sampleValues: [100],
      },
      {
        name: 'cost',
        storageName: 'c_1',
        type: 'number',
        nonNullCount: 10,
        nullCount: 0,
        distinctCount: 10,
        sampleValues: [40],
      },
      {
        name: 'Gross Margin Base',
        storageName: 'c_2',
        type: 'number',
        nonNullCount: 10,
        nullCount: 0,
        distinctCount: 10,
        sampleValues: [60],
      },
    ];

    const rowCompiled = compileFormula('(revenue - cost) * (1 + $price_lift)', cols, {
      price_lift: 0.2,
    });
    expect(rowCompiled.isAggregate).toBe(false);
    expect(rowCompiled.referencedColumns).toEqual(['revenue', 'cost']);
    expect(rowCompiled.referencedParameters).toEqual(['price_lift']);
    expect(rowCompiled.sqliteSql).toContain('0.2');
    expect(rowCompiled.duckdbSql).toContain('TRY_CAST("revenue" AS DOUBLE)');

    const aggCompiled = compileFormula(
      'SUM([Gross Margin Base]) / NULLIF(SUM(revenue), 0) * 100',
      cols,
    );
    expect(aggCompiled.isAggregate).toBe(true);
    expect(aggCompiled.referencedColumns).toEqual(['Gross Margin Base', 'revenue']);

    const badExpressions = [
      'revenue; DROP TABLE datasets',
      'revenue -- comment',
      'revenue /* block */',
      'SELECT revenue FROM datasets',
      'unknown_column + 5',
      'EVAL(revenue)',
      'SUM(SUM(revenue))',
      "revenue + '1'",
      'IF(revenue, 1, 0)', // IF requires a comparison
    ];
    for (const bad of badExpressions) {
      expect(() => compileFormula(bad, cols)).toThrow(FormulaValidationError);
    }
  });

  it('computes exact percentiles (median, p90, p95, p99) & stddev with identical SQLite vs Parquet/DuckDB parity', async () => {
    const dir = makeTempDir();
    const csvLines = [
      'region,amount',
      'A,10',
      'A,20',
      'A,30',
      'A,40',
      'A,50',
      'B,60',
      'B,70',
      'B,80',
      'B,90',
      'B,100',
    ].join('\n');
    const csvPath = path.join(dir, 'pcts.csv');
    const pqPath = path.join(dir, 'pcts.parquet');
    fs.writeFileSync(csvPath, csvLines, 'utf8');
    writeParquetFromCsv(dir, csvPath, pqPath);

    const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });
    try {
      const csvUpload = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(csvLines, 'utf8'), 'pcts.csv')
        .field('name', 'Pcts SQLite')
        .expect(201);
      const pqUpload = await request(app)
        .post('/api/datasets/upload')
        .attach('file', fs.readFileSync(pqPath), 'pcts.parquet')
        .field('name', 'Pcts Parquet')
        .expect(201);

      const sqliteId = csvUpload.body.dataset.id as string;
      const parquetId = pqUpload.body.dataset.id as string;
      expect(pqUpload.body.dataset.storageFormat).toBe('parquet');

      const expectedOverall: Array<[string, number]> = [
        ['median', 55],
        ['p90', 91],
        ['p95', 95.5],
        ['p99', 99.1],
        ['stddev', 28.7228],
      ];

      for (const [agg, expected] of expectedOverall) {
        const [sqlRes, pqRes] = await Promise.all([
          request(app)
            .post(`/api/datasets/${sqliteId}/query`)
            .send({
              config: { chartType: 'kpi', title: agg, yColumn: 'amount', aggregation: agg },
            })
            .expect(200),
          request(app)
            .post(`/api/datasets/${parquetId}/query`)
            .send({
              config: { chartType: 'kpi', title: agg, yColumn: 'amount', aggregation: agg },
            })
            .expect(200),
        ]);

        expect(sqlRes.body.kpi.value).toBeCloseTo(expected, 3);
        expect(pqRes.body.kpi.value).toBeCloseTo(expected, 3);
      }

      // Grouped bar by region using median (A=30, B=80)
      const [sqlBar, pqBar] = await Promise.all([
        request(app)
          .post(`/api/datasets/${sqliteId}/query`)
          .send({
            config: {
              chartType: 'bar',
              title: 'Median by Region',
              xColumn: 'region',
              yColumn: 'amount',
              aggregation: 'median',
              sortBy: 'x_asc',
            },
          })
          .expect(200),
        request(app)
          .post(`/api/datasets/${parquetId}/query`)
          .send({
            config: {
              chartType: 'bar',
              title: 'Median by Region',
              xColumn: 'region',
              yColumn: 'amount',
              aggregation: 'median',
              sortBy: 'x_asc',
            },
          })
          .expect(200),
      ]);

      expect(sqlBar.body.categories).toEqual(['A', 'B']);
      expect(sqlBar.body.series[0].values).toEqual([30, 80]);
      expect(pqBar.body.categories).toEqual(['A', 'B']);
      expect(pqBar.body.series[0].values).toEqual([30, 80]);
    } finally {
      appDb.close();
    }
  });

  it('computes window transforms and KPI period-over-period (MoM & YoY) identically on SQLite and Parquet', async () => {
    const dir = makeTempDir();
    const csvLines = [
      'order_date,revenue',
      '2024-01-15,100',
      '2024-02-15,150',
      '2024-03-15,200',
      '2025-01-15,120',
      '2025-02-15,180',
      '2025-03-15,250',
    ].join('\n');
    const csvPath = path.join(dir, 'ts.csv');
    const pqPath = path.join(dir, 'ts.parquet');
    fs.writeFileSync(csvPath, csvLines, 'utf8');
    writeParquetFromCsv(dir, csvPath, pqPath);

    const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });
    try {
      const csvUpload = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(csvLines, 'utf8'), 'ts.csv')
        .field('name', 'TS SQLite')
        .expect(201);
      const pqUpload = await request(app)
        .post('/api/datasets/upload')
        .attach('file', fs.readFileSync(pqPath), 'ts.parquet')
        .field('name', 'TS Parquet')
        .expect(201);

      const ids = [csvUpload.body.dataset.id as string, pqUpload.body.dataset.id as string];

      for (const dsId of ids) {
        // Running total: [100, 250, 450, 570, 750, 1000]
        const rt = await request(app)
          .post(`/api/datasets/${dsId}/query`)
          .send({
            config: {
              chartType: 'line',
              title: 'Cumulative Revenue',
              xColumn: 'order_date',
              yColumn: 'revenue',
              aggregation: 'sum',
              dateGranularity: 'month',
              sortBy: 'x_asc',
              windowTransform: 'running_total',
            },
          })
          .expect(200);
        expect(rt.body.series[0].values).toEqual([100, 250, 450, 570, 750, 1000]);

        // Moving average (window=3): [100, 125, 150, 156.6667, 166.6667, 183.3333]
        const ma = await request(app)
          .post(`/api/datasets/${dsId}/query`)
          .send({
            config: {
              chartType: 'line',
              title: '3M Moving Avg',
              xColumn: 'order_date',
              yColumn: 'revenue',
              aggregation: 'sum',
              dateGranularity: 'month',
              sortBy: 'x_asc',
              windowTransform: 'moving_avg',
              movingAvgWindow: 3,
            },
          })
          .expect(200);
        expect(ma.body.series[0].values[0]).toBe(100);
        expect(ma.body.series[0].values[2]).toBe(150);
        expect(ma.body.series[0].values[5]).toBeCloseTo(183.3333, 3);

        // % of total: total=1000 -> [10, 15, 20, 12, 18, 25]
        const pct = await request(app)
          .post(`/api/datasets/${dsId}/query`)
          .send({
            config: {
              chartType: 'bar',
              title: 'Share of Total',
              xColumn: 'order_date',
              yColumn: 'revenue',
              aggregation: 'sum',
              dateGranularity: 'month',
              sortBy: 'x_asc',
              windowTransform: 'pct_of_total',
            },
          })
          .expect(200);
        expect(pct.body.yNumberFormat).toBe('percent');
        expect(pct.body.series[0].values).toEqual([10, 15, 20, 12, 18, 25]);

        // Period change & Period % change
        const delta = await request(app)
          .post(`/api/datasets/${dsId}/query`)
          .send({
            config: {
              chartType: 'bar',
              title: 'MoM Delta',
              xColumn: 'order_date',
              yColumn: 'revenue',
              aggregation: 'sum',
              dateGranularity: 'month',
              sortBy: 'x_asc',
              windowTransform: 'period_change',
            },
          })
          .expect(200);
        expect(delta.body.series[0].values).toEqual([null, 50, 50, -80, 60, 70]);

        // KPI Previous Period (2025-03 = 250 vs 2025-02 = 180 -> +70)
        const kpiPrev = await request(app)
          .post(`/api/datasets/${dsId}/query`)
          .send({
            config: {
              chartType: 'kpi',
              title: 'Revenue MoM',
              yColumn: 'revenue',
              aggregation: 'sum',
              dateGranularity: 'month',
              comparisonPeriod: 'previous_period',
            },
          })
          .expect(200);
        expect(kpiPrev.body.kpi.comparison).toMatchObject({
          mode: 'previous_period',
          currentPeriod: '2025-03',
          previousPeriod: '2025-02',
          currentValue: 250,
          previousValue: 180,
          delta: 70,
        });

        // KPI Year-over-Year (2025-03 = 250 vs 2024-03 = 200 -> +50, +25%)
        const kpiYoy = await request(app)
          .post(`/api/datasets/${dsId}/query`)
          .send({
            config: {
              chartType: 'kpi',
              title: 'Revenue YoY',
              yColumn: 'revenue',
              aggregation: 'sum',
              dateGranularity: 'month',
              comparisonPeriod: 'previous_year',
            },
          })
          .expect(200);
        expect(kpiYoy.body.kpi.comparison).toMatchObject({
          mode: 'previous_year',
          currentPeriod: '2025-03',
          previousPeriod: '2024-03',
          currentValue: 250,
          previousValue: 200,
          delta: 50,
          deltaPct: 25,
        });
      }
    } finally {
      appDb.close();
    }
  });

  it('persists calculated metrics, executes row/aggregate/What-If formulas on SQLite & Parquet, and saves dashboard parameters', async () => {
    const dir = makeTempDir();
    const csvLines = [
      'region,revenue,cost',
      'North,100,60',
      'North,200,100',
      'South,400,300',
    ].join('\n');
    const csvPath = path.join(dir, 'fin.csv');
    const pqPath = path.join(dir, 'fin.parquet');
    fs.writeFileSync(csvPath, csvLines, 'utf8');
    writeParquetFromCsv(dir, csvPath, pqPath);

    const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });
    try {
      const csvUpload = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(csvLines, 'utf8'), 'fin.csv')
        .field('name', 'Fin SQLite')
        .expect(201);
      const pqUpload = await request(app)
        .post('/api/datasets/upload')
        .attach('file', fs.readFileSync(pqPath), 'fin.parquet')
        .field('name', 'Fin Parquet')
        .expect(201);

      const ids = [csvUpload.body.dataset.id as string, pqUpload.body.dataset.id as string];

      for (const dsId of ids) {
        // Reject malicious SQL injection via API
        await request(app)
          .post(`/api/datasets/${dsId}/metrics`)
          .send({
            name: 'evil_metric',
            expression: 'revenue; DROP TABLE datasets',
          })
          .expect(400);

        // Create row-level metric: net_profit = revenue - cost
        const m1 = await request(app)
          .post(`/api/datasets/${dsId}/metrics`)
          .send({
            name: 'net_profit',
            label: 'Net Profit',
            expression: 'revenue - cost',
            numberFormat: 'currency',
            currencySymbol: '$',
          })
          .expect(201);
        expect(m1.body.metric.isAggregate).toBe(false);

        // Create aggregate ratio metric: gross_margin_pct
        const m2 = await request(app)
          .post(`/api/datasets/${dsId}/metrics`)
          .send({
            name: 'gross_margin_pct',
            label: 'Gross Margin %',
            expression: 'SUM(revenue - cost) / NULLIF(SUM(revenue), 0) * 100',
            numberFormat: 'percent',
          })
          .expect(201);
        expect(m2.body.metric.isAggregate).toBe(true);

        // Create What-If parameterized metric: projected_rev
        await request(app)
          .post(`/api/datasets/${dsId}/metrics`)
          .send({
            name: 'projected_rev',
            label: 'Projected Revenue',
            expression: 'revenue * (1 + $price_lift)',
            numberFormat: 'currency',
            currencySymbol: '$',
          })
          .expect(201);

        // Bar query on aggregate ratio metric:
        // North: (140 / 300) * 100 = 46.6667%, South: (100 / 400) * 100 = 25%
        const marginBar = await request(app)
          .post(`/api/datasets/${dsId}/query`)
          .send({
            config: {
              chartType: 'bar',
              title: 'Margin by Region',
              xColumn: 'region',
              yColumn: 'gross_margin_pct',
              aggregation: 'sum',
              sortBy: 'x_asc',
            },
          })
          .expect(200);
        expect(marginBar.body.categories).toEqual(['North', 'South']);
        expect(marginBar.body.yNumberFormat).toBe('percent');
        expect(marginBar.body.series[0].values[0]).toBeCloseTo(46.6667, 3);
        expect(marginBar.body.series[0].values[1]).toBe(25);

        // Row-level metric with extended agg (median of [40, 100, 100] = 100)
        const profitMedian = await request(app)
          .post(`/api/datasets/${dsId}/query`)
          .send({
            config: {
              chartType: 'kpi',
              title: 'Median Net Profit',
              yColumn: 'net_profit',
              aggregation: 'median',
            },
          })
          .expect(200);
        expect(profitMedian.body.kpi.value).toBe(100);

        // What-If parameter evaluation (total revenue = 700 -> +0% = 700, +25% = 875)
        const baseScenario = await request(app)
          .post(`/api/datasets/${dsId}/query`)
          .send({
            config: {
              chartType: 'kpi',
              title: 'Projected Rev',
              yColumn: 'projected_rev',
              aggregation: 'sum',
            },
            parameters: { price_lift: 0 },
          })
          .expect(200);
        expect(baseScenario.body.kpi.value).toBe(700);

        const liftScenario = await request(app)
          .post(`/api/datasets/${dsId}/query`)
          .send({
            config: {
              chartType: 'kpi',
              title: 'Projected Rev',
              yColumn: 'projected_rev',
              aggregation: 'sum',
            },
            parameters: { price_lift: 0.25 },
          })
          .expect(200);
        expect(liftScenario.body.kpi.value).toBe(875);

        // Update & delete metric lifecycle
        await request(app)
          .patch(`/api/datasets/${dsId}/metrics/${m1.body.metric.id}`)
          .send({ label: 'Updated Net Profit' })
          .expect(200);
        await request(app)
          .delete(`/api/datasets/${dsId}/metrics/${m1.body.metric.id}`)
          .expect(204);
      }

      // Dashboard What-If parameter persistence
      const dashRes = await request(app)
        .post('/api/dashboards')
        .send({ name: 'Scenario Board' })
        .expect(201);
      const dashId = dashRes.body.dashboard.id as string;

      const patchRes = await request(app)
        .patch(`/api/dashboards/${dashId}`)
        .send({
          parameters: [
            {
              id: 'prm-1',
              name: 'price_lift',
              label: 'Price Lift',
              defaultValue: 0.1,
              min: -0.5,
              max: 0.5,
              step: 0.05,
              unit: 'percent',
            },
          ],
        })
        .expect(200);
      expect(patchRes.body.dashboard.parameters).toHaveLength(1);
      expect(patchRes.body.dashboard.parameters[0].name).toBe('price_lift');

      const getDash = await request(app).get(`/api/dashboards/${dashId}`).expect(200);
      expect(getDash.body.dashboard.parameters[0].defaultValue).toBe(0.1);
    } finally {
      appDb.close();
    }
  });

  it('computes Funnel conversion/drop-off steps and Cohort retention matrices identically on SQLite & Parquet', async () => {
    const dir = makeTempDir();
    const funnelCsv = [
      'stage,users',
      'Purchase,100',
      'Visit,1000',
      'Checkout,250',
      'Signup,500',
    ].join('\n');
    const funnelCsvPath = path.join(dir, 'funnel.csv');
    const funnelPqPath = path.join(dir, 'funnel.parquet');
    fs.writeFileSync(funnelCsvPath, funnelCsv, 'utf8');
    writeParquetFromCsv(dir, funnelCsvPath, funnelPqPath);

    const cohortCsv = [
      'user_id,event_date',
      'u1,2025-01-05',
      'u2,2025-01-10',
      'u3,2025-01-20',
      'u1,2025-02-04',
      'u2,2025-02-14',
      'u4,2025-02-15',
      'u5,2025-02-22',
      'u1,2025-03-03',
      'u4,2025-03-19',
    ].join('\n');
    const cohortCsvPath = path.join(dir, 'cohort.csv');
    const cohortPqPath = path.join(dir, 'cohort.parquet');
    fs.writeFileSync(cohortCsvPath, cohortCsv, 'utf8');
    writeParquetFromCsv(dir, cohortCsvPath, cohortPqPath);

    const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });
    try {
      const [fSql, fPq, cSql, cPq] = await Promise.all([
        request(app)
          .post('/api/datasets/upload')
          .attach('file', Buffer.from(funnelCsv, 'utf8'), 'funnel.csv')
          .field('name', 'Funnel SQLite')
          .expect(201),
        request(app)
          .post('/api/datasets/upload')
          .attach('file', fs.readFileSync(funnelPqPath), 'funnel.parquet')
          .field('name', 'Funnel Parquet')
          .expect(201),
        request(app)
          .post('/api/datasets/upload')
          .attach('file', Buffer.from(cohortCsv, 'utf8'), 'cohort.csv')
          .field('name', 'Cohort SQLite')
          .expect(201),
        request(app)
          .post('/api/datasets/upload')
          .attach('file', fs.readFileSync(cohortPqPath), 'cohort.parquet')
          .field('name', 'Cohort Parquet')
          .expect(201),
      ]);

      // Funnel parity check
      for (const dsId of [fSql.body.dataset.id as string, fPq.body.dataset.id as string]) {
        const res = await request(app)
          .post(`/api/datasets/${dsId}/query`)
          .send({
            config: {
              chartType: 'funnel',
              title: 'Checkout Funnel',
              xColumn: 'stage',
              yColumn: 'users',
              aggregation: 'sum',
              funnelStages: ['Visit', 'Signup', 'Checkout', 'Purchase'],
            },
          })
          .expect(200);

        expect(res.body.funnelSteps).toEqual([
          {
            stage: 'Visit',
            value: 1000,
            conversionFromPrevPct: 100,
            conversionFromFirstPct: 100,
            dropOffPct: 0,
          },
          {
            stage: 'Signup',
            value: 500,
            conversionFromPrevPct: 50,
            conversionFromFirstPct: 50,
            dropOffPct: 50,
          },
          {
            stage: 'Checkout',
            value: 250,
            conversionFromPrevPct: 50,
            conversionFromFirstPct: 25,
            dropOffPct: 50,
          },
          {
            stage: 'Purchase',
            value: 100,
            conversionFromPrevPct: 40,
            conversionFromFirstPct: 10,
            dropOffPct: 60,
          },
        ]);
      }

      // Cohort retention parity check
      for (const dsId of [cSql.body.dataset.id as string, cPq.body.dataset.id as string]) {
        const res = await request(app)
          .post(`/api/datasets/${dsId}/query`)
          .send({
            config: {
              chartType: 'cohort',
              title: 'Monthly Retention',
              xColumn: 'event_date',
              cohortEntityColumn: 'user_id',
              aggregation: 'count',
              dateGranularity: 'month',
              cohortMaxPeriods: 6,
            },
          })
          .expect(200);

        const cd = res.body.cohortData;
        expect(cd.periodUnit).toBe('month');
        expect(cd.maxPeriod).toBe(2);
        expect(cd.cohorts).toHaveLength(2);
        // 2025-01 cohort: 3 users -> M0=100%, M+1=66.6667% (2), M+2=33.3333% (1)
        expect(cd.cohorts[0].cohort).toBe('2025-01');
        expect(cd.cohorts[0].size).toBe(3);
        expect(cd.cohorts[0].retentionCounts).toEqual([3, 2, 1]);
        expect(cd.cohorts[0].retentionPct[0]).toBe(100);
        expect(cd.cohorts[0].retentionPct[1]).toBeCloseTo(66.6667, 3);
        expect(cd.cohorts[0].retentionPct[2]).toBeCloseTo(33.3333, 3);
        // 2025-02 cohort: 2 users -> M0=100%, M+1=50% (1), M+2=null
        expect(cd.cohorts[1].cohort).toBe('2025-02');
        expect(cd.cohorts[1].size).toBe(2);
        expect(cd.cohorts[1].retentionCounts).toEqual([2, 1, null]);
        expect(cd.cohorts[1].retentionPct).toEqual([100, 50, null]);
      }
    } finally {
      appDb.close();
    }
  });
});
