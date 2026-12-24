import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CurationAuditReport, DatasetDetail } from '@prism/shared';
import { createApp } from '../app.js';
import type { FetchLike } from '../services/ai/llmClient.js';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Dataset Curation Pipeline End-to-End (All 5 Scenarios)', () => {
  let tmpDir: string;
  let llmResponder: (url: string, body: Record<string, unknown>, headers: Record<string, string>) => Response;
  let capturedPrompts: Array<{ url: string; userPrompt: string; headers: Record<string, string> }>;
  let created: ReturnType<typeof createApp>;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-curation-e2e-'));
    capturedPrompts = [];
    llmResponder = () => jsonResponse({ message: { content: 'OK' } });

    const mockFetch: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const parsedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      let userPrompt = '';
      if (Array.isArray(parsedBody.messages)) {
        const last = parsedBody.messages[parsedBody.messages.length - 1] as { content?: string };
        userPrompt = String(last?.content ?? '');
      }
      capturedPrompts.push({ url, userPrompt, headers });
      return llmResponder(url, parsedBody, headers);
    };

    created = createApp({
      dbPath: path.join(tmpDir, 'curation_e2e.db'),
      dataDir: tmpDir,
      llmFetch: mockFetch,
    });
  });

  afterAll(() => {
    created.appDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it(
    'Scenario 1: Cleans a single dirty CSV (mixed dates, currency, duplicates, whitespace), passes verification, and feeds unchanged Prism analytics',
    async () => {
    const dirtyCsv = [
      'order_date,region,amount,discount',
      '2025-01-05, north ,"$1,250.50",10',
      '02/14/2025,NORTH,$850.00,-5',
      '2025-01-05, north ,"$1,250.50",10',
      '2025-03-10, South ,$420.25,0',
      '04/01/2025,SOUTH ,$980.00,15',
      '2025-05-12, west ,"$1,100.00",5',
    ].join('\n');

    const cleanScript = `
import polars as pl
import pandera.polars as pa

lf = pl.scan_csv(RAW_FILES["dirty_sales.csv"], infer_schema_length=0)
df = lf.collect()

region_map = VALUE_MAPPINGS.get("region", {})
df = df.with_columns([
    pl.coalesce([
        pl.col("order_date").str.strip_chars().str.to_date("%Y-%m-%d", strict=False),
        pl.col("order_date").str.strip_chars().str.to_date("%m/%d/%Y", strict=False),
    ]).alias("order_date"),
    pl.col("region").str.strip_chars().replace(region_map).str.to_titlecase().alias("region"),
    pl.col("amount").str.replace_all(r"[$,\\s]", "").cast(pl.Float64).alias("amount"),
    pl.col("discount").cast(pl.Float64).alias("discount"),
]).unique(maintain_order=True)

neg_count = df.filter(pl.col("discount") < 0).height
if neg_count > 0:
    record_warning(f"Column 'discount' had {neg_count} negative values clamped to 0")
    df = df.with_columns(pl.when(pl.col("discount") < 0).then(0.0).otherwise(pl.col("discount")).alias("discount"))

schema = pa.DataFrameSchema({
    "order_date": pa.Column(pl.Date, nullable=False),
    "region": pa.Column(pl.String, nullable=False),
    "amount": pa.Column(pl.Float64, nullable=False, checks=pa.Check.ge(0)),
    "discount": pa.Column(pl.Float64, nullable=False, checks=pa.Check.ge(0)),
})
validated = schema.validate(df)
assert validated.height > 0
validated.write_parquet(OUTPUT_DIR / "dirty_sales_clean.parquet")
`;

    llmResponder = (_url, body) => {
      if (body.format === 'json') {
        return jsonResponse({
          message: {
            content: JSON.stringify({
              region: {
                ' north ': 'North',
                north: 'North',
                NORTH: 'North',
                ' South ': 'South',
                'SOUTH ': 'South',
                ' west ': 'West',
              },
            }),
          },
        });
      }
      return jsonResponse({
        message: { content: '```python\n' + cleanScript + '\n```' },
      });
    };

    const res = await request(created.app)
      .post('/api/curation/run')
      .field('name', 'Cleaned Sales 2025')
      .attach('files', Buffer.from(dirtyCsv, 'utf8'), 'dirty_sales.csv')
      .expect(201);

    const report = res.body.audit_report as CurationAuditReport;
    const dataset = res.body.dataset as DatasetDetail;

    expect(report.status).toBe('warning'); // script emitted 1 warning about clamped negative discount
    expect(report.attempts).toBe(1);
    expect(report.files_processed).toEqual(['dirty_sales.csv']);
    expect(report.output_files).toEqual(['curated/dirty_sales_clean.parquet']);
    expect(report.metrics.raw_rows).toBe(6);
    expect(report.metrics.clean_rows).toBe(5);
    expect(report.metrics.rows_removed).toBe(1);
    expect(report.warnings.some((w) => w.includes('negative values clamped to 0'))).toBe(true);
    expect(dataset.name).toBe('Cleaned Sales 2025');
    expect(dataset.rowCount).toBe(5);

    // Existing analytics reporting engine works seamlessly on the curated dataset
    const queryRes = await request(created.app)
      .post(`/api/datasets/${dataset.id}/query`)
      .send({
        config: {
          chartType: 'bar',
          title: 'Clean Amount by Region',
          xColumn: 'region',
          yColumn: 'amount',
          aggregation: 'sum',
          sortBy: 'y_desc',
        },
      })
      .expect(200);
    expect(queryRes.body.categories).toEqual(['North', 'South', 'West']);
    expect(queryRes.body.series[0].values).toEqual([2100.5, 1400.25, 1100]);

    // Audit report and persisted script endpoints work
    const auditRes = await request(created.app)
      .get(`/api/curation/datasets/${dataset.id}/audit`)
      .expect(200);
    expect(auditRes.body.audit_report.job_id).toBe(report.job_id);

    const scriptRes = await request(created.app)
      .get(`/api/curation/jobs/${report.job_id}/script`)
      .expect(200);
    expect(scriptRes.body.code).toContain('DataFrameSchema');
    },
    20_000,
  );

  it(
    'Scenario 2: Curates and joins multi-file dirty datasets (orders.csv + customers.json) without mutating raw inputs',
    async () => {
    const ordersCsv = [
      'order_id,customer_id,revenue',
      '1," 101 ",$500.00',
      '2,102,$750.00',
      '3,103,$300.00',
      '4,999,$125.00',
    ].join('\n');
    const customersJson = JSON.stringify([
      { customer_id: 101, segment: ' enterprise ' },
      { customer_id: 102, segment: 'Pro' },
      { customer_id: 103, segment: 'ENTERPRISE' },
    ]);

    const ordersHash = crypto.createHash('sha256').update(ordersCsv).digest('hex');
    const customersHash = crypto.createHash('sha256').update(customersJson).digest('hex');

    const joinScript = `
import polars as pl
import pandera.polars as pa

orders = pl.scan_csv(RAW_FILES["orders.csv"], infer_schema_length=0).with_columns([
    pl.col("order_id").str.strip_chars().cast(pl.Int64),
    pl.col("customer_id").str.strip_chars().cast(pl.Int64),
    pl.col("revenue").str.replace_all(r"[$,\\s]", "").cast(pl.Float64),
]).collect()

customers = pl.read_json(RAW_FILES["customers.json"]).with_columns([
    pl.col("customer_id").cast(pl.Int64),
    pl.col("segment").str.strip_chars().str.to_titlecase(),
])

joined = orders.join(customers, on="customer_id", how="left").with_columns(
    pl.col("segment").fill_null("Unknown")
)

schema = pa.DataFrameSchema({
    "order_id": pa.Column(pl.Int64, nullable=False),
    "customer_id": pa.Column(pl.Int64, nullable=False),
    "revenue": pa.Column(pl.Float64, nullable=False),
    "segment": pa.Column(pl.String, nullable=False),
})
validated = schema.validate(joined)
validated.write_parquet(OUTPUT_DIR / "orders_enriched_clean.parquet")
`;

    llmResponder = (_url, body) => {
      if (body.format === 'json') {
        return jsonResponse({ message: { content: '{}' } });
      }
      return jsonResponse({ message: { content: '```python\n' + joinScript + '\n```' } });
    };

    const res = await request(created.app)
      .post('/api/curation/run')
      .field('name', 'Orders + Customers')
      .attach('files', Buffer.from(ordersCsv, 'utf8'), 'orders.csv')
      .attach('files', Buffer.from(customersJson, 'utf8'), 'customers.json')
      .expect(201);

    const report = res.body.audit_report as CurationAuditReport;
    expect(report.status).toBe('success');
    expect(report.files_processed).toEqual(['orders.csv', 'customers.json']);
    expect(report.metrics.raw_rows).toBe(4);
    expect(report.metrics.clean_rows).toBe(4);

    // Confirm raw staged files are untouched byte-for-byte
    const rawDir = path.join(tmpDir, 'curation', 'jobs', report.job_id, 'raw');
    expect(
      crypto.createHash('sha256').update(fs.readFileSync(path.join(rawDir, 'orders.csv'))).digest('hex'),
    ).toBe(ordersHash);
    expect(
      crypto.createHash('sha256').update(fs.readFileSync(path.join(rawDir, 'customers.json'))).digest('hex'),
    ).toBe(customersHash);
    },
    20_000,
  );

  it(
    'Scenario 3: Self-healing retry loop catches Attempt 1 error, feeds stderr back to LLM, and succeeds on Attempt 2',
    async () => {
    const csv = 'id,val\n1,10\n2,20\n3,30\n4,40\n';
    let plannerCalls = 0;
    let sawStderrOnAttempt2 = false;

    const buggyScript = `
import polars as pl
import pandera.polars as pa

df = pl.scan_csv(RAW_FILES["retry_test.csv"]).select(["id", "non_existent_col"]).collect()
schema = pa.DataFrameSchema({"id": pa.Column(pl.Int64)})
schema.validate(df).write_parquet(OUTPUT_DIR / "retry_clean.parquet")
`;

    const fixedScript = `
import polars as pl
import pandera.polars as pa

df = pl.scan_csv(RAW_FILES["retry_test.csv"]).collect()
schema = pa.DataFrameSchema({
    "id": pa.Column(pl.Int64, nullable=False),
    "val": pa.Column(pl.Int64, nullable=False),
})
schema.validate(df).write_parquet(OUTPUT_DIR / "retry_clean.parquet")
`;

    llmResponder = (_url, body) => {
      plannerCalls++;
      const messages = (body.messages as Array<{ content: string }>) ?? [];
      const userMsg = messages[messages.length - 1]?.content ?? '';
      if (plannerCalls === 1) {
        return jsonResponse({ message: { content: '```python\n' + buggyScript + '\n```' } });
      }
      if (userMsg.includes('non_existent_col') || userMsg.includes('ColumnNotFoundError')) {
        sawStderrOnAttempt2 = true;
      }
      return jsonResponse({ message: { content: '```python\n' + fixedScript + '\n```' } });
    };

    const res = await request(created.app)
      .post('/api/curation/run')
      .field('name', 'Self-Healed Dataset')
      .attach('files', Buffer.from(csv, 'utf8'), 'retry_test.csv')
      .expect(201);

    const report = res.body.audit_report as CurationAuditReport;
    expect(report.status).toBe('success');
    expect(report.attempts).toBe(2);
    expect(sawStderrOnAttempt2).toBe(true);

    // Both attempt_1.py and attempt_2.py must be saved for auditability
    const scriptsDir = path.join(tmpDir, 'curation', 'jobs', report.job_id, 'scripts');
    expect(fs.existsSync(path.join(scriptsDir, 'attempt_1.py'))).toBe(true);
    expect(fs.existsSync(path.join(scriptsDir, 'attempt_2.py'))).toBe(true);
    },
    20_000,
  );

  it(
    'Scenario 4: Blocks forbidden AST imports and fails hardcoded >20% silent row-drop verification gate',
    async () => {
    const csv = ['id,val', ...Array.from({ length: 10 }, (_, i) => `${i + 1},${(i + 1) * 10}`)].join(
      '\n',
    );

    // 4A: Malicious import script must be rejected by AST gate before execution
    llmResponder = () =>
      jsonResponse({
        message: {
          content: '```python\nimport os\nos.system("echo pwned")\n```',
        },
      });

    const astBlocked = await request(created.app)
      .post('/api/curation/run')
      .attach('files', Buffer.from(csv, 'utf8'), 'sec.csv')
      .expect(422);

    expect(astBlocked.body.audit_report.status).toBe('failed');
    expect(astBlocked.body.audit_report.error_summary).toContain('AST Security Gate');
    expect(astBlocked.body.dataset).toBeUndefined();

    // 4B: Valid Polars+Pandera script silently dropping 50% of valid rows MUST fail verification gate
    const silentDropScript = `
import polars as pl
import pandera.polars as pa

df = pl.scan_csv(RAW_FILES["drop_test.csv"]).filter(pl.col("id") <= 5).collect()
schema = pa.DataFrameSchema({
    "id": pa.Column(pl.Int64, nullable=False),
    "val": pa.Column(pl.Int64, nullable=False),
})
schema.validate(df).write_parquet(OUTPUT_DIR / "drop_clean.parquet")
`;
    llmResponder = () =>
      jsonResponse({
        message: { content: '```python\n' + silentDropScript + '\n```' },
      });

    const gateBlocked = await request(created.app)
      .post('/api/curation/run')
      .attach('files', Buffer.from(csv, 'utf8'), 'drop_test.csv')
      .expect(422);

    expect(gateBlocked.body.audit_report.status).toBe('failed');
    expect(gateBlocked.body.audit_report.error_summary).toContain('Row-retention gate failed');
    expect(gateBlocked.body.dataset).toBeUndefined();
    },
    20_000,
  );

  it(
    'Scenario 5: Enforces Schema-Only Privacy Mode (no sample rows sent to cloud LLM) and never exposes encrypted API keys',
    async () => {
    const secretCloudKey = 'sk-ant-cloud-privacy-key-4321';

    // Switch settings to Cloud Anthropic with Schema-Only Privacy Mode ON
    await request(created.app)
      .put('/api/settings/ai')
      .send({
        mode: 'cloud',
        provider: 'anthropic',
        model: 'claude-sonnet-4-20250514',
        api_key: secretCloudKey,
        privacy_mode_schema_only: true,
        max_retries: 2,
        max_row_drop_pct: 20,
      })
      .expect(200);

    const sensitiveCsv = [
      'ssn_token,region,salary',
      'SECRET_PERSON_ALICE, north ,95000',
      'SECRET_PERSON_BOB,NORTH,105000',
      'SECRET_PERSON_CAROL,South,115000',
    ].join('\n');

    capturedPrompts = [];
    const safeScript = `
import polars as pl
import pandera.polars as pa

df = pl.scan_csv(RAW_FILES["private_hr.csv"]).with_columns(
    pl.col("region").str.strip_chars().str.to_titlecase()
).collect()
schema = pa.DataFrameSchema({
    "ssn_token": pa.Column(pl.String, nullable=False),
    "region": pa.Column(pl.String, nullable=False),
    "salary": pa.Column(pl.Int64, nullable=False),
})
schema.validate(df).write_parquet(OUTPUT_DIR / "private_hr_clean.parquet")
`;

    llmResponder = (url) => {
      expect(url).toContain('anthropic.com/v1/messages');
      return jsonResponse({
        content: [{ type: 'text', text: '```python\n' + safeScript + '\n```' }],
      });
    };

    const res = await request(created.app)
      .post('/api/curation/run')
      .field('name', 'Private HR Clean')
      .attach('files', Buffer.from(sensitiveCsv, 'utf8'), 'private_hr.csv')
      .expect(201);

    const report = res.body.audit_report as CurationAuditReport;
    expect(report.provider_used).toBe('anthropic');
    expect(report.model_used).toBe('claude-sonnet-4-20250514');
    expect(report.privacy_mode_schema_only).toBe(true);

    // Crucial privacy guarantee: NO sample row strings ever sent to Anthropic!
    expect(capturedPrompts.length).toBe(1);
    const sentPrompt = capturedPrompts[0]!.userPrompt;
    expect(sentPrompt).not.toContain('SECRET_PERSON_ALICE');
    expect(sentPrompt).not.toContain('SECRET_PERSON_BOB');
    expect(sentPrompt).not.toContain('sample_rows');
    expect(capturedPrompts[0]!.headers['x-api-key']).toBe(secretCloudKey);

    // Crucial security guarantee: API key NEVER appears in audit report or saved script
    expect(JSON.stringify(res.body)).not.toContain(secretCloudKey);
    const savedScript = fs.readFileSync(report.generated_script_path, 'utf8');
    expect(savedScript).not.toContain(secretCloudKey);
    },
    20_000,
  );
});
