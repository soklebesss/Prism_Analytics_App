import crypto from 'node:crypto';
import type {
  AggregationType,
  AlertChannelConfigInput,
  AlertChannelConfigPublic,
  AlertChannelType,
  AlertConditionOp,
  AlertEvent,
  AlertRule,
  AlertRuleInput,
  AlertRuleType,
  DateGranularity,
  RefreshSchedule,
  RefreshScheduleInput,
  ScheduleRunLog,
} from '@prism/shared';
import { decryptJson, encryptJson, maskApiKey } from '../utils/crypto.js';
import { getNextCronRun, parseCronExpression } from '../utils/cronParser.js';
import type { AppDatabase } from './database.js';

interface RawScheduleRow {
  id: string;
  name: string;
  dataset_id: string;
  cron_expression: string;
  enabled: number;
  recipe_id: string | null;
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: 'success' | 'failed' | 'running' | null;
  last_error: string | null;
  run_count: number;
  created_at: string;
  updated_at: string;
  dataset_name?: string;
  recipe_name?: string | null;
}

interface RawScheduleRunRow {
  id: string;
  schedule_id: string;
  status: 'success' | 'failed';
  started_at: string;
  finished_at: string;
  duration_ms: number;
  rows_after: number | null;
  recipe_dataset_id: string | null;
  error_message: string | null;
}

interface RawAlertRuleRow {
  id: string;
  name: string;
  dataset_id: string;
  rule_type: AlertRuleType;
  enabled: number;
  metric_column: string | null;
  aggregation: AggregationType;
  operator: AlertConditionOp;
  threshold: number;
  date_column: string | null;
  date_granularity: DateGranularity;
  baseline_window: number;
  cooldown_minutes: number;
  channel_type: AlertChannelType;
  channel_config_encrypted: string;
  last_evaluated_at: string | null;
  last_triggered_at: string | null;
  last_value: number | null;
  created_at: string;
  updated_at: string;
  dataset_name?: string;
}

interface RawAlertEventRow {
  id: string;
  rule_id: string;
  dataset_id: string;
  severity: 'warning' | 'critical';
  status: 'triggered' | 'delivered' | 'delivery_failed' | 'suppressed_cooldown';
  observed_value: number | null;
  threshold_value: number | null;
  message: string;
  delivery_error: string | null;
  created_at: string;
  rule_name?: string;
}

export interface DecryptedAlertChannel extends AlertChannelConfigInput {
  type: AlertChannelType;
}

export interface StoredAlertRule extends AlertRule {
  decryptedChannel: DecryptedAlertChannel;
}

function maskWebhookUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const tail = url.length > 10 ? url.slice(-4) : '';
    return `${parsed.origin}/...${tail}`;
  } catch {
    return maskApiKey(url);
  }
}

export class AutomationRepository {
  constructor(private readonly appDb: AppDatabase) {}

