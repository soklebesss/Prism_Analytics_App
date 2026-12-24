import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_DATA_DIR = path.resolve(__dirname, '../../data');

export interface AppDatabaseOptions {
  dbPath?: string;
  dataDir?: string;
}

export class AppDatabase {
  public readonly db: DatabaseSync;
  public readonly dataDir: string;
  public readonly dbPath: string;
  private readonly closeHooks: Array<() => void> = [];

  constructor(options: AppDatabaseOptions = {}) {
    this.dataDir = options.dataDir ?? DEFAULT_DATA_DIR;
    this.dbPath = options.dbPath ?? path.join(this.dataDir, 'analytics.db');

    fs.mkdirSync(this.dataDir, { recursive: true });
    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }

    this.db = new DatabaseSync(this.dbPath);
    this.initialize();
  }

  private initialize(): void {
    this.db.exec('PRAGMA foreign_keys = ON;');
    if (this.dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS datasets (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        source_type TEXT NOT NULL,
        source_subtype TEXT NOT NULL,
        source_config_encrypted TEXT,
        source_summary TEXT NOT NULL,
        table_name TEXT NOT NULL UNIQUE,
        row_count INTEGER NOT NULL DEFAULT 0,
        columns_json TEXT NOT NULL,
        suggestions_json TEXT NOT NULL,
        last_synced_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS dashboards (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        global_filters_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS widgets (
        id TEXT PRIMARY KEY,
        dashboard_id TEXT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
        dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        subtitle TEXT,
        chart_config_json TEXT NOT NULL,
        layout_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_widgets_dashboard ON widgets(dashboard_id);
      CREATE INDEX IF NOT EXISTS idx_widgets_dataset ON widgets(dataset_id);

      CREATE TABLE IF NOT EXISTS ai_settings (
        id TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        base_url TEXT,
        api_key_encrypted TEXT,
        privacy_mode_schema_only INTEGER NOT NULL DEFAULT 0,
        max_retries INTEGER NOT NULL DEFAULT 3,
        max_row_drop_pct REAL NOT NULL DEFAULT 20.0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS curation_jobs (
        id TEXT PRIMARY KEY,
        dataset_id TEXT REFERENCES datasets(id) ON DELETE SET NULL,
        status TEXT NOT NULL,
        provider_used TEXT NOT NULL,
        model_used TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        files_processed_json TEXT NOT NULL DEFAULT '[]',
        output_files_json TEXT NOT NULL DEFAULT '[]',
        metrics_json TEXT NOT NULL DEFAULT '{}',
        warnings_json TEXT NOT NULL DEFAULT '[]',
        audit_report_json TEXT,
        generated_script_path TEXT,
        error_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_curation_jobs_dataset ON curation_jobs(dataset_id);

      CREATE TABLE IF NOT EXISTS workspace_settings (
        id TEXT PRIMARY KEY,
        settings_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ai_usage_logs (
        id TEXT PRIMARY KEY,
        job_id TEXT,
        operation TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        used_fallback INTEGER NOT NULL DEFAULT 0,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        error_summary TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage_logs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_ai_usage_job ON ai_usage_logs(job_id);

      CREATE TABLE IF NOT EXISTS saved_connections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        description TEXT,
        summary TEXT NOT NULL,
        config_encrypted TEXT NOT NULL,
        has_secrets INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_saved_connections_kind ON saved_connections(kind);

      CREATE TABLE IF NOT EXISTS dataset_metrics (
        id TEXT PRIMARY KEY,
        dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        label TEXT NOT NULL,
        expression TEXT NOT NULL,
        description TEXT,
        number_format TEXT NOT NULL DEFAULT 'plain',
        currency_symbol TEXT,
        is_aggregate INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(dataset_id, name)
      );

      CREATE INDEX IF NOT EXISTS idx_dataset_metrics_dataset ON dataset_metrics(dataset_id);

      CREATE TABLE IF NOT EXISTS saved_queries (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        sql TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS dataset_relationships (
        id TEXT PRIMARY KEY,
        name TEXT,
        left_dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
        left_column TEXT NOT NULL,
        right_dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
        right_column TEXT NOT NULL,
        join_type TEXT NOT NULL DEFAULT 'left',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(left_dataset_id, left_column, right_dataset_id, right_column)
      );

      CREATE INDEX IF NOT EXISTS idx_relationships_left ON dataset_relationships(left_dataset_id);
      CREATE INDEX IF NOT EXISTS idx_relationships_right ON dataset_relationships(right_dataset_id);

      CREATE TABLE IF NOT EXISTS curation_recipes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        kind TEXT NOT NULL DEFAULT 'script',
        script_code TEXT NOT NULL,
        steps_json TEXT NOT NULL DEFAULT '[]',
        auto_heal_on_drift INTEGER NOT NULL DEFAULT 0,
        version INTEGER NOT NULL DEFAULT 1,
        source_job_id TEXT,
        last_run_at TEXT,
        run_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS dataset_versions (
        id TEXT PRIMARY KEY,
        dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
        version_number INTEGER NOT NULL,
        trigger TEXT NOT NULL DEFAULT 'initial',
        note TEXT,
        parquet_path TEXT NOT NULL,
        row_count INTEGER NOT NULL DEFAULT 0,
        column_count INTEGER NOT NULL DEFAULT 0,
        columns_json TEXT NOT NULL DEFAULT '[]',
        size_bytes INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        UNIQUE(dataset_id, version_number)
      );

      CREATE INDEX IF NOT EXISTS idx_dataset_versions_ds ON dataset_versions(dataset_id, version_number DESC);

      CREATE TABLE IF NOT EXISTS refresh_schedules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
        cron_expression TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        recipe_id TEXT REFERENCES curation_recipes(id) ON DELETE SET NULL,
        next_run_at TEXT,
        last_run_at TEXT,
        last_status TEXT,
        last_error TEXT,
        run_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_refresh_schedules_ds ON refresh_schedules(dataset_id);

      CREATE TABLE IF NOT EXISTS schedule_runs (
        id TEXT PRIMARY KEY,
        schedule_id TEXT NOT NULL REFERENCES refresh_schedules(id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT NOT NULL,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        rows_after INTEGER,
        recipe_dataset_id TEXT,
        error_message TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_schedule_runs_sched ON schedule_runs(schedule_id, started_at DESC);

      CREATE TABLE IF NOT EXISTS alert_rules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        dataset_id TEXT NOT NULL REFERENCES datasets(id) ON DELETE CASCADE,
        rule_type TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        metric_column TEXT,
        aggregation TEXT NOT NULL DEFAULT 'sum',
        operator TEXT NOT NULL DEFAULT 'gt',
        threshold REAL NOT NULL DEFAULT 0,
        date_column TEXT,
        date_granularity TEXT NOT NULL DEFAULT 'day',
        baseline_window INTEGER NOT NULL DEFAULT 3,
        cooldown_minutes INTEGER NOT NULL DEFAULT 60,
        channel_type TEXT NOT NULL DEFAULT 'webhook_json',
        channel_config_encrypted TEXT NOT NULL,
        last_evaluated_at TEXT,
        last_triggered_at TEXT,
        last_value REAL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_alert_rules_ds ON alert_rules(dataset_id);

      CREATE TABLE IF NOT EXISTS alert_events (
        id TEXT PRIMARY KEY,
        rule_id TEXT NOT NULL REFERENCES alert_rules(id) ON DELETE CASCADE,
        dataset_id TEXT NOT NULL,
        severity TEXT NOT NULL DEFAULT 'warning',
        status TEXT NOT NULL,
        observed_value REAL,
        threshold_value REAL,
        message TEXT NOT NULL,
        delivery_error TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_alert_events_created ON alert_events(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_alert_events_rule ON alert_events(rule_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS dashboard_briefings (
        id TEXT PRIMARY KEY,
        dashboard_id TEXT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        executive_summary TEXT NOT NULL,
        sections_json TEXT NOT NULL DEFAULT '[]',
        markdown TEXT NOT NULL,
        facts_json TEXT NOT NULL DEFAULT '[]',
        provider_used TEXT NOT NULL,
        model_used TEXT NOT NULL,
        used_fallback INTEGER NOT NULL DEFAULT 0,
        delivery_status TEXT NOT NULL DEFAULT 'none',
        delivery_error TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_dashboard_briefings_dash ON dashboard_briefings(dashboard_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS briefing_schedules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        dashboard_id TEXT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
        cron_expression TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        focus_prompt TEXT,
        include_anomalies INTEGER NOT NULL DEFAULT 1,
        channel_type TEXT NOT NULL DEFAULT 'webhook_json',
        channel_config_encrypted TEXT NOT NULL,
        next_run_at TEXT,
        last_run_at TEXT,
        last_status TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_briefing_schedules_dash ON briefing_schedules(dashboard_id);
      CREATE INDEX IF NOT EXISTS idx_briefing_schedules_next ON briefing_schedules(enabled, next_run_at);

      CREATE TABLE IF NOT EXISTS api_tokens (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        token_prefix TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        scopes_json TEXT NOT NULL DEFAULT '["read"]',
        last_used_at TEXT,
        expires_at TEXT,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_api_tokens_hash ON api_tokens(token_hash);
    `);

    // Idempotent schema migrations for existing local SQLite databases
    this.ensureColumn('ai_settings', 'fallback_enabled', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('ai_settings', 'fallback_mode', 'TEXT');
    this.ensureColumn('ai_settings', 'fallback_provider', 'TEXT');
    this.ensureColumn('ai_settings', 'fallback_model', 'TEXT');
    this.ensureColumn('ai_settings', 'fallback_base_url', 'TEXT');
    this.ensureColumn('ai_settings', 'max_tokens_per_job', 'INTEGER');

    // Phase 3: Native Parquet dataset storage + Data Dictionary / PII metadata
    this.ensureColumn('datasets', 'storage_format', "TEXT NOT NULL DEFAULT 'sqlite'");
    this.ensureColumn('datasets', 'parquet_path', 'TEXT');
    this.ensureColumn('datasets', 'column_metadata_json', "TEXT NOT NULL DEFAULT '{}'");

    // Phase 4: Dashboard What-If / Scenario parameters
    this.ensureColumn('dashboards', 'parameters_json', "TEXT NOT NULL DEFAULT '[]'");
  }

  public onClose(hook: () => void): void {
    this.closeHooks.push(hook);
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const cols = this.db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${definition}`);
    }
  }

  public close(): void {
    for (const hook of this.closeHooks) {
      try {
        hook();
      } catch {
        // Ignore hook cleanup errors
      }
    }
    this.closeHooks.length = 0;
    this.db.close();
  }
}
