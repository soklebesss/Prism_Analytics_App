import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import type { FetchLike } from '../services/ai/llmClient.js';
import { buildPlannerPrompt, buildValueMappingPrompt } from '../services/curation/promptBuilder.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-phase1-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Phase 1 — Workspace Settings, AI Failover/Telemetry & Connections Vault', () => {
  it('persists workspace settings, colorblind palettes, and injects global curation rules', async () => {
    const dir = makeTempDir();
    const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });
    try {
      const initial = await request(app).get('/api/settings/workspace').expect(200);
      expect(initial.body.settings.locale).toBe('en-US');
      expect(initial.body.settings.defaultCurrency).toBe('$');
      expect(initial.body.settings.fiscalYearStartMonth).toBe(1);

      const updated = await request(app)
        .put('/api/settings/workspace')
        .send({
          locale: 'de-DE',
          defaultCurrency: '€',
          decimalPrecision: 3,
          fiscalYearStartMonth: 4,
          defaultPalette: 'colorblind_safe',
          globalCurationRules: 'Always convert column names to snake_case and dates to ISO UTC.',
          retentionDays: 14,
        })
        .expect(200);

      expect(updated.body.settings.defaultCurrency).toBe('€');
      expect(updated.body.settings.defaultPalette).toBe('colorblind_safe');
      expect(updated.body.settings.fiscalYearStartMonth).toBe(4);
      expect(updated.body.settings.globalCurationRules).toContain('snake_case');

      const plannerPrompt = buildPlannerPrompt({
        profileJson: { files: [] },
        globalCurationRules: updated.body.settings.globalCurationRules,
        privacyMode: false,
        maxRowDropPct: 20,
      });
      expect(plannerPrompt.userPrompt).toContain('Workspace global curation standards');
      expect(plannerPrompt.userPrompt).toContain('snake_case');

      const mapPrompt = buildValueMappingPrompt(
        { region: ['us', 'US'] },
        undefined,
        updated.body.settings.globalCurationRules,
      );
      expect(mapPrompt.userPrompt).toContain('snake_case');
    } finally {
      appDb.close();
    }
  });

  it('tracks storage usage, cleans orphaned curation jobs, and exports/restores workspace backups without secrets', async () => {
    const dir = makeTempDir();
    const { app, appDb } = createApp({ dataDir: dir, dbPath: path.join(dir, 'test.db') });
    try {
      // Seed an AI API key to guarantee backups NEVER include secrets
      await request(app)
        .put('/api/settings/ai')
        .send({
          mode: 'cloud',
          provider: 'gemini',
          model: 'gemini-4-hydrogen',
          api_key: 'AQ.AbSuperSecretKeyShouldNeverBackup9999',
          privacy_mode_schema_only: false,
          max_retries: 3,
          max_row_drop_pct: 20,
        })
        .expect(200);

      // Seed an orphaned curation job folder on disk
      const orphanDir = path.join(dir, 'curation', 'jobs', 'cur_orphan9999', 'raw');
      fs.mkdirSync(orphanDir, { recursive: true });
      fs.writeFileSync(path.join(orphanDir, 'dirty.csv'), 'a,b\n1,2\n3,4\n', 'utf8');

      const storageBefore = await request(app).get('/api/settings/workspace/storage').expect(200);
      expect(storageBefore.body.storage.orphanedJobCount).toBe(1);
      expect(storageBefore.body.storage.orphanedJobBytes).toBeGreaterThan(0);

      const cleaned = await request(app)
        .post('/api/settings/workspace/storage/cleanup')
        .send({ purgeOrphanedJobs: true, vacuum: true })
        .expect(200);
      expect(cleaned.body.result.deletedJobs).toBe(1);
      expect(cleaned.body.result.freedBytes).toBeGreaterThan(0);
      expect(cleaned.body.storage.orphanedJobCount).toBe(0);

      // Create dataset + dashboard + widget, then backup -> delete -> restore
      const csv = 'category,revenue\nElectronics,1200\nBooks,450\n';
      const uploaded = await request(app)
        .post('/api/datasets/upload')
        .attach('file', Buffer.from(csv, 'utf8'), 'sales.csv')
        .field('name', 'Sales')
        .expect(201);
      const datasetId = uploaded.body.dataset.id as string;

      const dash = await request(app)
        .post('/api/dashboards')
        .send({ name: 'Exec Board', fromDatasetId: datasetId })
        .expect(201);
      const dashId = dash.body.dashboard.id as string;

      await request(app)
        .put('/api/settings/workspace')
        .send({ defaultCurrency: '£', defaultPalette: 'okabe_ito' })
        .expect(200);

      const backupRes = await request(app).get('/api/settings/workspace/backup').expect(200);
      const backupJson = JSON.stringify(backupRes.body.backup);
      expect(backupJson).not.toContain('SuperSecretKey');
      expect(backupRes.body.backup.dashboards).toHaveLength(1);

      // Delete dashboard & overwrite setting, then restore
      await request(app).delete(`/api/dashboards/${dashId}`).expect(204);
      await request(app)
        .put('/api/settings/workspace')
        .send({ defaultCurrency: '$', defaultPalette: 'indigo' })
        .expect(200);

      const restored = await request(app)
        .post('/api/settings/workspace/restore')
        .send({ backup: backupRes.body.backup })
        .expect(200);

      expect(restored.body.result.settingsRestored).toBe(true);
      expect(restored.body.result.dashboardsImported).toBe(1);
      expect(restored.body.result.widgetsImported).toBeGreaterThan(0);
      expect(restored.body.settings.defaultCurrency).toBe('£');
      expect(restored.body.settings.defaultPalette).toBe('okabe_ito');
    } finally {
      appDb.close();
    }
  });

  it('fails over from rate-limited primary Cloud AI to fallback Local LLM, records telemetry, and enforces token cap', async () => {
    const dir = makeTempDir();
    const calledUrls: string[] = [];

    const mockFetch: FetchLike = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      calledUrls.push(url);
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response(
          JSON.stringify({ error: { message: 'Quota exceeded for Free Tier' } }),
          { status: 429, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/api/chat')) {
        return new Response(
          JSON.stringify({
            message: { content: 'OK_FROM_FALLBACK' },
            prompt_eval_count: 140,
            eval_count: 35,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const { app, appDb, aiSettingsRepo, aiUsageRepo, llmClient } = createApp({
      dataDir: dir,
      dbPath: path.join(dir, 'test.db'),
      llmFetch: mockFetch,
    });

    try {
      await request(app)
        .put('/api/settings/ai')
        .send({
          mode: 'cloud',
          provider: 'gemini',
          model: 'gemini-4-neon',
          api_key: 'AIzaSyFakePrimaryKeyForFailover1234',
          privacy_mode_schema_only: false,
          max_retries: 3,
          max_row_drop_pct: 20,
          fallback_enabled: true,
          fallback_mode: 'local',
          fallback_provider: 'ollama',
          fallback_model: 'qwen2.5-coder:7b',
          fallback_base_url: 'http://localhost:11434',
          max_tokens_per_job: 1000,
        })
        .expect(200);

      const resolved = aiSettingsRepo.getResolvedSettings();
      expect(resolved.fallback_enabled).toBe(true);
      expect(resolved.fallback?.provider).toBe('ollama');
      expect(resolved.max_tokens_per_job).toBe(1000);

      const resp = await llmClient.completeWithFallback(
        resolved,
        resolved.fallback,
        { systemPrompt: 'sys', userPrompt: 'usr', temperature: 0 },
        {
          usageRepo: aiUsageRepo,
          jobId: 'job_failover_1',
          operation: 'curation_plan',
          maxTokensPerJob: resolved.max_tokens_per_job,
        },
      );

      expect(resp.content).toBe('OK_FROM_FALLBACK');
      expect(resp.usedFallback).toBe(true);
      expect(resp.provider).toBe('ollama');
      expect(calledUrls.some((u) => u.includes('generativelanguage.googleapis.com'))).toBe(true);
      expect(calledUrls.some((u) => u.includes('/api/chat'))).toBe(true);

      const usageRes = await request(app).get('/api/settings/ai/usage').expect(200);
      expect(usageRes.body.usage.total_calls).toBe(2);
      expect(usageRes.body.usage.failed_calls).toBe(1);
      expect(usageRes.body.usage.success_calls).toBe(1);
      expect(usageRes.body.usage.fallback_calls).toBe(1);
      expect(usageRes.body.usage.total_tokens).toBeGreaterThanOrEqual(175);

      // Exceeding maxTokensPerJob should stop before hitting any provider
      await expect(
        llmClient.completeWithFallback(
          resolved,
          resolved.fallback,
          { systemPrompt: 'sys', userPrompt: 'usr' },
          {
            usageRepo: aiUsageRepo,
            jobId: 'job_failover_1',
            operation: 'curation_repair',
            maxTokensPerJob: 100,
          },
        ),
      ).rejects.toThrow(/token budget exceeded/i);

      const cleared = await request(app).delete('/api/settings/ai/usage').expect(200);
      expect(cleared.body.deleted).toBe(2);
    } finally {
      appDb.close();
    }
  });

  it('encrypts saved connections at rest, masks secrets, preserves secrets on patch, and connects SQLite via connectionId', async () => {
    const dir = makeTempDir();
    const sampleSqlitePath = path.join(dir, 'sample_source.sqlite');
    const srcDb = new DatabaseSync(sampleSqlitePath);
    srcDb.exec('CREATE TABLE orders (id INTEGER, region TEXT, amount REAL);');
    srcDb.exec("INSERT INTO orders VALUES (1, 'North', 250.5), (2, 'South', 420.0);");
    srcDb.close();

    const { app, appDb, connectionsRepo } = createApp({
      dataDir: dir,
      dbPath: path.join(dir, 'test.db'),
    });

    try {
      // 1. PostgreSQL secret masking & preservation on PATCH
      const pgCreated = await request(app)
        .post('/api/connections')
        .send({
          name: 'Prod Postgres',
          kind: 'postgres',
          config: {
            host: 'db.internal',
            port: 5432,
            database: 'analytics',
            user: 'readonly',
            password: 'SuperSecretDbPassword42!',
            ssl: true,
          },
        })
        .expect(201);

      const pgId = pgCreated.body.connection.id as string;
      expect(pgCreated.body.connection.hasSecrets).toBe(true);
      expect(pgCreated.body.connection.configMasked.password).toBe('••••••••');
      expect(JSON.stringify(pgCreated.body)).not.toContain('SuperSecretDbPassword42!');

      // Update name + send masked password -> original password must remain encrypted intact
      await request(app)
        .patch(`/api/connections/${pgId}`)
        .send({
          name: 'Prod Postgres Primary',
          config: { host: 'db.internal', password: '••••••••' },
        })
        .expect(200);

      expect(connectionsRepo.getStored(pgId)?.decryptedConfig.password).toBe(
        'SuperSecretDbPassword42!',
      );

      // 2. REST API Bearer profile header resolution
      const restCreated = await request(app)
        .post('/api/connections')
        .send({
          name: 'Stripe Metrics API',
          kind: 'rest_api',
          config: {
            baseUrl: 'https://api.example.com/v1/sales',
            authType: 'bearer',
            bearerToken: 'tok_live_secret_9876543210',
          },
        })
        .expect(201);

      const restId = restCreated.body.connection.id as string;
      expect(JSON.stringify(restCreated.body)).not.toContain('tok_live_secret_9876543210');
      const resolvedUrl = connectionsRepo.resolveUrlConfig(restId, {
        url: 'https://api.example.com/v1/sales',
        format: 'json',
      });
      expect(resolvedUrl.headers?.Authorization).toBe('Bearer tok_live_secret_9876543210');

      // 3. Real local SQLite saved connection: test + connect dataset via connectionId ONLY
      const sqliteCreated = await request(app)
        .post('/api/connections')
        .send({
          name: 'Local Orders DB',
          kind: 'sqlite',
          config: { sqlitePath: sampleSqlitePath },
        })
        .expect(201);
      const sqliteConnId = sqliteCreated.body.connection.id as string;

      const testRes = await request(app).post(`/api/connections/${sqliteConnId}/test`).expect(200);
      expect(testRes.body.ok).toBe(true);
      expect(testRes.body.detail).toContain('1 tables/views');

      const inspectRes = await request(app)
        .post('/api/datasets/sql/inspect')
        .send({ engine: 'sqlite', connectionId: sqliteConnId })
        .expect(200);
      expect(inspectRes.body.tables.map((t: { name: string }) => t.name)).toContain('orders');

      const connectRes = await request(app)
        .post('/api/datasets/sql')
        .send({
          name: 'Orders from Vault',
          engine: 'sqlite',
          connectionId: sqliteConnId,
          mode: 'table',
          tableName: 'orders',
        })
        .expect(201);
      expect(connectRes.body.dataset.rowCount).toBe(2);

      // Delete works cleanly
      await request(app).delete(`/api/connections/${pgId}`).expect(204);
    } finally {
      appDb.close();
    }
  });
});
