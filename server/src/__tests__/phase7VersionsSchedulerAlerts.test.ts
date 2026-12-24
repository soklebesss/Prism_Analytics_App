import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { shutdownSharedDuckDbWorker } from '../services/duckdbBridge.js';
import { getNextCronRun, parseCronExpression } from '../utils/cronParser.js';
import type { SmtpEmailPayload } from '../utils/smtpSender.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-phase7-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore transient lock
    }
  }
});

afterAll(() => {
  shutdownSharedDuckDbWorker();
});

describe('Phase 7 — Dataset Versioning, Diff Engine, Scheduled Auto-Refresh & Alerting', () => {
  it('evaluates 5-field cron expressions accurately and rejects invalid syntax', () => {
    const base = new Date('2026-03-10T08:05:00.000Z'); // Tuesday

    expect(getNextCronRun('*/15 * * * *', base).toISOString()).toBe('2026-03-10T08:15:00.000Z');
    expect(getNextCronRun('0 8 * * *', base).toISOString()).toBe('2026-03-11T08:00:00.000Z');
    expect(getNextCronRun('@daily', base).toISOString()).toBe('2026-03-11T00:00:00.000Z');
    // Next Monday 09:30 UTC (2026-03-16)
    expect(getNextCronRun('30 9 * * 1', base).toISOString()).toBe('2026-03-16T09:30:00.000Z');

    expect(() => parseCronExpression('99 * * * *')).toThrow();
    expect(() => parseCronExpression('* * *')).toThrow();
  });

  it('captures immutable version snapshots, computes DuckDB schema/control-total diffs, and executes 1-click rollback', async () => {
    const dir = makeTempDir();
    const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });
    try {
      const csvV1 = ['id,region,revenue', '1,North,100', '2,South,200'].join('\n');
      const csvV2 = [
        'id,region,revenue,discount',
        '1,North,150,10',
        '2,South,250,20',
        '3,East,350,15',
      ].join('\n');

      // Upload v1
      const upRes = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(csvV1, 'utf8'), 'sales.csv')
        .field('name', 'Versioned Sales')
        .expect(201);
      const dsId = upRes.body.dataset.id as string;

      // Replace with v2
      await request(app)
        .post(`/api/datasets/${dsId}/replace-file`)
        .attach('file', Buffer.from(csvV2, 'utf8'), 'sales_v2.csv')
        .expect(200);

      const listRes = await request(app).get(`/api/datasets/${dsId}/versions`).expect(200);
      expect(listRes.body.versions).toHaveLength(2);
      const v2 = listRes.body.versions[0];
      const v1 = listRes.body.versions[1];
      expect(v1.versionNumber).toBe(1);
      expect(v1.rowCount).toBe(2);
      expect(v2.versionNumber).toBe(2);
      expect(v2.rowCount).toBe(3);

      // DuckDB Diff Engine: v1 -> v2
      const diffRes = await request(app)
        .get(`/api/datasets/${dsId}/versions/diff?from=${v1.id}&to=${v2.id}`)
        .expect(200);
      const diff = diffRes.body.diff;
      expect(diff.rowDelta).toBe(1);
      expect(diff.rowDeltaPct).toBe(50);
      expect(diff.addedColumns).toEqual(['discount']);
      expect(diff.removedColumns).toEqual([]);

      const revShift = (diff.controlTotalShifts as Array<{ column: string; fromSum: number; toSum: number; delta: number; deltaPct: number }>).find(
        (s) => s.column === 'revenue',
      )!;
      expect(revShift.fromSum).toBe(300);
      expect(revShift.toSum).toBe(750);
      expect(revShift.delta).toBe(450);
      expect(revShift.deltaPct).toBe(150);

      // 1-Click Rollback back to v1
      const rbRes = await request(app)
        .post(`/api/datasets/${dsId}/versions/${v1.id}/rollback`)
        .expect(200);
      expect(rbRes.body.dataset.rowCount).toBe(2);
      expect(rbRes.body.version.versionNumber).toBe(3);
      expect(rbRes.body.version.trigger).toBe('rollback');

      // Verify restored query math matches v1 (sum = 300)
      const kpiAfterRb = await request(app)
        .post(`/api/datasets/${dsId}/query`)
        .send({
          config: { chartType: 'kpi', title: 'Rev', yColumn: 'revenue', aggregation: 'sum' },
        })
        .expect(200);
      expect(kpiAfterRb.body.kpi.value).toBe(300);
    } finally {
      appDb.close();
    }
  }, 30_000);

  it('runs scheduled SQL refreshes chained into a 0-token curation recipe and logs run history', async () => {
    const dir = makeTempDir();
    const extDbPath = path.join(dir, 'live_source.sqlite');
    const extDb = new DatabaseSync(extDbPath);
    extDb.exec(`
      CREATE TABLE metrics (id INTEGER, region TEXT, revenue REAL);
      INSERT INTO metrics VALUES (1, ' North ', 100), (2, 'South', 200);
    `);

    const prevAllow = process.env.PRISM_ALLOW_LOCAL_SQLITE_PATH;
    process.env.PRISM_ALLOW_LOCAL_SQLITE_PATH = 'true';

    const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });
    try {
      // Connect external SQLite table
      const connRes = await request(app)
        .post('/api/datasets/sql')
        .send({
          name: 'Live Metrics SQL',
          engine: 'sqlite',
          sqlitePath: extDbPath,
          mode: 'table',
          tableName: 'metrics',
        })
        .expect(201);
      const dsId = connRes.body.dataset.id as string;

      // Create 0-token recipe
      const recipeRes = await request(app)
        .post('/api/recipes')
        .send({
          name: 'Trim Metrics',
          kind: 'steps',
          steps: [
            { type: 'trim_whitespace' },
            { type: 'pandera_rules', rules: [{ column: 'revenue', nullable: false, min: 0 }] },
          ],
        })
        .expect(201);

      // Create cron schedule chained to the recipe
      const schedRes = await request(app)
        .post('/api/automation/schedules')
        .send({
          name: 'Hourly Metrics Sync',
          datasetId: dsId,
          cronExpression: '0 * * * *',
          recipeId: recipeRes.body.recipe.id,
        })
        .expect(201);
      const schedId = schedRes.body.schedule.id as string;
      expect(schedRes.body.schedule.nextRunAt).toBeTruthy();

      // Insert a new row in external SQL source
      extDb.exec(`INSERT INTO metrics VALUES (3, 'East ', 500);`);
      extDb.close();

      // Trigger manual "Run Now"
      const runRes = await request(app)
        .post(`/api/automation/schedules/${schedId}/run`)
        .expect(200);
      expect(runRes.body.run.status).toBe('success');
      expect(runRes.body.run.rowsAfter).toBe(3);
      expect(runRes.body.run.recipeDatasetId).toBeTruthy();
      expect(runRes.body.schedule.runCount).toBe(1);

      // Check run history & dataset versions (v1 initial + v2 refresh)
      const [runsRes, versionsRes] = await Promise.all([
        request(app).get(`/api/automation/schedules/${schedId}/runs`).expect(200),
        request(app).get(`/api/datasets/${dsId}/versions`).expect(200),
      ]);
      expect(runsRes.body.runs).toHaveLength(1);
      expect(versionsRes.body.versions).toHaveLength(2);
      expect(versionsRes.body.versions[0].trigger).toBe('refresh');
    } finally {
      try {
        extDb.close();
      } catch {
        // already closed
      }
      appDb.close();
      if (prevAllow === undefined) delete process.env.PRISM_ALLOW_LOCAL_SQLITE_PATH;
      else process.env.PRISM_ALLOW_LOCAL_SQLITE_PATH = prevAllow;
    }
  }, 30_000);

  it('evaluates KPI threshold & rolling % alerts, enforces cooldown deduplication, encrypts secrets, and blocks SSRF webhook URLs', async () => {
    const dir = makeTempDir();
    const webhookCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const sentEmails: SmtpEmailPayload[] = [];

    const { app, appDb } = createApp({
      dataDir: dir,
      dbPath: path.join(dir, 'test.db'),
      webhookFetch: async (input, init) => {
        webhookCalls.push({
          url: String(input),
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
        });
        return new Response('ok', { status: 200 });
      },
      emailSender: async (payload) => {
        sentEmails.push(payload);
      },
    });

    const prevAllowPriv = process.env.PRISM_ALLOW_PRIVATE_URLS;
    try {
      const tsCsv = [
        'order_date,revenue',
        '2025-01-10,100',
        '2025-02-10,100',
        '2025-03-10,100',
        '2025-04-10,40',
      ].join('\n');
      const up = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(tsCsv, 'utf8'), 'rev_ts.csv')
        .field('name', 'Alert Revenue')
        .expect(201);
      const dsId = up.body.dataset.id as string;

      // 1. SSRF-blocked cloud metadata webhook URL (private URLs NOT allowed)
      delete process.env.PRISM_ALLOW_PRIVATE_URLS;
      const ssrfRule = await request(app)
        .post('/api/automation/alerts')
        .send({
          name: 'SSRF Test Alert',
          datasetId: dsId,
          ruleType: 'kpi_threshold',
          metricColumn: 'revenue',
          aggregation: 'sum',
          operator: 'gt',
          threshold: 100,
          cooldownMinutes: 0,
          channel: {
            type: 'webhook_json',
            webhookUrl: 'http://169.254.169.254/latest/meta-data/',
          },
        })
        .expect(201);

      const ssrfEval = await request(app)
        .post(`/api/automation/alerts/${ssrfRule.body.rule.id}/evaluate`)
        .send({})
        .expect(200);
      expect(ssrfEval.body.triggered).toBe(true);
      expect(ssrfEval.body.event.status).toBe('delivery_failed');
      expect(webhookCalls).toHaveLength(0);

      // 2. Encrypted Slack webhook alert + cooldown deduplication
      process.env.PRISM_ALLOW_PRIVATE_URLS = 'true';
      const secretUrl = 'http://127.0.0.1:9999/hooks/SECRET_TOKEN_XYZ';
      const kpiRuleRes = await request(app)
        .post('/api/automation/alerts')
        .send({
          name: 'High Total Revenue',
          datasetId: dsId,
          ruleType: 'kpi_threshold',
          metricColumn: 'revenue',
          aggregation: 'sum',
          operator: 'gt',
          threshold: 300,
          cooldownMinutes: 60,
          channel: {
            type: 'webhook_slack',
            webhookUrl: secretUrl,
          },
        })
        .expect(201);

      // Verify webhook URL secret is masked on read and never returned raw
      expect(kpiRuleRes.body.rule.channel.hasWebhookUrl).toBe(true);
      expect(JSON.stringify(kpiRuleRes.body.rule)).not.toContain('SECRET_TOKEN_XYZ');

      // First eval -> fires & delivers Slack message! (SUM = 340 > 300)
      const eval1 = await request(app)
        .post(`/api/automation/alerts/${kpiRuleRes.body.rule.id}/evaluate`)
        .send({})
        .expect(200);
      expect(eval1.body.triggered).toBe(true);
      expect(eval1.body.observedValue).toBe(340);
      expect(eval1.body.event.status).toBe('delivered');
      expect(webhookCalls).toHaveLength(1);
      expect(String(webhookCalls[0]!.body.text)).toContain('High Total Revenue');

      // Second eval inside 60m cooldown -> suppressed, webhook NOT called again!
      const eval2 = await request(app)
        .post(`/api/automation/alerts/${kpiRuleRes.body.rule.id}/evaluate`)
        .send({})
        .expect(200);
      expect(eval2.body.event.status).toBe('suppressed_cooldown');
      expect(webhookCalls).toHaveLength(1);

      // 3. Rolling % Change alert via SMTP Email (2025-04 = 40 vs 3M baseline 100 -> -60% < -30%)
      const smtpRuleRes = await request(app)
        .post('/api/automation/alerts')
        .send({
          name: 'Sudden Revenue Drop',
          datasetId: dsId,
          ruleType: 'rolling_pct_change',
          metricColumn: 'revenue',
          aggregation: 'sum',
          operator: 'lt',
          threshold: -30,
          dateColumn: 'order_date',
          dateGranularity: 'month',
          baselineWindow: 3,
          cooldownMinutes: 60,
          channel: {
            type: 'smtp_email',
            smtpHost: 'smtp.example.local',
            smtpPort: 587,
            smtpUser: 'alerts@prism.local',
            smtpPassword: 'super-secret-smtp-pass',
            emailFrom: 'alerts@prism.local',
            emailTo: 'ops@prism.local',
          },
        })
        .expect(201);
      expect(smtpRuleRes.body.rule.channel.hasSmtpPassword).toBe(true);
      expect(JSON.stringify(smtpRuleRes.body.rule)).not.toContain('super-secret-smtp-pass');

      const smtpEval = await request(app)
        .post(`/api/automation/alerts/${smtpRuleRes.body.rule.id}/evaluate`)
        .send({})
        .expect(200);
      expect(smtpEval.body.triggered).toBe(true);
      expect(smtpEval.body.observedValue).toBe(-60);
      expect(smtpEval.body.event.status).toBe('delivered');
      expect(sentEmails).toHaveLength(1);
      expect(sentEmails[0]!.subject).toContain('Sudden Revenue Drop');
      expect(sentEmails[0]!.password).toBe('super-secret-smtp-pass');
    } finally {
      appDb.close();
      if (prevAllowPriv === undefined) delete process.env.PRISM_ALLOW_PRIVATE_URLS;
      else process.env.PRISM_ALLOW_PRIVATE_URLS = prevAllowPriv;
    }
  }, 30_000);
});
