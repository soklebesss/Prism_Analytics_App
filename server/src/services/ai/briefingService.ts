import crypto from 'node:crypto';
import type {
  AlertChannelConfigInput,
  BriefingFactItem,
  BriefingSection,
  ChartQueryResult,
  DashboardBriefing,
  GenerateBriefingRequest,
} from '@prism/shared';
import type { AiSettingsRepository } from '../../db/aiSettingsRepository.js';
import type { AiUsageRepository } from '../../db/aiUsageRepository.js';
import type { BriefingsRepository } from '../../db/briefingsRepository.js';
import type { AppDatabase } from '../../db/database.js';
import type { AnalyticsRepository } from '../../db/repository.js';
import { sendSmtpEmail, type SmtpSendFn } from '../../utils/smtpSender.js';
import { assertSafeOutboundUrl } from '../../utils/ssrfGuard.js';
import type { WebhookFetchLike } from '../alertService.js';
import type { AnalyticsStatsService } from '../analyticsStatsService.js';
import { executeChartQueryAsync, QueryValidationError } from '../queryEngine.js';
import type { LlmClient, LlmRuntimeConfig } from './llmClient.js';

interface LlmBriefingDraft {
  title?: string;
  executiveSummary?: string;
  sections?: Array<{
    heading?: string;
    bullets?: string[];
    citedWidgetIds?: string[];
  }>;
}

function extractBriefingJson(raw: string): LlmBriefingDraft {
  const trimmed = raw.trim();
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fence?.[1] ?? trimmed).trim();
  try {
    return JSON.parse(candidate) as LlmBriefingDraft;
  } catch {
    const first = candidate.indexOf('{');
    const last = candidate.lastIndexOf('}');
    if (first >= 0 && last > first) {
      return JSON.parse(candidate.slice(first, last + 1)) as LlmBriefingDraft;
    }
    throw new Error('Executive briefing LLM output was not valid JSON.');
  }
}

function extractWidgetFact(
  widgetId: string,
  widgetTitle: string,
  datasetId: string,
  datasetName: string,
  res: ChartQueryResult,
): BriefingFactItem {
  const fact: BriefingFactItem = {
    widgetId,
    widgetTitle,
    datasetId,
    datasetName,
    chartType: res.chartType,
    filteredRowCount: res.filteredRowCount,
  };

  if (res.chartType === 'kpi' && res.kpi) {
    fact.kpiValue = res.kpi.value;
    if (res.kpi.comparison) {
      fact.comparisonDelta = res.kpi.comparison.delta;
      fact.comparisonDeltaPct = res.kpi.comparison.deltaPct;
      fact.comparisonPeriodLabel = `${res.kpi.comparison.previousPeriod} → ${res.kpi.comparison.currentPeriod}`;
    }
    return fact;
  }

  if (res.pieData && res.pieData.length > 0) {
    fact.topItems = res.pieData.slice(0, 5).map((p) => ({ label: p.name, value: p.value }));
    return fact;
  }

  if (res.funnelSteps && res.funnelSteps.length > 0) {
    fact.topItems = res.funnelSteps.slice(0, 6).map((s) => ({
      label: `${s.stage} (${s.conversionFromFirstPct}%)`,
      value: s.value,
    }));
    return fact;
  }

  if (res.categories && res.categories.length > 0 && res.series && res.series.length > 0) {
    const vals = res.series[0]!.values;
    const paired = res.categories
      .map((c, idx) => ({ label: c, value: vals[idx] }))
      .filter((p): p is { label: string; value: number } => typeof p.value === 'number' && Number.isFinite(p.value));

    if (paired.length > 0) {
      if (res.chartType === 'line' || res.chartType === 'area' || res.chartType === 'stacked_area') {
        const first = paired[0]!;
        const last = paired[paired.length - 1]!;
        fact.trendStart = { period: first.label, value: first.value };
        fact.trendEnd = { period: last.label, value: last.value };
        if (Math.abs(first.value) > 1e-9) {
          fact.trendDeltaPct = Number((((last.value - first.value) / Math.abs(first.value)) * 100).toFixed(2));
        }
      }
      fact.topItems = [...paired].sort((a, b) => b.value - a.value).slice(0, 5);
    }
  }

  return fact;
}