  private mapSchedule(row: RawScheduleRow): RefreshSchedule {
    return {
      id: row.id,
      name: row.name,
      datasetId: row.dataset_id,
      datasetName: row.dataset_name,
      cronExpression: row.cron_expression,
      enabled: Boolean(row.enabled),
      recipeId: row.recipe_id,
      recipeName: row.recipe_name ?? null,
      nextRunAt: row.next_run_at,
      lastRunAt: row.last_run_at,
      lastStatus: row.last_status,
      lastError: row.last_error,
      runCount: Number(row.run_count) || 0,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapScheduleRun(row: RawScheduleRunRow): ScheduleRunLog {
    return {
      id: row.id,
      scheduleId: row.schedule_id,
      status: row.status,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      durationMs: Number(row.duration_ms) || 0,
      rowsAfter: row.rows_after !== null && row.rows_after !== undefined ? Number(row.rows_after) : null,
      recipeDatasetId: row.recipe_dataset_id,
      errorMessage: row.error_message,
    };
  }

  private mapChannelPublic(type: AlertChannelType, decrypted: DecryptedAlertChannel): AlertChannelConfigPublic {
    return {
      type,
      webhookUrlMasked: maskWebhookUrl(decrypted.webhookUrl),
      hasWebhookUrl: Boolean(decrypted.webhookUrl),
      smtpHost: decrypted.smtpHost ?? null,
      smtpPort: decrypted.smtpPort ?? null,
      smtpSecure: Boolean(decrypted.smtpSecure),
      smtpUser: decrypted.smtpUser ?? null,
      hasSmtpPassword: Boolean(decrypted.smtpPassword),
      emailFrom: decrypted.emailFrom ?? null,
      emailTo: decrypted.emailTo ?? null,
    };
  }

  private mapAlertRule(row: RawAlertRuleRow): StoredAlertRule {
    const decrypted = decryptJson<DecryptedAlertChannel>(
      row.channel_config_encrypted,
      this.appDb.dataDir,
    );
    const channelType = row.channel_type || decrypted.type || 'webhook_json';
    return {
      id: row.id,
      name: row.name,
      datasetId: row.dataset_id,
      datasetName: row.dataset_name,
      ruleType: row.rule_type,
      enabled: Boolean(row.enabled),
      metricColumn: row.metric_column,
      aggregation: row.aggregation,
      operator: row.operator,
      threshold: Number(row.threshold),
      dateColumn: row.date_column,
      dateGranularity: row.date_granularity || 'day',
      baselineWindow: Number(row.baseline_window) || 3,
      cooldownMinutes: Number(row.cooldown_minutes) || 0,
      channel: this.mapChannelPublic(channelType, decrypted),
      lastEvaluatedAt: row.last_evaluated_at,
      lastTriggeredAt: row.last_triggered_at,
      lastValue: row.last_value !== null && row.last_value !== undefined ? Number(row.last_value) : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      decryptedChannel: { ...decrypted, type: channelType },
    };
  }

  public toPublicAlertRule(stored: StoredAlertRule): AlertRule {
    const { decryptedChannel: _omit, ...pub } = stored;
    return pub;
  }

  // ---- Refresh Schedules ----

  public listSchedules(datasetId?: string): RefreshSchedule[] {
    const sql = datasetId
      ? `SELECT s.*, d.name AS dataset_name, r.name AS recipe_name
         FROM refresh_schedules s
         LEFT JOIN datasets d ON d.id = s.dataset_id
         LEFT JOIN curation_recipes r ON r.id = s.recipe_id
         WHERE s.dataset_id = ?
         ORDER BY s.created_at DESC`
      : `SELECT s.*, d.name AS dataset_name, r.name AS recipe_name
         FROM refresh_schedules s
         LEFT JOIN datasets d ON d.id = s.dataset_id
         LEFT JOIN curation_recipes r ON r.id = s.recipe_id
         ORDER BY s.created_at DESC`;
    const rows = (
      datasetId ? this.appDb.db.prepare(sql).all(datasetId) : this.appDb.db.prepare(sql).all()
    ) as unknown as RawScheduleRow[];
    return rows.map((r) => this.mapSchedule(r));
  }

  public getSchedule(id: string): RefreshSchedule | null {
    const row = this.appDb.db
      .prepare(
        `SELECT s.*, d.name AS dataset_name, r.name AS recipe_name
         FROM refresh_schedules s
         LEFT JOIN datasets d ON d.id = s.dataset_id
         LEFT JOIN curation_recipes r ON r.id = s.recipe_id
         WHERE s.id = ?`,
      )
      .get(id) as unknown as RawScheduleRow | undefined;
    return row ? this.mapSchedule(row) : null;
  }

  public listDueSchedules(nowIso: string): RefreshSchedule[] {
    const rows = this.appDb.db
      .prepare(
        `SELECT s.*, d.name AS dataset_name, r.name AS recipe_name
         FROM refresh_schedules s
         LEFT JOIN datasets d ON d.id = s.dataset_id
         LEFT JOIN curation_recipes r ON r.id = s.recipe_id
         WHERE s.enabled = 1 AND s.next_run_at IS NOT NULL AND s.next_run_at <= ? AND (s.last_status IS NULL OR s.last_status != 'running')`,
      )
      .all(nowIso) as unknown as RawScheduleRow[];
    return rows.map((r) => this.mapSchedule(r));
  }

  public createSchedule(input: RefreshScheduleInput): RefreshSchedule {
    parseCronExpression(input.cronExpression);
    const id = `sch_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date();
    const nowIso = now.toISOString();
    const enabled = input.enabled !== false;
    const nextRunAt = enabled ? getNextCronRun(input.cronExpression, now).toISOString() : null;

    this.appDb.db
      .prepare(
        `INSERT INTO refresh_schedules (
          id, name, dataset_id, cron_expression, enabled, recipe_id,
          next_run_at, last_run_at, last_status, last_error, run_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 0, ?, ?)`,
      )
      .run(
        id,
        input.name.trim(),
        input.datasetId,
        input.cronExpression.trim(),
        enabled ? 1 : 0,
        input.recipeId ?? null,
        nextRunAt,
        nowIso,
        nowIso,
      );
    return this.getSchedule(id)!;
  }

  public updateSchedule(
    id: string,
    patch: {
      name?: string;
      cronExpression?: string;
      enabled?: boolean;
      recipeId?: string | null;
    },
  ): RefreshSchedule | null {
    const existing = this.getSchedule(id);
    if (!existing) return null;
    const nextCron = patch.cronExpression?.trim() || existing.cronExpression;
    parseCronExpression(nextCron);
    const nextEnabled = patch.enabled !== undefined ? patch.enabled : existing.enabled;
    const now = new Date();
    const nextRunAt = nextEnabled ? getNextCronRun(nextCron, now).toISOString() : null;

    this.appDb.db
      .prepare(
        `UPDATE refresh_schedules
         SET name = ?, cron_expression = ?, enabled = ?, recipe_id = ?, next_run_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name?.trim() || existing.name,
        nextCron,
        nextEnabled ? 1 : 0,
        patch.recipeId !== undefined ? patch.recipeId : existing.recipeId,
        nextRunAt,
        now.toISOString(),
        id,
      );
    return this.getSchedule(id);
  }

  public markScheduleRunning(id: string): void {
    this.appDb.db
      .prepare("UPDATE refresh_schedules SET last_status = 'running', updated_at = ? WHERE id = ?")
      .run(new Date().toISOString(), id);
  }

  public recordScheduleRun(input: {
    scheduleId: string;
    cronExpression: string;
    enabled: boolean;
    status: 'success' | 'failed';
    startedAt: string;
    finishedAt: string;
    durationMs: number;
    rowsAfter?: number | null;
    recipeDatasetId?: string | null;
    errorMessage?: string | null;
  }): ScheduleRunLog {
    const runId = `srun_${crypto.randomBytes(6).toString('hex')}`;
    this.appDb.db
      .prepare(
        `INSERT INTO schedule_runs (
          id, schedule_id, status, started_at, finished_at, duration_ms,
          rows_after, recipe_dataset_id, error_message
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        runId,
        input.scheduleId,
        input.status,
        input.startedAt,
        input.finishedAt,
        input.durationMs,
        input.rowsAfter ?? null,
        input.recipeDatasetId ?? null,
        input.errorMessage ?? null,
      );

    const nextRunAt = input.enabled
      ? getNextCronRun(input.cronExpression, new Date(input.finishedAt)).toISOString()
      : null;

    this.appDb.db
      .prepare(
        `UPDATE refresh_schedules
         SET last_run_at = ?, last_status = ?, last_error = ?,
             run_count = run_count + 1, next_run_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        input.finishedAt,
        input.status,
        input.errorMessage ?? null,
        nextRunAt,
        input.finishedAt,
        input.scheduleId,
      );

    const row = this.appDb.db
      .prepare('SELECT * FROM schedule_runs WHERE id = ?')
      .get(runId) as unknown as RawScheduleRunRow;
    return this.mapScheduleRun(row);
  }

  public listScheduleRuns(scheduleId: string, limit = 25): ScheduleRunLog[] {
    const rows = this.appDb.db
      .prepare('SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY started_at DESC LIMIT ?')
      .all(scheduleId, limit) as unknown as RawScheduleRunRow[];
    return rows.map((r) => this.mapScheduleRun(r));
  }

  public deleteSchedule(id: string): boolean {
    const res = this.appDb.db.prepare('DELETE FROM refresh_schedules WHERE id = ?').run(id);
    return Number(res.changes ?? 0) > 0;
  }

  // ---- Alert Rules & Events ----

  public listAlertRules(datasetId?: string): StoredAlertRule[] {
    const sql = datasetId
      ? `SELECT r.*, d.name AS dataset_name
         FROM alert_rules r
         LEFT JOIN datasets d ON d.id = r.dataset_id
         WHERE r.dataset_id = ?
         ORDER BY r.created_at DESC`
      : `SELECT r.*, d.name AS dataset_name
         FROM alert_rules r
         LEFT JOIN datasets d ON d.id = r.dataset_id
         ORDER BY r.created_at DESC`;
    const rows = (
      datasetId ? this.appDb.db.prepare(sql).all(datasetId) : this.appDb.db.prepare(sql).all()
    ) as unknown as RawAlertRuleRow[];
    return rows.map((r) => this.mapAlertRule(r));
  }

  public getAlertRule(id: string): StoredAlertRule | null {
    const row = this.appDb.db
      .prepare(
        `SELECT r.*, d.name AS dataset_name
         FROM alert_rules r
         LEFT JOIN datasets d ON d.id = r.dataset_id
         WHERE r.id = ?`,
      )
      .get(id) as unknown as RawAlertRuleRow | undefined;
    return row ? this.mapAlertRule(row) : null;
  }

  public createAlertRule(input: AlertRuleInput): StoredAlertRule {
    const id = `alr_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    const encryptedChannel = encryptJson(input.channel, this.appDb.dataDir);
    this.appDb.db
      .prepare(
        `INSERT INTO alert_rules (
          id, name, dataset_id, rule_type, enabled, metric_column, aggregation,
          operator, threshold, date_column, date_granularity, baseline_window,
          cooldown_minutes, channel_type, channel_config_encrypted,
          last_evaluated_at, last_triggered_at, last_value, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)`,
      )
      .run(
        id,
        input.name.trim(),
        input.datasetId,
        input.ruleType,
        input.enabled === false ? 0 : 1,
        input.metricColumn ?? null,
        input.aggregation ?? 'sum',
        input.operator ?? 'gt',
        input.threshold ?? 0,
        input.dateColumn ?? null,
        input.dateGranularity ?? 'day',
        input.baselineWindow ?? 3,
        input.cooldownMinutes ?? 60,
        input.channel.type,
        encryptedChannel,
        now,
        now,
      );
    return this.getAlertRule(id)!;
  }

  public updateAlertRule(
    id: string,
    patch: Partial<AlertRuleInput>,
  ): StoredAlertRule | null {
    const existing = this.getAlertRule(id);
    if (!existing) return null;

    let nextChannel: DecryptedAlertChannel = existing.decryptedChannel;
    if (patch.channel) {
      nextChannel = {
        ...existing.decryptedChannel,
        ...patch.channel,
        webhookUrl:
          patch.channel.webhookUrl && patch.channel.webhookUrl.trim()
            ? patch.channel.webhookUrl.trim()
            : existing.decryptedChannel.webhookUrl,
        smtpPassword:
          patch.channel.smtpPassword && patch.channel.smtpPassword.length > 0
            ? patch.channel.smtpPassword
            : existing.decryptedChannel.smtpPassword,
      };
    }

    const now = new Date().toISOString();
    const encryptedChannel = encryptJson(nextChannel, this.appDb.dataDir);
    this.appDb.db
      .prepare(
        `UPDATE alert_rules
         SET name = ?, enabled = ?, metric_column = ?, aggregation = ?,
             operator = ?, threshold = ?, date_column = ?, date_granularity = ?,
             baseline_window = ?, cooldown_minutes = ?, channel_type = ?,
             channel_config_encrypted = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.name?.trim() || existing.name,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        patch.metricColumn !== undefined ? patch.metricColumn : existing.metricColumn,
        patch.aggregation ?? existing.aggregation,
        patch.operator ?? existing.operator,
        patch.threshold ?? existing.threshold,
        patch.dateColumn !== undefined ? patch.dateColumn : existing.dateColumn,
        patch.dateGranularity ?? existing.dateGranularity,
        patch.baselineWindow ?? existing.baselineWindow,
        patch.cooldownMinutes ?? existing.cooldownMinutes,
        nextChannel.type,
        encryptedChannel,
        now,
        id,
      );
    return this.getAlertRule(id);
  }

