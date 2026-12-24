import crypto from 'node:crypto';
import type {
  AiProviderId,
  AlertChannelConfigInput,
  AlertChannelConfigPublic,
  AlertChannelType,
  BriefingFactItem,
  BriefingSchedule,
  BriefingScheduleInput,
  BriefingSection,
  DashboardBriefing,
} from '@prism/shared';
import { decryptJson, encryptJson, maskApiKey } from '../utils/crypto.js';
import { getNextCronRun, parseCronExpression } from '../utils/cronParser.js';
import type { AppDatabase } from './database.js';
import type { DecryptedAlertChannel } from './automationRepository.js';

interface RawBriefingRow {
  id: string;
  dashboard_id: string;
  dashboard_name?: string;
  title: string;
  executive_summary: string;
  sections_json: string;
  markdown: string;
  facts_json: string;
  provider_used: AiProviderId;
  model_used: string;
  used_fallback: number;
  delivery_status: 'none' | 'delivered' | 'failed';
  delivery_error: string | null;
  created_at: string;
}

interface RawBriefingScheduleRow {
  id: string;
  name: string;
  dashboard_id: string;
  dashboard_name?: string;
  cron_expression: string;
  enabled: number;
  focus_prompt: string | null;
  include_anomalies: number;
  channel_type: AlertChannelType;
  channel_config_encrypted: string;
  next_run_at: string | null;
  last_run_at: string | null;
  last_status: 'success' | 'failed' | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface StoredBriefingSchedule extends BriefingSchedule {
  decryptedChannel: DecryptedAlertChannel;
}

function maskUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const tail = url.length > 10 ? url.slice(-4) : '';
    return `${parsed.origin}/...${tail}`;
  } catch {
    return maskApiKey(url);
  }
}

export class BriefingsRepository {
  constructor(private readonly appDb: AppDatabase) {}

  private mapBriefing(row: RawBriefingRow): DashboardBriefing {
    let sections: BriefingSection[] = [];
    let factsPacket: BriefingFactItem[] = [];
    try {
      sections = JSON.parse(row.sections_json) as BriefingSection[];
    } catch {
      sections = [];
    }
    try {
      factsPacket = JSON.parse(row.facts_json) as BriefingFactItem[];
    } catch {
      factsPacket = [];
    }
    return {
      id: row.id,
      dashboardId: row.dashboard_id,
      dashboardName: row.dashboard_name,
      title: row.title,
      executiveSummary: row.executive_summary,
      sections,
      markdown: row.markdown,
      factsPacket,
      providerUsed: row.provider_used,
      modelUsed: row.model_used,
      usedFallback: Boolean(row.used_fallback),
      deliveryStatus: row.delivery_status || 'none',
      deliveryError: row.delivery_error,
      createdAt: row.created_at,
    };
  }

  private mapChannelPublic(type: AlertChannelType, dec: DecryptedAlertChannel): AlertChannelConfigPublic {
    return {
      type,
      webhookUrlMasked: maskUrl(dec.webhookUrl),
      hasWebhookUrl: Boolean(dec.webhookUrl),
      smtpHost: dec.smtpHost ?? null,
      smtpPort: dec.smtpPort ?? null,
      smtpSecure: Boolean(dec.smtpSecure),
      smtpUser: dec.smtpUser ?? null,
      hasSmtpPassword: Boolean(dec.smtpPassword),
      emailFrom: dec.emailFrom ?? null,
      emailTo: dec.emailTo ?? null,
    };
  }