function renderBriefingMarkdown(
  title: string,
  dashboardName: string,
  executiveSummary: string,
  sections: BriefingSection[],
  factsPacket: BriefingFactItem[],
  generatedAt: string,
): string {
  const lines: string[] = [
    `# ${title}`,
    `*Dashboard: ${dashboardName} · Generated ${generatedAt}*`,
    '',
    '## Executive Summary',
    executiveSummary,
    '',
  ];

  for (const sec of sections) {
    lines.push(`## ${sec.heading}`);
    for (const bullet of sec.bullets) {
      lines.push(`- ${bullet}`);
    }
    lines.push('');
  }

  lines.push('## Verified Metrics Appendix (Deterministic Facts)');
  lines.push('| Widget | Type | Key Verified Values | Anomalies |');
  lines.push('| --- | --- | --- | --- |');
  for (const f of factsPacket) {
    let valSummary = `${f.filteredRowCount.toLocaleString()} rows`;
    if (f.kpiValue !== undefined && f.kpiValue !== null) {
      valSummary = `KPI: ${f.kpiValue.toLocaleString()}`;
      if (f.comparisonDeltaPct !== undefined && f.comparisonDeltaPct !== null) {
        valSummary += ` (${f.comparisonDeltaPct >= 0 ? '+' : ''}${f.comparisonDeltaPct}%)`;
      }
    } else if (f.trendStart && f.trendEnd) {
      valSummary = `${f.trendStart.period}: ${f.trendStart.value.toLocaleString()} → ${f.trendEnd.period}: ${f.trendEnd.value.toLocaleString()}`;
      if (f.trendDeltaPct !== undefined && f.trendDeltaPct !== null) {
        valSummary += ` (${f.trendDeltaPct >= 0 ? '+' : ''}${f.trendDeltaPct}%)`;
      }
    } else if (f.topItems && f.topItems.length > 0) {
      valSummary = f.topItems
        .slice(0, 3)
        .map((t) => `${t.label}: ${t.value.toLocaleString()}`)
        .join('; ');
    }
    const anomStr = f.anomalyCount ? `${f.anomalyCount} flagged` : 'None';
    lines.push(`| ${f.widgetTitle} (\`${f.widgetId}\`) | ${f.chartType} | ${valSummary} | ${anomStr} |`);
  }

  return lines.join('\n');
}

export class BriefingService {
  private readonly webhookFetch: WebhookFetchLike;
  private readonly emailSender: SmtpSendFn;

  constructor(
    private readonly appDb: AppDatabase,
    private readonly repo: AnalyticsRepository,
    private readonly aiSettingsRepo: AiSettingsRepository,
    private readonly aiUsageRepo: AiUsageRepository,
    private readonly briefingsRepo: BriefingsRepository,
    private readonly statsService: AnalyticsStatsService,
    private readonly llmClient: LlmClient,
    deps: { webhookFetch?: WebhookFetchLike; emailSender?: SmtpSendFn } = {},
  ) {
    this.webhookFetch = deps.webhookFetch ?? ((u, init) => fetch(u, init));
    this.emailSender = deps.emailSender ?? sendSmtpEmail;
  }

  private async deliverBriefing(
    channel: AlertChannelConfigInput,
    briefingTitle: string,
    executiveSummary: string,
    markdown: string,
  ): Promise<{ status: 'delivered' | 'failed'; error: string | null }> {
    try {
      if (channel.type === 'smtp_email') {
        if (!channel.smtpHost || !channel.emailFrom || !channel.emailTo) {
          return { status: 'failed', error: 'SMTP host, from, and to addresses are required.' };
        }
        await this.emailSender({
          host: channel.smtpHost,
          port: channel.smtpPort ?? 587,
          secure: Boolean(channel.smtpSecure),
          user: channel.smtpUser ?? undefined,
          password: channel.smtpPassword ?? undefined,
          from: channel.emailFrom,
          to: channel.emailTo,
          subject: `[Prism Executive Briefing] ${briefingTitle}`,
          text: markdown,
        });
        return { status: 'delivered', error: null };
      }

      if (!channel.webhookUrl) {
        return { status: 'failed', error: 'Webhook URL is required for webhook delivery.' };
      }
      await assertSafeOutboundUrl(channel.webhookUrl);

      let payload: Record<string, unknown>;
      if (channel.type === 'webhook_slack') {
        payload = { text: `*${briefingTitle}*\n${executiveSummary}\n\n${markdown.slice(0, 2600)}` };
      } else if (channel.type === 'webhook_discord') {
        payload = { content: `**${briefingTitle}**\n${executiveSummary}`.slice(0, 1900) };
      } else {
        payload = {
          event: 'prism.executive_briefing',
          title: briefingTitle,
          executiveSummary,
          markdown,
          generatedAt: new Date().toISOString(),
        };
      }

      const res = await this.webhookFetch(channel.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        return { status: 'failed', error: `Webhook returned HTTP ${res.status}` };
      }
      return { status: 'delivered', error: null };
    } catch (err) {
      return { status: 'failed', error: err instanceof Error ? err.message : String(err) };
    }
  }

