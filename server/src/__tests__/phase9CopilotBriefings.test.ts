import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import type { FetchLike } from '../services/ai/llmClient.js';
import { shutdownSharedDuckDbWorker } from '../services/duckdbBridge.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-phase9-'));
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

function buildSalesWithPiiCsv(): string {
  const rows = [
    'order_date,region,customer_email,notes,revenue,cost',
    '2026-03-01,North,alice.secret@example.com,SECRET_RAW_ROW_TOKEN_999,100,40',
    '2026-03-02,North,bob.private@example.com,INTERNAL_MEMO_XYZ,105,42',
    '2026-03-03,South,carol@example.com,REGULAR_NOTE,98,38',
    '2026-03-04,South,dave@example.com,REGULAR_NOTE,102,41',
    '2026-03-05,West,eve@example.com,REGULAR_NOTE,101,39',
    '2026-03-06,North,frank@example.com,REGULAR_NOTE,99,40',
    '2026-03-07,South,grace@example.com,REGULAR_NOTE,103,41',
    '2026-03-08,West,heidi@example.com,REGULAR_NOTE,100,39',
    '2026-03-09,North,ivan@example.com,REGULAR_NOTE,102,40',
    '2026-03-10,South,judy@example.com,REGULAR_NOTE,98,38',
    '2026-03-11,North,mallory@example.com,SPIKE_ORDER,380,90',
    '2026-03-12,West,oscar@example.com,REGULAR_NOTE,101,40',
  ];
  return rows.join('\n');
}

