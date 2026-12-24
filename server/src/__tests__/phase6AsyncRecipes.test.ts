import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import type { FetchLike } from '../services/ai/llmClient.js';
import { shutdownSharedDuckDbWorker } from '../services/duckdbBridge.js';
import type { CurationJobEvent } from '@prism/shared';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-phase6-'));
  tempDirs.push(dir);
  return dir;
}

function makeOpenAiJsonResponse(content: string, totalTokens = 320): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-phase6',
      choices: [{ message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 200, completion_tokens: totalTokens - 200, total_tokens: totalTokens },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

const VALID_CLEAN_SCRIPT = `
from pathlib import Path
import polars as pl
import pandera.polars as pa

df = pl.read_csv(Path(list(RAW_FILES.values())[0]))
df = df.with_columns([
    pl.col("region").cast(pl.String).str.strip_chars().alias("region"),
    pl.col("revenue").cast(pl.String).str.replace_all(r"[$,\\s]", "").cast(pl.Float64).alias("revenue"),
]).unique(maintain_order=True)

schema = pa.DataFrameSchema(
    columns={
        "region": pa.Column(nullable=False),
        "revenue": pa.Column(nullable=False, checks=pa.Check.ge(0)),
    },
    strict=False,
)
df = schema.validate(df, lazy=True)
df.write_parquet(OUTPUT_DIR / "curated_output.parquet")
`;

const DRIFT_HEALED_SCRIPT = `
from pathlib import Path
import polars as pl
import pandera.polars as pa

df = pl.read_csv(Path(list(RAW_FILES.values())[0]))
df = df.with_columns([
    pl.col("region").cast(pl.String).str.strip_chars().alias("region"),
    pl.col("gross_sales").cast(pl.String).str.replace_all(r"[$,\\s]", "").cast(pl.Float64).alias("revenue"),
]).unique(maintain_order=True)

schema = pa.DataFrameSchema(
    columns={
        "region": pa.Column(nullable=False),
        "revenue": pa.Column(nullable=False, checks=pa.Check.ge(0)),
    },
    strict=False,
)
df = schema.validate(df, lazy=True)
df.write_parquet(OUTPUT_DIR / "curated_output.parquet")
`;

function parseSseEvents(rawText: string): CurationJobEvent[] {
  const events: CurationJobEvent[] = [];
  for (const chunk of rawText.split(/\r?\n\r?\n/)) {
    const line = chunk
      .split(/\r?\n/)
      .find((l) => l.startsWith('data:'));
    if (!line) continue;
    try {
      events.push(JSON.parse(line.slice(5).trim()) as CurationJobEvent);
    } catch {
      // ignore non-json comments
    }
  }
  return events;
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

describe('Phase 6 — Async Curation Queue (SSE), Reusable Curation Recipes & Multi-Source Curation', () => {
  it('runs async curation (202), streams real-time SSE stages, and allows saving & replaying a job as a 0-token recipe', async () => {
    const dir = makeTempDir();
    let llmCalls = 0;
    const mockFetch: FetchLike = async () => {
      llmCalls++;
      return makeOpenAiJsonResponse(`\`\`\`python\n${VALID_CLEAN_SCRIPT}\n\`\`\``);
    };

    const { app, appDb } = createApp({
      dataDir: dir,
      dbPath: path.join(dir, 'test.db'),
      llmFetch: mockFetch,
    });
    try {
      // Configure local OpenAI-compatible mock provider
      await request(app)
        .put('/api/settings/ai')
        .send({
          mode: 'local',
          provider: 'lmstudio',
          model: 'mock-local',
          base_url: 'http://localhost:1234/v1',
          privacy_mode_schema_only: true,
          max_retries: 2,
          max_row_drop_pct: 30,
        })
        .expect(200);

      const dirtyCsv = [
        'region,revenue',
        '  North  ,$100',
        'South , $250',
        'East,$300',
        'West,$400',
        'North,$100',
      ].join('\n');

      // 1. Start async job -> 202 Accepted immediately
      const startRes = await request(app)
        .post('/api/curation/run?async=true')
        .attach('files', Buffer.from(dirtyCsv, 'utf8'), 'sales.csv')
        .field('name', 'Async Clean Sales')
        .expect(202);

      const jobId = startRes.body.job_id as string;
      expect(jobId).toMatch(/^cur_/);
      expect(startRes.body.events_url).toBe(`/api/curation/jobs/${jobId}/events`);

      // 2. Subscribe to SSE stream until terminal event closes the connection
      const sseRes = await request(app).get(startRes.body.events_url).expect(200);
      expect(sseRes.headers['content-type']).toContain('text/event-stream');
      const events = parseSseEvents(sseRes.text);
      const stages = events.map((e) => e.stage);
      expect(stages).toContain('profiling');
      expect(stages).toContain('planning');
      expect(stages).toContain('executing');
      expect(stages).toContain('verifying');
      expect(stages).toContain('done');

      const doneEvt = events.find((e) => e.stage === 'done')!;
      expect(doneEvt.dataset_id).toBeTruthy();
      expect(doneEvt.audit_report?.status).not.toBe('failed');
      expect(llmCalls).toBe(1);

      // 3. Save verified job as a Reusable Recipe, then replay on fresh file with 0 LLM tokens!
      const recipeRes = await request(app)
        .post('/api/recipes')
        .send({
          name: 'Sales Clean Recipe',
          fromJobId: jobId,
          autoHealOnDrift: false,
        })
        .expect(201);
      const recipeId = recipeRes.body.recipe.id as string;

      const freshCsv = ['region,revenue', '  North  ,$500', 'South,$600'].join('\n');
      const replayRes = await request(app)
        .post(`/api/recipes/${recipeId}/run`)
        .attach('files', Buffer.from(freshCsv, 'utf8'), 'sales_month2.csv')
        .field('name', 'Month 2 Sales')
        .expect(201);

      expect(replayRes.body.usedLlmAutoHeal).toBe(false);
      expect(replayRes.body.llmTokensUsed).toBe(0);
      expect(replayRes.body.audit_report.provider_used).toBe('recipe');
      expect(replayRes.body.recipe.runCount).toBe(1);
      expect(replayRes.body.dataset.rowCount).toBe(2);
      // Still ONLY 1 LLM call total across both jobs!
      expect(llmCalls).toBe(1);
    } finally {
      appDb.close();
    }
  }, 30_000);

  it('cancels an active queued/running async curation job cleanly', async () => {
    const dir = makeTempDir();
    const slowFetch: FetchLike = async () => {
      await new Promise((r) => setTimeout(r, 4000));
      return makeOpenAiJsonResponse(`\`\`\`python\n${VALID_CLEAN_SCRIPT}\n\`\`\``);
    };

    const { app, appDb } = createApp({
      dataDir: dir,
      dbPath: path.join(dir, 'test.db'),
      llmFetch: slowFetch,
    });
    try {
      await request(app)
        .put('/api/settings/ai')
        .send({
          mode: 'local',
          provider: 'lmstudio',
          model: 'slow-mock',
          base_url: 'http://localhost:1234/v1',
          privacy_mode_schema_only: true,
          max_retries: 2,
          max_row_drop_pct: 30,
        })
        .expect(200);

      const csv = 'region,revenue\nNorth,100\nSouth,200\n';
      const startRes = await request(app)
        .post('/api/curation/run?async=true')
        .attach('files', Buffer.from(csv, 'utf8'), 'slow.csv')
        .expect(202);
      const jobId = startRes.body.job_id as string;

      const cancelRes = await request(app)
        .post(`/api/curation/jobs/${jobId}/cancel`)
        .expect(200);
      expect(cancelRes.body.cancelled).toBe(true);
      expect(cancelRes.body.status).toBe('cancelled');

      const sseRes = await request(app).get(`/api/curation/jobs/${jobId}/events`).expect(200);
      const events = parseSseEvents(sseRes.text);
      expect(events.some((e) => e.stage === 'cancelled')).toBe(true);
    } finally {
      appDb.close();
    }
  });

  it('compiles structured deterministic step recipes (0 LLM tokens) and auto-heals on schema drift when enabled', async () => {
    const dir = makeTempDir();
    let llmCalls = 0;
    const driftHealFetch: FetchLike = async () => {
      llmCalls++;
      return makeOpenAiJsonResponse(`\`\`\`python\n${DRIFT_HEALED_SCRIPT}\n\`\`\``, 410);
    };

    const { app, appDb } = createApp({
      dataDir: dir,
      dbPath: path.join(dir, 'test.db'),
      llmFetch: driftHealFetch,
    });
    try {
      await request(app)
        .put('/api/settings/ai')
        .send({
          mode: 'local',
          provider: 'lmstudio',
          model: 'heal-mock',
          base_url: 'http://localhost:1234/v1',
          privacy_mode_schema_only: true,
          max_retries: 2,
          max_row_drop_pct: 30,
        })
        .expect(200);

      // 1. Structured step recipe: trim -> regex strip '$' -> cast float -> calc net_profit -> dedup -> Pandera non-null
      const stepRecipeRes = await request(app)
        .post('/api/recipes')
        .send({
          name: 'Finance Step Pipeline',
          kind: 'steps',
          autoHealOnDrift: true,
          steps: [
            { type: 'trim_whitespace' },
            { type: 'regex_replace', column: 'revenue', pattern: '[$,]', replacement: '' },
            { type: 'cast', column: 'revenue', dtype: 'float' },
            { type: 'cast', column: 'cost', dtype: 'float' },
            { type: 'calculated_col', name: 'net_profit', expression: 'revenue - cost' },
            { type: 'deduplicate', keep: 'first' },
            { type: 'pandera_rules', rules: [{ column: 'revenue', nullable: false, min: 0 }] },
          ],
        })
        .expect(201);

      const recipeId = stepRecipeRes.body.recipe.id as string;
      expect(stepRecipeRes.body.recipe.version).toBe(1);

      const cleanableCsv = [
        'region,revenue,cost',
        '  North ,$100,40',
        'South,$250,100',
        'East,$300,120',
        'West,$400,150',
        'North,$100,40',
      ].join('\n');

      // Run on matching schema -> 0 LLM calls!
      const run1 = await request(app)
        .post(`/api/recipes/${recipeId}/run`)
        .attach('files', Buffer.from(cleanableCsv, 'utf8'), 'fin.csv')
        .expect(201);
      expect(llmCalls).toBe(0);
      expect(run1.body.usedLlmAutoHeal).toBe(false);
      expect(run1.body.llmTokensUsed).toBe(0);
      expect(run1.body.dataset.rowCount).toBe(4);
      expect(
        (run1.body.dataset.columns as Array<{ name: string }>).some((c) => c.name === 'net_profit'),
      ).toBe(true);

      // 2. Now feed a DRIFTED CSV where `revenue` was renamed to `gross_sales`!
      // Auto-heal triggers once, repairs the script, verifies via DuckDB, and increments recipe to v2!
      const driftedCsv = [
        'region,gross_sales',
        '  North  ,$500',
        'South,$700',
      ].join('\n');

      const runDrift = await request(app)
        .post(`/api/recipes/${recipeId}/run`)
        .attach('files', Buffer.from(driftedCsv, 'utf8'), 'fin_drifted.csv')
        .expect(201);
      expect(llmCalls).toBe(1);
      expect(runDrift.body.usedLlmAutoHeal).toBe(true);
      expect(runDrift.body.llmTokensUsed).toBe(410);
      expect(runDrift.body.recipe.version).toBe(2);
      expect(runDrift.body.dataset.rowCount).toBe(2);

      // 3. Replay upgraded v2 recipe on another `gross_sales` file -> back to 0 LLM calls!
      const runV2 = await request(app)
        .post(`/api/recipes/${recipeId}/run`)
        .attach('files', Buffer.from(driftedCsv, 'utf8'), 'fin_v2.csv')
        .expect(201);
      expect(llmCalls).toBe(1);
      expect(runV2.body.usedLlmAutoHeal).toBe(false);
      expect(runV2.body.llmTokensUsed).toBe(0);
      expect(runV2.body.recipe.version).toBe(2);
    } finally {
      appDb.close();
    }
  }, 30_000);

  it('curates an existing connected SQL dataset via /api/curation/run-from-dataset/:datasetId without mutating the source', async () => {
    const dir = makeTempDir();
    // Create an external SQLite DB with dirty rows
    const extDbPath = path.join(dir, 'external_orders.sqlite');
    const extDb = new DatabaseSync(extDbPath);
    extDb.exec(`
      CREATE TABLE raw_orders (id INTEGER, region TEXT, amount TEXT);
      INSERT INTO raw_orders VALUES (1, '  North ', '$120');
      INSERT INTO raw_orders VALUES (2, 'South  ', '$240');
      INSERT INTO raw_orders VALUES (3, 'East', '$360');
      INSERT INTO raw_orders VALUES (4, 'West', '$480');
      INSERT INTO raw_orders VALUES (1, '  North ', '$120');
    `);
    extDb.close();

    const prevAllow = process.env.PRISM_ALLOW_LOCAL_SQLITE_PATH;
    process.env.PRISM_ALLOW_LOCAL_SQLITE_PATH = 'true';

    let llmCalls = 0;
    const neverCalledFetch: FetchLike = async () => {
      llmCalls++;
      throw new Error('LLM should not be called for deterministic recipe run on SQL dataset.');
    };

    const { app, appDb } = createApp({
      dataDir: dir,
      dbPath: path.join(dir, 'test.db'),
      llmFetch: neverCalledFetch,
    });
    try {
      // Connect external SQLite table as a Prism SQL dataset
      const sqlConn = await request(app)
        .post('/api/datasets/sql')
        .send({
          name: 'Raw SQL Orders',
          engine: 'sqlite',
          sqlitePath: extDbPath,
          mode: 'table',
          tableName: 'raw_orders',
        })
        .expect(201);
      const sqlDatasetId = sqlConn.body.dataset.id as string;
      expect(sqlConn.body.dataset.rowCount).toBe(5);

      // Create deterministic 0-token step recipe
      const recipeRes = await request(app)
        .post('/api/recipes')
        .send({
          name: 'SQL Orders Cleanse',
          kind: 'steps',
          steps: [
            { type: 'trim_whitespace' },
            { type: 'regex_replace', column: 'amount', pattern: '[$,]', replacement: '' },
            { type: 'cast', column: 'amount', dtype: 'float' },
            { type: 'deduplicate', subset: ['id'], keep: 'first' },
            { type: 'pandera_rules', rules: [{ column: 'amount', nullable: false, min: 0 }] },
          ],
        })
        .expect(201);

      // Pipe existing SQL dataset through the recipe via run-from-dataset!
      const curatedRes = await request(app)
        .post(`/api/curation/run-from-dataset/${sqlDatasetId}`)
        .send({
          recipeId: recipeRes.body.recipe.id,
          name: 'Curated SQL Orders',
        })
        .expect(201);

      expect(llmCalls).toBe(0);
      expect(curatedRes.body.usedLlmAutoHeal).toBe(false);
      expect(curatedRes.body.dataset.name).toBe('Curated SQL Orders');
      expect(curatedRes.body.dataset.storageFormat).toBe('parquet');
      expect(curatedRes.body.dataset.rowCount).toBe(4);

      // Verify original SQL dataset remained completely unmutated (still 5 rows)
      const origAfter = await request(app).get(`/api/datasets/${sqlDatasetId}`).expect(200);
      expect(origAfter.body.dataset.rowCount).toBe(5);
    } finally {
      appDb.close();
      if (prevAllow === undefined) delete process.env.PRISM_ALLOW_LOCAL_SQLITE_PATH;
      else process.env.PRISM_ALLOW_LOCAL_SQLITE_PATH = prevAllow;
    }
  }, 30_000);
});
