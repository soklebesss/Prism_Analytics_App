import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ChartQueryResult, DashboardDetail, DatasetDetail } from '@prism/shared';
import { createApp } from '../app.js';

describe('REST API & Query Engine Integration', () => {
  let tmpDir: string;
  let closeDb: () => void;
  let app: ReturnType<typeof createApp>['app'];

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-step3-'));
    const created = createApp({
      dbPath: path.join(tmpDir, 'integration.db'),
      dataDir: tmpDir,
    });
    app = created.app;
    closeDb = () => created.appDb.close();
  });

  afterAll(() => {
    closeDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('starts with a clean empty workspace (zero seeded sample datasets or dashboards)', async () => {
    const dsRes = await request(app).get('/api/datasets').expect(200);
    expect(dsRes.body.datasets).toEqual([]);

    const dbRes = await request(app).get('/api/dashboards').expect(200);
    expect(dbRes.body.dashboards).toEqual([]);
  });

  it('uploads CSV, executes all chart query types + global filters, and manages dashboards end-to-end', async () => {
    const csvLines = [
      'Order Date,Region,Category,Revenue,Units,Margin %',
      '2025-01-10,North,Software,$1200,10,45%',
      '2025-01-20,South,Hardware,$800,8,25%',
      '2025-02-05,North,Hardware,$950,9,30%',
      '2025-02-18,West,Software,$1800,15,52%',
      '2025-03-03,North,Software,$2100,18,55%',
      '2025-03-14,South,Services,$600,6,40%',
      '2025-04-02,West,Services,$1100,11,48%',
      '2025-04-22,East,Software,$1500,12,50%',
      '2025-05-09,East,Hardware,$700,7,28%',
      '2025-05-25,North,Services,$1350,13,44%',
    ];
    const csvBuf = Buffer.from(csvLines.join('\n'), 'utf8');

    // 1. Inspect file
    const inspectRes = await request(app)
      .post('/api/datasets/upload/inspect')
      .attach('file', csvBuf, 'sales_2025.csv')
      .expect(200);
    expect(inspectRes.body.columns).toContain('Revenue');
    expect(inspectRes.body.rows).toHaveLength(10);

    // 2. Upload dataset
    const uploadRes = await request(app)
      .post('/api/datasets/upload')
      .field('name', 'Sales 2025')
      .attach('file', csvBuf, 'sales_2025.csv')
      .expect(201);

    const dataset = uploadRes.body.dataset as DatasetDetail;
    expect(dataset.name).toBe('Sales 2025');
    expect(dataset.rowCount).toBe(10);
    expect(dataset.suggestions.length).toBeGreaterThanOrEqual(6);

    // 3. Bar chart query with Global Filter + graceful non-matching filter column
    const barRes = await request(app)
      .post(`/api/datasets/${dataset.id}/query`)
      .send({
        config: {
          chartType: 'bar',
          title: 'Revenue by Category',
          xColumn: 'Category',
          yColumn: 'Revenue',
          aggregation: 'sum',
          sortBy: 'y_desc',
        },
        filters: [
          { column: 'Region', operator: 'in', value: ['North'] },
          { column: 'NonExistentOtherDatasetCol', operator: 'eq', value: 'ignored' },
        ],
      })
      .expect(200);

    const barData = barRes.body as ChartQueryResult;
    expect(barData.filteredRowCount).toBe(4);
    expect(barData.appliedFilterCount).toBe(1);
    expect(barData.categories).toEqual(['Software', 'Services', 'Hardware']);
    expect(barData.series?.[0]?.values).toEqual([3300, 1350, 950]);

    // 4. Time-series Area chart with monthly date bucketing + date range filter
    const areaRes = await request(app)
      .post(`/api/datasets/${dataset.id}/query`)
      .send({
        config: {
          chartType: 'area',
          title: 'Monthly Revenue',
          xColumn: 'Order Date',
          yColumn: 'Revenue',
          aggregation: 'sum',
          dateGranularity: 'month',
          sortBy: 'x_asc',
        },
        filters: [{ column: 'Order Date', operator: 'between', value: ['2025-02-01', '2025-04-30'] }],
      })
      .expect(200);
    expect(areaRes.body.categories).toEqual(['2025-02', '2025-03', '2025-04']);

    // 5. Stacked Bar (series pivot)
    const stackedRes = await request(app)
      .post(`/api/datasets/${dataset.id}/query`)
      .send({
        config: {
          chartType: 'stacked_bar',
          title: 'Revenue by Region & Category',
          xColumn: 'Region',
          yColumn: 'Revenue',
          seriesColumn: 'Category',
          aggregation: 'sum',
        },
      })
      .expect(200);
    expect(stackedRes.body.categories).toHaveLength(4);
    expect(stackedRes.body.series).toHaveLength(3);

    // 6. Donut, Scatter, Histogram, Heatmap, KPI (with sparkline), and Table
    const donutRes = await request(app)
      .post(`/api/datasets/${dataset.id}/query`)
      .send({
        config: { chartType: 'donut', title: 'Share', xColumn: 'Region', yColumn: 'Revenue', aggregation: 'sum' },
      })
      .expect(200);
    expect(donutRes.body.pieData).toHaveLength(4);

    const scatterRes = await request(app)
      .post(`/api/datasets/${dataset.id}/query`)
      .send({
        config: {
          chartType: 'scatter',
          title: 'Revenue vs Units',
          xColumn: 'Units',
          yColumn: 'Revenue',
          seriesColumn: 'Category',
          aggregation: 'sum',
        },
      })
      .expect(200);
    expect(scatterRes.body.scatterPoints).toHaveLength(10);
    expect(scatterRes.body.scatterSeriesNames).toHaveLength(3);

    const histRes = await request(app)
      .post(`/api/datasets/${dataset.id}/query`)
      .send({
        config: { chartType: 'histogram', title: 'Revenue Dist', xColumn: 'Revenue', aggregation: 'count', binCount: 5 },
      })
      .expect(200);
    expect(histRes.body.histogramBins).toHaveLength(5);
    const totalBinCount = histRes.body.histogramBins.reduce(
      (s: number, b: { count: number }) => s + b.count,
      0,
    );
    expect(totalBinCount).toBe(10);

    const heatRes = await request(app)
      .post(`/api/datasets/${dataset.id}/query`)
      .send({
        config: {
          chartType: 'heatmap',
          title: 'Region x Category',
          xColumn: 'Region',
          yColumn: 'Category',
          sizeColumn: 'Revenue',
          aggregation: 'sum',
        },
      })
      .expect(200);
    expect(heatRes.body.heatmapX.length).toBeGreaterThan(0);
    expect(heatRes.body.heatmapCells.length).toBeGreaterThan(0);

    const kpiRes = await request(app)
      .post(`/api/datasets/${dataset.id}/query`)
      .send({
        config: {
          chartType: 'kpi',
          title: 'Total Revenue',
          yColumn: 'Revenue',
          aggregation: 'sum',
          kpiSparklineDateColumn: 'Order Date',
          dateGranularity: 'month',
        },
      })
      .expect(200);
    expect(kpiRes.body.kpi.value).toBe(12100);
    expect(kpiRes.body.kpi.currencySymbol).toBe('$');
    expect(kpiRes.body.kpi.sparkline).toHaveLength(5);

    const rowsRes = await request(app)
      .get(`/api/datasets/${dataset.id}/rows?page=1&pageSize=3&sortBy=Revenue&sortDir=desc`)
      .expect(200);
    expect(rowsRes.body.rows).toHaveLength(3);
    expect(rowsRes.body.rows[0].Revenue).toBe(2100);

    // 7. Distinct column values & numeric bounds
    const regionVals = await request(app)
      .get(`/api/datasets/${dataset.id}/columns/Region/values`)
      .expect(200);
    expect(regionVals.body.values.map((v: { value: string }) => v.value)).toContain('North');

    const revBounds = await request(app)
      .get(`/api/datasets/${dataset.id}/columns/Revenue/values`)
      .expect(200);
    expect(revBounds.body.min).toBe(600);
    expect(revBounds.body.max).toBe(2100);

    // 8. 1-click Dashboard from Smart Suggestions
    const dashCreateRes = await request(app)
      .post('/api/dashboards')
      .send({ name: 'Sales Executive Overview', fromDatasetId: dataset.id })
      .expect(201);

    const dashboard = dashCreateRes.body.dashboard as DashboardDetail;
    expect(dashboard.widgets.length).toBeGreaterThanOrEqual(5);
    expect(dashboard.globalFilters.length).toBeGreaterThanOrEqual(2);

    // 9. Persist dragged/resized layout
    const firstWidget = dashboard.widgets[0]!;
    const layoutRes = await request(app)
      .put(`/api/dashboards/${dashboard.id}/layout`)
      .send({
        layouts: [{ widgetId: firstWidget.id, layout: { x: 0, y: 0, w: 6, h: 4 } }],
      })
      .expect(200);
    const updatedWidget = layoutRes.body.dashboard.widgets.find(
      (w: { id: string }) => w.id === firstWidget.id,
    );
    expect(updatedWidget.layout.w).toBe(6);

    // 10. Upload external SQLite file & connect via SQL endpoint
    const extPath = path.join(tmpDir, 'source_inventory.sqlite');
    const extDb = new DatabaseSync(extPath);
    extDb.exec(`
      CREATE TABLE inventory (sku TEXT, warehouse TEXT, stock INTEGER);
      INSERT INTO inventory VALUES ('A1', 'East', 40), ('B2', 'West', 75);
    `);
    extDb.close();

    const sqlUploadRes = await request(app)
      .post('/api/datasets/sql/upload-sqlite')
      .attach('file', fs.readFileSync(extPath), 'source_inventory.sqlite')
      .expect(200);
    expect(sqlUploadRes.body.tables).toEqual([{ name: 'inventory', type: 'table' }]);

    const sqlConnectRes = await request(app)
      .post('/api/datasets/sql')
      .send({
        name: 'Warehouse Stock',
        engine: 'sqlite',
        uploadedSqliteFile: sqlUploadRes.body.uploadedSqliteFile,
        mode: 'table',
        tableName: 'inventory',
      })
      .expect(201);
    expect(sqlConnectRes.body.dataset.rowCount).toBe(2);

    // 11. Delete dataset cascades its widgets cleanly
    await request(app).delete(`/api/datasets/${dataset.id}`).expect(204);
    const dashAfterDelete = await request(app).get(`/api/dashboards/${dashboard.id}`).expect(200);
    expect(dashAfterDelete.body.dashboard.widgets).toHaveLength(0);
  });
});