  public recordAlertEvaluation(
    ruleId: string,
    observedValue: number | null,
    triggered: boolean,
  ): void {
    const now = new Date().toISOString();
    if (triggered) {
      this.appDb.db
        .prepare(
          'UPDATE alert_rules SET last_evaluated_at = ?, last_triggered_at = ?, last_value = ?, updated_at = ? WHERE id = ?',
        )
        .run(now, now, observedValue, now, ruleId);
    } else {
      this.appDb.db
        .prepare(
          'UPDATE alert_rules SET last_evaluated_at = ?, last_value = ?, updated_at = ? WHERE id = ?',
        )
        .run(now, observedValue, now, ruleId);
    }
  }

  public createAlertEvent(input: {
    ruleId: string;
    datasetId: string;
    severity: 'warning' | 'critical';
    status: 'triggered' | 'delivered' | 'delivery_failed' | 'suppressed_cooldown';
    observedValue: number | null;
    thresholdValue: number | null;
    message: string;
    deliveryError?: string | null;
  }): AlertEvent {
    const id = `aev_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    this.appDb.db
      .prepare(
        `INSERT INTO alert_events (
          id, rule_id, dataset_id, severity, status, observed_value,
          threshold_value, message, delivery_error, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.ruleId,
        input.datasetId,
        input.severity,
        input.status,
        input.observedValue,
        input.thresholdValue,
        input.message,
        input.deliveryError ?? null,
        now,
      );
    const row = this.appDb.db
      .prepare(
        `SELECT e.*, r.name AS rule_name
         FROM alert_events e
         LEFT JOIN alert_rules r ON r.id = e.rule_id
         WHERE e.id = ?`,
      )
      .get(id) as unknown as RawAlertEventRow;
    return {
      id: row.id,
      ruleId: row.rule_id,
      ruleName: row.rule_name,
      datasetId: row.dataset_id,
      severity: row.severity,
      status: row.status,
      observedValue:
        row.observed_value !== null && row.observed_value !== undefined
          ? Number(row.observed_value)
          : null,
      thresholdValue:
        row.threshold_value !== null && row.threshold_value !== undefined
          ? Number(row.threshold_value)
          : null,
      message: row.message,
      deliveryError: row.delivery_error,
      createdAt: row.created_at,
    };
  }

