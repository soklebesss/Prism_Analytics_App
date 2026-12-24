import crypto from 'node:crypto';
import type { AiProviderId, AiUsageLogEntry, AiUsageSummary } from '@prism/shared';
import type { AppDatabase } from './database.js';

interface RawUsageRow {
  id: string;
  job_id: string | null;
  operation: string;
  provider: AiProviderId;
  model: string;
  used_fallback: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  estimated_cost_usd: number;
  latency_ms: number;
  status: 'success' | 'failed';
  error_summary: string | null;
  created_at: string;
}

/**
 * Approximate USD pricing per 1M tokens (input / output).
 * Local providers always cost $0.
 */
export function estimateTokenCostUsd(
  provider: AiProviderId,
  model: string,
  promptTokens: number,
  completionTokens: number,
): number {
  if (provider === 'ollama' || provider === 'lmstudio') return 0;
  const lower = model.toLowerCase();

  let inputPerMillion = 1.0;
  let outputPerMillion = 4.0;

  if (provider === 'gemini') {
    if (lower.includes('hydrogen') || lower.includes('flash-lite')) {
      inputPerMillion = 0.15;
      outputPerMillion = 0.6;
    } else if (lower.includes('helium') || lower.includes('flash')) {
      inputPerMillion = 0.35;
      outputPerMillion = 1.4;
    } else if (lower.includes('carbon')) {
      inputPerMillion = 1.25;
      outputPerMillion = 5.0;
    } else {
      // neon / pro flagship
      inputPerMillion = 2.5;
      outputPerMillion = 10.0;
    }
  } else if (provider === 'anthropic') {
    if (lower.includes('haiku')) {
      inputPerMillion = 0.8;
      outputPerMillion = 4.0;
    } else if (lower.includes('opus')) {
      inputPerMillion = 15.0;
      outputPerMillion = 75.0;
    } else {
      inputPerMillion = 3.0;
      outputPerMillion = 15.0;
    }
  } else if (provider === 'openai') {
    if (lower.includes('luna') || lower.includes('mini')) {
      inputPerMillion = 0.4;
      outputPerMillion = 1.6;
    } else if (lower.includes('astra')) {
      inputPerMillion = 5.0;
      outputPerMillion = 20.0;
    } else {
      inputPerMillion = 2.0;
      outputPerMillion = 8.0;
    }
  }

  const cost =
    (Math.max(0, promptTokens) * inputPerMillion +
      Math.max(0, completionTokens) * outputPerMillion) /
    1_000_000;
  return Number(cost.toFixed(6));
}

export interface RecordAiUsageInput {
  jobId?: string | null;
  operation: string;
  provider: AiProviderId;
  model: string;
  usedFallback?: boolean;
  promptTokens: number;
  completionTokens: number;
  latencyMs: number;
  status: 'success' | 'failed';
  errorSummary?: string | null;
}

export class AiUsageRepository {
  constructor(private readonly appDb: AppDatabase) {}

  public record(input: RecordAiUsageInput): AiUsageLogEntry {
    const id = `aiu_${crypto.randomBytes(6).toString('hex')}`;
    const promptTokens = Math.max(0, Math.round(input.promptTokens));
    const completionTokens = Math.max(0, Math.round(input.completionTokens));
    const totalTokens = promptTokens + completionTokens;
    const cost = estimateTokenCostUsd(input.provider, input.model, promptTokens, completionTokens);
    const createdAt = new Date().toISOString();