  private mapSchedule(row: RawBriefingScheduleRow): StoredBriefingSchedule {
    const dec = decryptJson<DecryptedAlertChannel>(row.channel_config_encrypted, this.appDb.dataDir);
    const type = row.channel_type || dec.type || 'webhook_json';
    return {
      id: row.id,
      name: row.name,
      dashboardId: row.dashboard_id,
      dashboardName: row.dashboard_name,
      cronExpression: row.cron_expression,
      enabled: Boolean(row.enabled),
      focusPrompt: row.focus_prompt,
      includeAnomalies: Boolean(row.include_anomalies),
      channel: this.mapChannelPublic(type, dec),
      decryptedChannel: { ...dec, type },
      nextRunAt: row.next_run_at,
      lastRunAt: row.last_run_at,
      lastStatus: row.last_status,
      lastError: row.last_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  public toPublicSchedule(s: StoredBriefingSchedule): BriefingSchedule {
    const { decryptedChannel: _omit, ...pub } = s;
    return pub;
  }

  public createBriefing(input: {
    dashboardId: string;
    title: string;
    executiveSummary: string;
    sections: BriefingSection[];
    markdown: string;
    factsPacket: BriefingFactItem[];
    providerUsed: AiProviderId;
    modelUsed: string;
    usedFallback: boolean;
    deliveryStatus: 'none' | 'delivered' | 'failed';
    deliveryError?: string | null;
  }): DashboardBriefing {
    const id = `brf_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    this.appDb.db
      .prepare(
        `INSERT INTO dashboard_briefings (
          id, dashboard_id, title, executive_summary, sections_json, markdown, facts_json,
          provider_used, model_used, used_fallback, delivery_status, delivery_error, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.dashboardId,
        input.title,
        input.executiveSummary,
        JSON.stringify(input.sections),
        input.markdown,
        JSON.stringify(input.factsPacket),
        input.providerUsed,
        input.modelUsed,
        input.usedFallback ? 1 : 0,
        input.deliveryStatus,
        input.deliveryError ?? null,
        now,
      );
    return this.getBriefing(id)!;
  }

  public getBriefing(id: string): DashboardBriefing | null {
    const row = this.appDb.db
      .prepare(
        `SELECT b.*, d.name AS dashboard_name
         FROM dashboard_briefings b
         LEFT JOIN dashboards d ON d.id = b.dashboard_id
         WHERE b.id = ?`,
      )
      .get(id) as unknown as RawBriefingRow | undefined;
    return row ? this.mapBriefing(row) : null;
  }

  public listByDashboard(dashboardId: string, limit = 20): DashboardBriefing[] {
    const rows = this.appDb.db
      .prepare(
        `SELECT b.*, d.name AS dashboard_name
         FROM dashboard_briefings b
         LEFT JOIN dashboards d ON d.id = b.dashboard_id
         WHERE b.dashboard_id = ?
         ORDER BY b.created_at DESC
         LIMIT ?`,
      )
      .all(dashboardId, limit) as unknown as RawBriefingRow[];
    return rows.map((r) => this.mapBriefing(r));
  }

  public deleteBriefing(id: string): boolean {
    const res = this.appDb.db.prepare('DELETE FROM dashboard_briefings WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  // ---- Scheduled Briefings ----

  public listSchedules(dashboardId?: string): StoredBriefingSchedule[] {
    const rows = (
      dashboardId
        ? this.appDb.db
            .prepare(
              `SELECT s.*, d.name AS dashboard_name
               FROM briefing_schedules s
               LEFT JOIN dashboards d ON d.id = s.dashboard_id
               WHERE s.dashboard_id = ?
               ORDER BY s.created_at DESC`,
            )
            .all(dashboardId)
        : this.appDb.db
            .prepare(
              `SELECT s.*, d.name AS dashboard_name
               FROM briefing_schedules s
               LEFT JOIN dashboards d ON d.id = s.dashboard_id
               ORDER BY s.created_at DESC`,
            )
            .all()
    ) as unknown as RawBriefingScheduleRow[];
    return rows.map((r) => this.mapSchedule(r));
  }

  public getSchedule(id: string): StoredBriefingSchedule | null {
    const row = this.appDb.db
      .prepare(
        `SELECT s.*, d.name AS dashboard_name
         FROM briefing_schedules s
         LEFT JOIN dashboards d ON d.id = s.dashboard_id
         WHERE s.id = ?`,
      )
      .get(id) as unknown as RawBriefingScheduleRow | undefined;
    return row ? this.mapSchedule(row) : null;
  }

  public listDueSchedules(nowIso: string): StoredBriefingSchedule[] {
    const rows = this.appDb.db
      .prepare(
        `SELECT s.*, d.name AS dashboard_name
         FROM briefing_schedules s
         LEFT JOIN dashboards d ON d.id = s.dashboard_id
         WHERE s.enabled = 1 AND s.next_run_at IS NOT NULL AND s.next_run_at <= ?
         ORDER BY s.next_run_at ASC`,
      )
      .all(nowIso) as unknown as RawBriefingScheduleRow[];
    return rows.map((r) => this.mapSchedule(r));
  }

  public createSchedule(input: BriefingScheduleInput): StoredBriefingSchedule {
    parseCronExpression(input.cronExpression);
    const id = `bs_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date();
    const nowIso = now.toISOString();
    const enabled = input.enabled !== false;
    const nextRunAt = enabled ? getNextCronRun(input.cronExpression, now).toISOString() : null;

    const channelToStore: AlertChannelConfigInput = {
      type: input.channel.type,
      webhookUrl: input.channel.webhookUrl?.trim() || null,
      smtpHost: input.channel.smtpHost?.trim() || null,
      smtpPort: input.channel.smtpPort ?? null,
      smtpSecure: Boolean(input.channel.smtpSecure),
      smtpUser: input.channel.smtpUser?.trim() || null,
      smtpPassword: input.channel.smtpPassword || null,
      emailFrom: input.channel.emailFrom?.trim() || null,
      emailTo: input.channel.emailTo?.trim() || null,
    };

    this.appDb.db
      .prepare(
        `INSERT INTO briefing_schedules (
          id, name, dashboard_id, cron_expression, enabled, focus_prompt, include_anomalies,
          channel_type, channel_config_encrypted, next_run_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name.trim(),
        input.dashboardId,
        input.cronExpression.trim(),
        enabled ? 1 : 0,
        input.focusPrompt?.trim() || null,
        input.includeAnomalies === false ? 0 : 1,
        channelToStore.type,
        encryptJson(channelToStore, this.appDb.dataDir),
        nextRunAt,
        nowIso,
        nowIso,
      );

    return this.getSchedule(id)!;
  }

  public recordScheduleRun(
    id: string,
    cronExpression: string,
    enabled: boolean,
    status: 'success' | 'failed',
    errorMessage?: string | null,
  ): void {
    const now = new Date();
    const nowIso = now.toISOString();
    const nextRunAt = enabled ? getNextCronRun(cronExpression, now).toISOString() : null;
    this.appDb.db
      .prepare(
        `UPDATE briefing_schedules
         SET last_run_at = ?, last_status = ?, last_error = ?, next_run_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(nowIso, status, errorMessage ?? null, nextRunAt, nowIso, id);
  }

  public deleteSchedule(id: string): boolean {
    const res = this.appDb.db.prepare('DELETE FROM briefing_schedules WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }
}