  public listAlertEvents(limit = 50, ruleId?: string): AlertEvent[] {
    const sql = ruleId
      ? `SELECT e.*, r.name AS rule_name
         FROM alert_events e
         LEFT JOIN alert_rules r ON r.id = e.rule_id
         WHERE e.rule_id = ?
         ORDER BY e.created_at DESC LIMIT ?`
      : `SELECT e.*, r.name AS rule_name
         FROM alert_events e
         LEFT JOIN alert_rules r ON r.id = e.rule_id
         ORDER BY e.created_at DESC LIMIT ?`;
    const rows = (
      ruleId ? this.appDb.db.prepare(sql).all(ruleId, limit) : this.appDb.db.prepare(sql).all(limit)
    ) as unknown as RawAlertEventRow[];
    return rows.map((row) => ({
      id: row.id,
      ruleId: row.rule_id,
      ruleName: row.rule_name,
      datasetId: row.dataset_id,
      severity: row.severity,
      status: row.status,
      observedValue:
        row.observed_value !== null && row.observed_value !== undefined
          ? Number(row.observed_value)
          : null,
      thresholdValue:
        row.threshold_value !== null && row.threshold_value !== undefined
          ? Number(row.threshold_value)
          : null,
      message: row.message,
      deliveryError: row.delivery_error,
      createdAt: row.created_at,
    }));
  }

  public deleteAlertRule(id: string): boolean {
    const res = this.appDb.db.prepare('DELETE FROM alert_rules WHERE id = ?').run(id);
    return Number(res.changes ?? 0) > 0;
  }
}