describe('Phase 9 — "Ask Your Data" Copilot & Automated Executive Briefings (Zero-Hallucination AI)', () => {
  it('enforces zero raw-row/PII leakage, validates read-only SQL, self-repairs across 2 retries, builds verified charts, and pins to dashboard', async () => {
    const dir = makeTempDir();
    const capturedPrompts: string[] = [];
    let llmCallIdx = 0;

    const mockCloudFetch: FetchLike = async (_url, init) => {
      const bodyStr = String(init?.body ?? '');
      capturedPrompts.push(bodyStr);
      llmCallIdx++;

      // Attempt 1: deliberately unsafe SQL -> blocked by validateDuckDbReadOnlySql
      if (llmCallIdx === 1) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    sql: 'DROP TABLE sales_pii; SELECT 1 AS x',
                    explanation: 'Bad attempt 1',
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 180, completion_tokens: 40 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      // Attempt 2: deliberately broken column name -> DuckDB Binder error triggers self-repair
      if (llmCallIdx === 2) {
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    sql: 'SELECT nonexistent_region, SUM(revenue) AS total_rev FROM sales_pii GROUP BY nonexistent_region',
                    explanation: 'Bad column attempt 2',
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 210, completion_tokens: 45 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      // Attempt 3: clean read-only SQL matching actual schema
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  sql: 'SELECT region, SUM(revenue) AS total_revenue FROM sales_pii GROUP BY region ORDER BY total_revenue DESC',
                  explanation: 'Aggregated total revenue per region from the sales_pii table.',
                  keyTakeaway: 'North leads regional revenue.',
                  chart: {
                    chartType: 'bar',
                    title: 'Total Revenue by Region',
                    xColumn: 'region',
                    yColumn: 'total_revenue',
                  },
                }),
              },
            },
          ],
          usage: { prompt_tokens: 240, completion_tokens: 70 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const { app, appDb } = createApp({
      dataDir: dir,
      dbPath: path.join(dir, 'test.db'),
      llmFetch: mockCloudFetch,
    });

    try {
      // Configure Cloud OpenAI with Schema-Only Privacy Mode enabled
      await request(app)
        .put('/api/settings/ai')
        .send({
          mode: 'cloud',
          provider: 'openai',
          model: 'gpt-5-luna',
          api_key: 'sk-test-phase9-secret-key-9999',
          privacy_mode_schema_only: true,
        })
        .expect(200);

      // Upload dataset with PII & sensitive notes
      const upRes = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(buildSalesWithPiiCsv(), 'utf8'), 'sales_pii.csv')
        .field('name', 'sales_pii')
        .expect(201);
      const dsId = upRes.body.dataset.id as string;

      // Add Data Dictionary description & Calculated Metric so Copilot sees semantic metadata
      await request(app)
        .patch(`/api/datasets/${dsId}/columns/metadata`)
        .send({
          columns: {
            revenue: { description: 'Gross order revenue in USD' },
            customer_email: { isPii: true, piiType: 'email' },
          },
        })
        .expect(200);

      await request(app)
        .post(`/api/datasets/${dsId}/metrics`)
        .send({
          name: 'gross_profit',
          label: 'Gross Profit',
          expression: 'revenue - cost',
          numberFormat: 'currency',
          currencySymbol: '$',
        })
        .expect(201);

      // Ask Your Data
      const askRes = await request(app)
        .post('/api/ai/ask')
        .send({ question: 'What is total revenue by region?' })
        .expect(200);

      const ans = askRes.body.result;
      expect(ans.attempts).toBe(3);
      expect(ans.providerUsed).toBe('openai');
      expect(ans.privacyModeApplied).toBe(true);
      expect(ans.tablesUsed).toEqual(['sales_pii']);
      expect(ans.rows).toHaveLength(3);

      // Verify exact deterministic DuckDB totals (North = 100+105+99+102+380 = 786)
      const northRow = (ans.rows as Array<{ region: string; total_revenue: number }>).find(
        (r) => r.region === 'North',
      )!;
      expect(northRow.total_revenue).toBe(786);

      // Verify ready-to-render bar chart matches exact DuckDB rows
      expect(ans.chartConfig.chartType).toBe('bar');
      expect(ans.chartResult.categories[0]).toBe('North');
      expect(ans.chartResult.series[0].values[0]).toBe(786);

      // STRICT PRIVACY CHECK: zero raw rows & zero PII ever leaked in ANY prompt!
      const allPrompts = capturedPrompts.join('\n');
      expect(allPrompts).not.toContain('alice.secret@example.com');
      expect(allPrompts).not.toContain('bob.private@example.com');
      expect(allPrompts).not.toContain('SECRET_RAW_ROW_TOKEN_999');
      expect(allPrompts).not.toContain('INTERNAL_MEMO_XYZ');
      expect(allPrompts).toContain('PII_REDACTED_DO_NOT_EXACT_FILTER');
      expect(allPrompts).toContain('Gross order revenue in USD');
      expect(allPrompts).toContain('gross_profit');
      // Repair feedback contained the DuckDB error from attempt 2
      expect(capturedPrompts[2]).toContain('nonexistent_region');

      // Verify AI telemetry recorded all 3 calls
      const usageRes = await request(app).get('/api/settings/ai/usage').expect(200);
      expect(usageRes.body.usage.total_calls).toBe(3);

      // 1-Click Pin Copilot answer to a new Dashboard
      const pinRes = await request(app)
        .post('/api/query-lab/pin')
        .send({
          name: 'Revenue by Region (Copilot)',
          sql: ans.sql,
          newDashboardName: 'Copilot Executive Board',
          widgetTitle: ans.chartConfig.title,
          chartConfig: ans.chartConfig,
        })
        .expect(201);
      expect(pinRes.body.dashboard.widgets).toHaveLength(1);
    } finally {
      appDb.close();
    }
  }, 30_000);

  it('generates zero-hallucination Executive Briefings with Phase 8 anomalies on Local Ollama, persists history, schedules webhook delivery, and enforces SSRF', async () => {
    const dir = makeTempDir();
    const capturedPrompts: string[] = [];
    const webhookPayloads: Array<{ url: string; body: Record<string, unknown> }> = [];

    const mockOllamaFetch: FetchLike = async (_url, init) => {
      const bodyStr = String(init?.body ?? '');
      capturedPrompts.push(bodyStr);

      // Extract actual widget IDs from the prompt so citations reference exact IDs
      const wgtMatches = Array.from(bodyStr.matchAll(/wgt_[a-f0-9]+/g)).map((m) => m[0]);
      const uniqueWgts = Array.from(new Set(wgtMatches));
      const firstWgt = uniqueWgts[0] ?? 'wgt_1';
      const secondWgt = uniqueWgts[1] ?? firstWgt;

      return new Response(
        JSON.stringify({
          message: {
            content: JSON.stringify({
              title: 'Sales Executive Briefing — March 2026',
              executiveSummary: `Total verified revenue reached 1,489 across 12 orders [${firstWgt}], with a notable spike to 380 detected on 2026-03-11 [${secondWgt}].`,
              sections: [
                {
                  heading: 'Key Highlights & Anomalies',
                  bullets: [
                    `Verified KPI total revenue stands at 1,489 [Total Revenue (${firstWgt})].`,
                    `Anomaly scan flagged 1 high-severity spike on 2026-03-11 at 380 [Daily Revenue Trend (${secondWgt})].`,
                  ],
                  citedWidgetIds: uniqueWgts,
                },
              ],
            }),
          },
          prompt_eval_count: 320,
          eval_count: 110,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const { app, appDb } = createApp({
      dataDir: dir,
      dbPath: path.join(dir, 'test.db'),
      llmFetch: mockOllamaFetch,
      webhookFetch: async (u, init) => {
        webhookPayloads.push({
          url: String(u),
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        });
        return new Response('ok', { status: 200 });
      },
    });

    try {
      // Configure Local Ollama provider (zero API key required!)
      await request(app)
        .put('/api/settings/ai')
        .send({
          mode: 'local',
          provider: 'ollama',
          model: 'qwen2.5-coder:7b',
          base_url: 'http://localhost:11434',
        })
        .expect(200);

      // Upload dataset with daily spike on 2026-03-11
      const upRes = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(buildSalesWithPiiCsv(), 'utf8'), 'daily_sales.csv')
        .field('name', 'Daily Sales')
        .expect(201);
      const dsId = upRes.body.dataset.id as string;

      // Create dashboard with 2 widgets: KPI + Daily Trend Line
      const dashRes = await request(app)
        .post('/api/dashboards')
        .send({ name: 'Revenue Ops Board' })
        .expect(201);
      const dashId = dashRes.body.dashboard.id as string;

      const w1 = await request(app)
        .post(`/api/dashboards/${dashId}/widgets`)
        .send({
          datasetId: dsId,
          title: 'Total Revenue',
          chartConfig: {
            chartType: 'kpi',
            title: 'Total Revenue',
            yColumn: 'revenue',
            aggregation: 'sum',
          },
        })
        .expect(201);

      const w2 = await request(app)
        .post(`/api/dashboards/${dashId}/widgets`)
        .send({
          datasetId: dsId,
          title: 'Daily Revenue Trend',
          chartConfig: {
            chartType: 'line',
            title: 'Daily Revenue Trend',
            xColumn: 'order_date',
            yColumn: 'revenue',
            aggregation: 'sum',
            dateGranularity: 'day',
            sortBy: 'x_asc',
          },
        })
        .expect(201);

      // 1. Generate Briefing via Local Ollama
      const brfRes = await request(app)
        .post(`/api/ai/dashboards/${dashId}/briefing`)
        .send({ focusPrompt: 'Highlight spikes', includeAnomalies: true })
        .expect(201);

      const brf = brfRes.body.briefing;
      expect(brf.providerUsed).toBe('ollama');
      expect(brf.factsPacket).toHaveLength(2);
      const kpiFact = (brf.factsPacket as Array<{ widgetId: string; kpiValue: number }>).find(
        (f) => f.widgetId === w1.body.widget.id,
      )!;
      expect(kpiFact.kpiValue).toBe(1489);

      const trendFact = (
        brf.factsPacket as Array<{
          widgetId: string;
          anomalyCount?: number;
          notableAnomalies?: Array<{ period: string; value: number }>;
        }>
      ).find((f) => f.widgetId === w2.body.widget.id)!;
      expect(trendFact.anomalyCount).toBeGreaterThanOrEqual(1);
      expect(trendFact.notableAnomalies?.[0]?.period).toBe('2026-03-11');
      expect(trendFact.notableAnomalies?.[0]?.value).toBe(380);

      // Verify ZERO raw dataset rows/PII leaked to briefing prompt
      expect(capturedPrompts[0]).not.toContain('alice.secret@example.com');
      expect(capturedPrompts[0]).not.toContain('SECRET_RAW_ROW_TOKEN_999');
      expect(capturedPrompts[0]).toContain('1489');
      expect(capturedPrompts[0]).toContain('2026-03-11');

      // Verify Markdown contains deterministic Verified Metrics Appendix
      expect(brf.markdown).toContain('Verified Metrics Appendix');
      expect(brf.markdown).toContain('Total Revenue');

      // 2. Briefing history persistence
      const listRes = await request(app).get(`/api/ai/dashboards/${dashId}/briefings`).expect(200);
      expect(listRes.body.briefings).toHaveLength(1);

      // 3. SSRF Guard blocks loopback webhook delivery cleanly
      const ssrfRes = await request(app)
        .post(`/api/ai/dashboards/${dashId}/briefing`)
        .send({
          deliverToChannel: {
            type: 'webhook_json',
            webhookUrl: 'http://127.0.0.1:9999/steal',
          },
        })
        .expect(201);
      expect(ssrfRes.body.briefing.deliveryStatus).toBe('failed');
      expect(ssrfRes.body.briefing.deliveryError).toMatch(/loopback|private|blocked|not allowed/i);

      // 4. Create Cron Briefing Schedule with encrypted Slack Webhook & Run Now
      const schedRes = await request(app)
        .post('/api/ai/briefing-schedules')
        .send({
          name: 'Monday Executive Digest',
          dashboardId: dashId,
          cronExpression: '0 8 * * 1',
          channel: {
            type: 'webhook_slack',
            webhookUrl: 'https://93.184.216.34/services/T000/B000/SECRET_HOOK_99',
          },
        })
        .expect(201);
      expect(schedRes.body.schedule.channel.hasWebhookUrl).toBe(true);
      expect(schedRes.body.schedule.channel.webhookUrlMasked).not.toContain('SECRET_HOOK');
      expect(schedRes.body.schedule.nextRunAt).toBeTruthy();

      const runRes = await request(app)
        .post(`/api/ai/briefing-schedules/${schedRes.body.schedule.id}/run`)
        .expect(200);
      expect(runRes.body.briefing.deliveryStatus).toBe('delivered');
      expect(runRes.body.schedule.lastStatus).toBe('success');
      expect(webhookPayloads).toHaveLength(1);
      expect(String(webhookPayloads[0]!.body.text)).toContain('Sales Executive Briefing');
    } finally {
      appDb.close();
    }
  }, 30_000);
});