  public async generateForDashboard(
    dashboardId: string,
    req: GenerateBriefingRequest = {},
  ): Promise<DashboardBriefing> {
    const dashboard = this.repo.getDashboardDetail(dashboardId);
    if (!dashboard) {
      throw new QueryValidationError('Dashboard not found.');
    }
    if (dashboard.widgets.length === 0) {
      throw new QueryValidationError(
        'Cannot generate an Executive Briefing for an empty dashboard. Add at least one widget first.',
      );
    }

    // Build default What-If parameter map if dashboard defines scenario parameters
    const defaultParams: Record<string, number> = {};
    for (const p of dashboard.parameters ?? []) {
      defaultParams[p.name] = p.defaultValue;
    }

    // 1. Deterministically compute every widget + Phase 8 anomalies (zero LLM guesswork!)
    const factsPacket: BriefingFactItem[] = [];
    const includeAnomalies = req.includeAnomalies !== false;

    for (const widget of dashboard.widgets) {
      const storedDs = this.repo.getStoredDataset(widget.datasetId);
      if (!storedDs) continue;
      try {
        const qRes = await executeChartQueryAsync(this.appDb, storedDs, {
          config: widget.chartConfig,
          parameters: Object.keys(defaultParams).length > 0 ? defaultParams : undefined,
        });
        const fact = extractWidgetFact(
          widget.id,
          widget.title,
          storedDs.id,
          storedDs.name,
          qRes,
        );

        // Attach Phase 8 deterministic anomalies on date-axis widgets
        if (includeAnomalies) {
          const dateColName =
            widget.chartConfig.kpiSparklineDateColumn ||
            (widget.chartConfig.xColumn &&
            storedDs.columns.find((c) => c.name === widget.chartConfig.xColumn)?.type === 'date'
              ? widget.chartConfig.xColumn
              : undefined);
          if (dateColName) {
            try {
              const anRes = await this.statsService.anomalies(storedDs, {
                dateColumn: dateColName,
                valueColumn: widget.chartConfig.yColumn,
                aggregation: widget.chartConfig.aggregation,
                dateGranularity: widget.chartConfig.dateGranularity,
                filters: widget.chartConfig.filters,
              });
              fact.anomalyCount = anRes.anomalyCount;
              if (anRes.anomalies.length > 0) {
                fact.notableAnomalies = anRes.anomalies.slice(0, 3).map((a) => ({
                  period: a.period,
                  value: a.value,
                  direction: a.direction === 'drop' ? 'drop' : 'spike',
                  zScore: a.zScore,
                }));
              }
            } catch {
              // Non-fatal if too few points for anomaly detection
            }
          }
        }

        factsPacket.push(fact);
      } catch {
        // Skip broken widgets cleanly so the rest of the dashboard still briefs
      }
    }

    if (factsPacket.length === 0) {
      throw new QueryValidationError('No dashboard widgets produced verifiable metrics.');
    }

    // 2. Synthesize structured executive memo strictly grounded in factsPacket
    const resolved = this.aiSettingsRepo.getResolvedSettings();
    const primary: LlmRuntimeConfig = {
      mode: resolved.mode,
      provider: resolved.provider,
      model: resolved.model,
      base_url: resolved.base_url,
      api_key: resolved.api_key,
    };
    const fallback: LlmRuntimeConfig | null = resolved.fallback
      ? {
          mode: resolved.fallback.mode,
          provider: resolved.fallback.provider,
          model: resolved.fallback.model,
          base_url: resolved.fallback.base_url,
          api_key: resolved.fallback.api_key,
        }
      : null;

    const systemPrompt = [
      'You are an Executive BI Analyst writing a zero-hallucination executive briefing.',
      'STRICT RULES:',
      '1. Use ONLY the verified numbers present in the provided `factsPacket`. NEVER invent, extrapolate, or alter any number.',
      '2. Every bullet MUST include an inline citation referencing the exact widget title and ID, e.g. `[Total Revenue (wgt_123)]`.',
      '3. Highlight KPI performance, key movers, trend changes, and any flagged anomalies.',
      '4. Return a single strict JSON object with shape:',
      '   {"title": string, "executiveSummary": string, "sections": [{"heading": string, "bullets": string[], "citedWidgetIds": string[]}]}',
    ].join('\n');

    const userPrompt = [
      `Dashboard Name: ${dashboard.name}`,
      req.focusPrompt ? `Executive Focus Request: ${req.focusPrompt}` : '',
      '',
      'Verified Facts Packet (deterministic query results & anomaly scans — no raw rows):',
      JSON.stringify(factsPacket, null, 2),
      '',
      'Return ONLY the JSON object.',
    ]
      .filter(Boolean)
      .join('\n');

    const jobId = `brf_${crypto.randomBytes(6).toString('hex')}`;
    const llmRes = await this.llmClient.completeWithFallback(
      primary,
      fallback,
      {
        systemPrompt,
        userPrompt,
        temperature: 0,
        jsonMode: true,
        maxTokens: 2400,
      },
      {
        usageRepo: this.aiUsageRepo,
        jobId,
        operation: 'executive_briefing',
        maxTokensPerJob: resolved.max_tokens_per_job,
      },
    );

    const draft = extractBriefingJson(llmRes.content);
    const validWidgetIds = new Set(factsPacket.map((f) => f.widgetId));

    const title = draft.title?.trim() || `${dashboard.name} — Executive Briefing`;
    const executiveSummary =
      draft.executiveSummary?.trim() ||
      `Summary across ${factsPacket.length} verified dashboard widgets.`;
    const sections: BriefingSection[] = (draft.sections ?? [])
      .filter((s) => s && typeof s.heading === 'string' && Array.isArray(s.bullets) && s.bullets.length > 0)
      .map((s) => ({
        heading: s.heading!.trim(),
        bullets: s.bullets!.map((b) => String(b).trim()).filter(Boolean),
        citedWidgetIds: (s.citedWidgetIds ?? []).filter((id) => validWidgetIds.has(id)),
      }));

    const generatedAt = new Date().toISOString();
    const markdown = renderBriefingMarkdown(
      title,
      dashboard.name,
      executiveSummary,
      sections,
      factsPacket,
      generatedAt,
    );

    // 3. Optional immediate delivery
    let deliveryStatus: 'none' | 'delivered' | 'failed' = 'none';
    let deliveryError: string | null = null;
    if (req.deliverToChannel) {
      const deliv = await this.deliverBriefing(
        req.deliverToChannel,
        title,
        executiveSummary,
        markdown,
      );
      deliveryStatus = deliv.status;
      deliveryError = deliv.error;
    }

    return this.briefingsRepo.createBriefing({
      dashboardId: dashboard.id,
      title,
      executiveSummary,
      sections,
      markdown,
      factsPacket,
      providerUsed: llmRes.provider,
      modelUsed: llmRes.model,
      usedFallback: Boolean(llmRes.usedFallback),
      deliveryStatus,
      deliveryError,
    });
  }

  public async runScheduleNow(scheduleId: string): Promise<DashboardBriefing> {
    const sched = this.briefingsRepo.getSchedule(scheduleId);
    if (!sched) {
      throw new QueryValidationError('Briefing schedule not found.');
    }
    try {
      const briefing = await this.generateForDashboard(sched.dashboardId, {
        focusPrompt: sched.focusPrompt ?? undefined,
        includeAnomalies: sched.includeAnomalies,
        deliverToChannel: sched.decryptedChannel,
      });
      const ok = briefing.deliveryStatus !== 'failed';
      this.briefingsRepo.recordScheduleRun(
        sched.id,
        sched.cronExpression,
        sched.enabled,
        ok ? 'success' : 'failed',
        briefing.deliveryError,
      );
      return briefing;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.briefingsRepo.recordScheduleRun(
        sched.id,
        sched.cronExpression,
        sched.enabled,
        'failed',
        msg,
      );
      throw err;
    }
  }

  public async runDueSchedules(now: Date = new Date()): Promise<number> {
    const due = this.briefingsRepo.listDueSchedules(now.toISOString());
    for (const s of due) {
      try {
        await this.runScheduleNow(s.id);
      } catch {
        // Error already persisted on schedule row
      }
    }
    return due.length;
  }
}
