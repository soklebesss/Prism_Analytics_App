import type {
  AlertConditionOp,
  AlertEvaluationResult,
  AlertEvent,
} from '@prism/shared';
import type { AppDatabase } from '../db/database.js';
import type { AutomationRepository, StoredAlertRule } from '../db/automationRepository.js';
import type { CurationRepository } from '../db/curationRepository.js';
import type { AnalyticsRepository } from '../db/repository.js';
import { sendSmtpEmail, type SmtpSendFn } from '../utils/smtpSender.js';
import { assertSafeOutboundUrl } from '../utils/ssrfGuard.js';
import { executeChartQueryAsync } from './queryEngine.js';

export type WebhookFetchLike = (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response>;

function compareValue(val: number, op: AlertConditionOp, threshold: number): boolean {
  switch (op) {
    case 'gt':
      return val > threshold;
    case 'gte':
      return val >= threshold;
    case 'lt':
      return val < threshold;
    case 'lte':
      return val <= threshold;
    case 'eq':
      return val === threshold;
    case 'neq':
      return val !== threshold;
  }
}

function opSymbol(op: AlertConditionOp): string {
  switch (op) {
    case 'gt':
      return '>';
    case 'gte':
      return '>=';
    case 'lt':
      return '<';
    case 'lte':
      return '<=';
    case 'eq':
      return '=';
    case 'neq':
      return '!=';
  }
}

export class AlertService {
  private readonly webhookFetch: WebhookFetchLike;
  private readonly emailSender: SmtpSendFn;

  constructor(
    private readonly appDb: AppDatabase,
    private readonly repo: AnalyticsRepository,
    private readonly autoRepo: AutomationRepository,
    private readonly curationRepo: CurationRepository,
    deps: { webhookFetch?: WebhookFetchLike; emailSender?: SmtpSendFn } = {},
  ) {
    this.webhookFetch = deps.webhookFetch ?? ((u, init) => fetch(u, init));
    this.emailSender = deps.emailSender ?? sendSmtpEmail;
  }

  private async deliverNotification(
    rule: StoredAlertRule,
    message: string,
    observedValue: number | null,
  ): Promise<{ delivered: boolean; error: string | null }> {
    const ch = rule.decryptedChannel;
    try {
      if (ch.type === 'smtp_email') {
        if (!ch.smtpHost || !ch.emailFrom || !ch.emailTo) {
          return { delivered: false, error: 'SMTP host, from, and to addresses are required.' };
        }
        await this.emailSender({
          host: ch.smtpHost,
          port: ch.smtpPort ?? 587,
          secure: ch.smtpSecure,
          user: ch.smtpUser,
          password: ch.smtpPassword,
          from: ch.emailFrom,
          to: ch.emailTo,
          subject: `[Prism Alert] ${rule.name}`,
          text: `${message}\n\nDataset: ${rule.datasetName ?? rule.datasetId}\nRule: ${rule.name}\nTimestamp: ${new Date().toISOString()}`,
        });
        return { delivered: true, error: null };
      }

      if (!ch.webhookUrl) {
        return { delivered: false, error: 'Webhook URL is not configured on this alert rule.' };
      }

      await assertSafeOutboundUrl(ch.webhookUrl);

      let body: Record<string, unknown>;
      if (ch.type === 'webhook_slack') {
        body = { text: `*Prism Analytics Alert — ${rule.name}*\n${message}` };
      } else if (ch.type === 'webhook_discord') {
        body = { content: `**Prism Analytics Alert — ${rule.name}**\n${message}` };
      } else {
        body = {
          event: 'prism.alert.triggered',
          ruleId: rule.id,
          ruleName: rule.name,
          ruleType: rule.ruleType,
          datasetId: rule.datasetId,
          datasetName: rule.datasetName ?? null,
          observedValue,
          threshold: rule.threshold,
          operator: rule.operator,
          message,
          timestamp: new Date().toISOString(),
        };
      }

      const resp = await this.webhookFetch(ch.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });

      if (!resp.ok) {
        return {
          delivered: false,
          error: `Webhook endpoint returned HTTP ${resp.status}.`,
        };
      }
      return { delivered: true, error: null };
    } catch (err) {
      return {
        delivered: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public async evaluateRule(
    ruleId: string,
    opts: { force?: boolean; driftError?: string } = {},
  ): Promise<AlertEvaluationResult> {
    const rule = this.autoRepo.getAlertRule(ruleId);
    if (!rule) {
      throw new Error('Alert rule not found.');
    }

    const stored = this.repo.getStoredDataset(rule.datasetId);
    if (!stored) {
      throw new Error('Target dataset not found.');
    }

    let triggered = false;
    let observedValue: number | null = null;
    let message = '';
    let severity: 'warning' | 'critical' = 'warning';

    if (rule.ruleType === 'kpi_threshold') {
      const res = await executeChartQueryAsync(this.appDb, stored, {
        config: {
          chartType: 'kpi',
          title: rule.name,
          yColumn: rule.metricColumn ?? undefined,
          aggregation: rule.aggregation,
        },
      });
      observedValue = res.kpi?.value ?? null;
      if (observedValue !== null && Number.isFinite(observedValue)) {
        triggered = compareValue(observedValue, rule.operator, rule.threshold);
        if (triggered) {
          message = `${rule.aggregation.toUpperCase()}(${rule.metricColumn ?? 'rows'}) on "${stored.name}" is ${observedValue.toLocaleString()} (${opSymbol(rule.operator)} threshold ${rule.threshold.toLocaleString()}).`;
          severity = 'critical';
        }
      }
    } else if (rule.ruleType === 'rolling_pct_change') {
      const dateCol =
        rule.dateColumn ?? stored.columns.find((c) => c.type === 'date')?.name ?? undefined;
      if (!dateCol) {
        throw new Error(`Rolling % change rule requires a date column on "${stored.name}".`);
      }
      const res = await executeChartQueryAsync(this.appDb, stored, {
        config: {
          chartType: 'kpi',
          title: rule.name,
          yColumn: rule.metricColumn ?? undefined,
          aggregation: rule.aggregation,
          kpiSparklineDateColumn: dateCol,
          dateGranularity: rule.dateGranularity,
        },
      });
      const spark = res.kpi?.sparkline ?? [];
      if (spark.length >= 2) {
        const latest = spark[spark.length - 1]!.y;
        const win = Math.max(1, Math.min(30, rule.baselineWindow));
        const priorSlice = spark.slice(Math.max(0, spark.length - 1 - win), spark.length - 1);
        const baseline =
          priorSlice.reduce((sum, pt) => sum + pt.y, 0) / Math.max(1, priorSlice.length);
        if (baseline !== 0) {
          observedValue = Number((((latest - baseline) / Math.abs(baseline)) * 100).toFixed(2));
          triggered = compareValue(observedValue, rule.operator, rule.threshold);
          if (triggered) {
            message = `Rolling ${win}-period change for ${rule.metricColumn ?? 'rows'} on "${stored.name}" is ${observedValue > 0 ? '+' : ''}${observedValue}% (${opSymbol(rule.operator)} ${rule.threshold}%). Latest=${latest.toLocaleString()}, Baseline=${baseline.toFixed(2)}.`;
            severity = Math.abs(observedValue) >= 25 ? 'critical' : 'warning';
          }
        }
      }
    } else if (rule.ruleType === 'schema_drift') {
      if (opts.driftError) {
        triggered = true;
        observedValue = 1;
        message = `Schema drift / curation failure detected on "${stored.name}": ${opts.driftError}`;
        severity = 'critical';
      } else {
        const latestAudit = this.curationRepo.getLatestAuditForDataset(stored.id);
        if (latestAudit && latestAudit.status === 'failed') {
          triggered = true;
          observedValue = 1;
          message = `Schema drift / curation verification failed on "${stored.name}": ${latestAudit.error_summary ?? 'Pandera/verification failure'}`;
          severity = 'critical';
        } else {
          observedValue = 0;
        }
      }
    }

    if (!triggered) {
      this.autoRepo.recordAlertEvaluation(rule.id, observedValue, false);
      const updated = this.autoRepo.getAlertRule(rule.id)!;
      return {
        rule: this.autoRepo.toPublicAlertRule(updated),
        triggered: false,
        observedValue,
        event: null,
      };
    }

    // Cooldown deduplication
    const cooldownMs = Math.max(0, rule.cooldownMinutes) * 60_000;
    const inCooldown =
      !opts.force &&
      cooldownMs > 0 &&
      rule.lastTriggeredAt !== null &&
      Date.now() - new Date(rule.lastTriggeredAt).getTime() < cooldownMs;

    let event: AlertEvent;
    if (inCooldown) {
      this.autoRepo.recordAlertEvaluation(rule.id, observedValue, false);
      event = this.autoRepo.createAlertEvent({
        ruleId: rule.id,
        datasetId: rule.datasetId,
        severity,
        status: 'suppressed_cooldown',
        observedValue,
        thresholdValue: rule.ruleType === 'schema_drift' ? null : rule.threshold,
        message: `[Suppressed by ${rule.cooldownMinutes}m cooldown] ${message}`,
      });
    } else {
      this.autoRepo.recordAlertEvaluation(rule.id, observedValue, true);
      const delivery = await this.deliverNotification(rule, message, observedValue);
      event = this.autoRepo.createAlertEvent({
        ruleId: rule.id,
        datasetId: rule.datasetId,
        severity,
        status: delivery.delivered ? 'delivered' : 'delivery_failed',
        observedValue,
        thresholdValue: rule.ruleType === 'schema_drift' ? null : rule.threshold,
        message,
        deliveryError: delivery.error,
      });
    }

    const updated = this.autoRepo.getAlertRule(rule.id)!;
    return {
      rule: this.autoRepo.toPublicAlertRule(updated),
      triggered: true,
      observedValue,
      event,
    };
  }

  public async evaluateDatasetAlerts(
    datasetId: string,
    opts: { driftError?: string } = {},
  ): Promise<AlertEvaluationResult[]> {
    const rules = this.autoRepo
      .listAlertRules(datasetId)
      .filter((r) => r.enabled && (opts.driftError ? r.ruleType === 'schema_drift' : true));
    const results: AlertEvaluationResult[] = [];
    for (const rule of rules) {
      try {
        results.push(await this.evaluateRule(rule.id, opts));
      } catch {
        // Keep evaluating sibling rules cleanly
      }
    }
    return results;
  }
}