    this.appDb.db
      .prepare(
        `INSERT INTO ai_usage_logs (
          id, job_id, operation, provider, model, used_fallback,
          prompt_tokens, completion_tokens, total_tokens, estimated_cost_usd,
          latency_ms, status, error_summary, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.jobId ?? null,
        input.operation,
        input.provider,
        input.model,
        input.usedFallback ? 1 : 0,
        promptTokens,
        completionTokens,
        totalTokens,
        cost,
        Math.max(0, Math.round(input.latencyMs)),
        input.status,
        input.errorSummary ? input.errorSummary.slice(0, 400) : null,
        createdAt,
      );

    return {
      id,
      job_id: input.jobId ?? null,
      operation: input.operation,
      provider: input.provider,
      model: input.model,
      used_fallback: Boolean(input.usedFallback),
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: totalTokens,
      estimated_cost_usd: cost,
      latency_ms: Math.max(0, Math.round(input.latencyMs)),
      status: input.status,
      error_summary: input.errorSummary ? input.errorSummary.slice(0, 400) : null,
      created_at: createdAt,
    };
  }

  public getJobTotalTokens(jobId: string): number {
    const row = this.appDb.db
      .prepare('SELECT COALESCE(SUM(total_tokens), 0) AS total FROM ai_usage_logs WHERE job_id = ?')
      .get(jobId) as { total: number } | undefined;
    return Number(row?.total ?? 0);
  }

  public getSummary(limit = 50): AiUsageSummary {
    const agg = this.appDb.db
      .prepare(
        `SELECT
          COUNT(*) AS total_calls,
          COALESCE(SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END), 0) AS success_calls,
          COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed_calls,
          COALESCE(SUM(used_fallback), 0) AS fallback_calls,
          COALESCE(SUM(prompt_tokens), 0) AS total_prompt_tokens,
          COALESCE(SUM(completion_tokens), 0) AS total_completion_tokens,
          COALESCE(SUM(total_tokens), 0) AS total_tokens,
          COALESCE(SUM(estimated_cost_usd), 0) AS total_estimated_cost_usd,
          COALESCE(AVG(latency_ms), 0) AS avg_latency_ms
         FROM ai_usage_logs`,
      )
      .get() as Record<string, number>;

    const byProviderRows = this.appDb.db
      .prepare(
        `SELECT
          provider,
          COUNT(*) AS calls,
          COALESCE(SUM(total_tokens), 0) AS total_tokens,
          COALESCE(SUM(estimated_cost_usd), 0) AS estimated_cost_usd
         FROM ai_usage_logs
         GROUP BY provider
         ORDER BY calls DESC`,
      )
      .all() as Array<{
      provider: AiProviderId;
      calls: number;
      total_tokens: number;
      estimated_cost_usd: number;
    }>;

    const recentRows = this.appDb.db
      .prepare('SELECT * FROM ai_usage_logs ORDER BY created_at DESC LIMIT ?')
      .all(Math.max(1, Math.min(200, limit))) as unknown as RawUsageRow[];

    return {
      total_calls: Number(agg.total_calls ?? 0),
      success_calls: Number(agg.success_calls ?? 0),
      failed_calls: Number(agg.failed_calls ?? 0),
      fallback_calls: Number(agg.fallback_calls ?? 0),
      total_prompt_tokens: Number(agg.total_prompt_tokens ?? 0),
      total_completion_tokens: Number(agg.total_completion_tokens ?? 0),
      total_tokens: Number(agg.total_tokens ?? 0),
      total_estimated_cost_usd: Number(Number(agg.total_estimated_cost_usd ?? 0).toFixed(6)),
      avg_latency_ms: Math.round(Number(agg.avg_latency_ms ?? 0)),
      by_provider: byProviderRows.map((r) => ({
        provider: r.provider,
        calls: Number(r.calls),
        total_tokens: Number(r.total_tokens),
        estimated_cost_usd: Number(Number(r.estimated_cost_usd).toFixed(6)),
      })),
      recent: recentRows.map((r) => ({
        id: r.id,
        job_id: r.job_id,
        operation: r.operation,
        provider: r.provider,
        model: r.model,
        used_fallback: Boolean(r.used_fallback),
        prompt_tokens: Number(r.prompt_tokens),
        completion_tokens: Number(r.completion_tokens),
        total_tokens: Number(r.total_tokens),
        estimated_cost_usd: Number(r.estimated_cost_usd),
        latency_ms: Number(r.latency_ms),
        status: r.status,
        error_summary: r.error_summary,
        created_at: r.created_at,
      })),
    };
  }

  public clearLogs(): number {
    const res = this.appDb.db.prepare('DELETE FROM ai_usage_logs').run();
    return Number(res.changes ?? 0);
  }
}
