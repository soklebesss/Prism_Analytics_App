import type {
  AiMode,
  AiProviderId,
  AiTestConnectionResult,
  LocalModelInfo,
  LocalModelsResponse,
} from '@prism/shared';
import { sanitizeSecretsFromText } from '../../utils/crypto.js';
import type { AiUsageRepository } from '../../db/aiUsageRepository.js';
import { getDefaultBaseUrl } from './providerRegistry.js';

export type FetchLike = typeof fetch;

export interface LlmRuntimeConfig {
  mode: AiMode;
  provider: AiProviderId;
  model: string;
  base_url: string | null;
  api_key: string | null;
}

export interface LlmCompletionRequest {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  timeoutMs?: number;
}

export interface LlmTokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface LlmCompletionResponse {
  content: string;
  provider: AiProviderId;
  model: string;
  latencyMs: number;
  usage: LlmTokenUsage;
  usedFallback?: boolean;
  failoverReason?: string;
}

export interface LlmTelemetryContext {
  usageRepo?: AiUsageRepository;
  jobId?: string | null;
  operation: string;
  maxTokensPerJob?: number | null;
}

function estimateTokensFromText(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function buildUsage(
  req: LlmCompletionRequest,
  content: string,
  promptTokens?: number | null,
  completionTokens?: number | null,
): LlmTokenUsage {
  const p =
    typeof promptTokens === 'number' && Number.isFinite(promptTokens) && promptTokens >= 0
      ? Math.round(promptTokens)
      : estimateTokensFromText(`${req.systemPrompt}\n${req.userPrompt}`);
  const c =
    typeof completionTokens === 'number' &&
    Number.isFinite(completionTokens) &&
    completionTokens >= 0
      ? Math.round(completionTokens)
      : estimateTokensFromText(content);
  return { promptTokens: p, completionTokens: c, totalTokens: p + c };
}

export function isFailoverEligibleError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('http 429') ||
    msg.includes('rate limit') ||
    msg.includes('quota') ||
    msg.includes('http 500') ||
    msg.includes('http 502') ||
    msg.includes('http 503') ||
    msg.includes('http 504') ||
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('could not connect') ||
    msg.includes('failed to reach') ||
    msg.includes('overloaded')
  );
}

function stripTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function rewriteLoopbackBindAddress(url: string): string {
  // On Windows, connecting to 0.0.0.0 fails (it is a server bind address, not a client target)
  return url.replace(/^(https?:\/\/)0\.0\.0\.0(?=(?::\d+)?(?:\/|$))/i, '$1127.0.0.1');
}

function isLikelyEmbeddingModel(modelId: string): boolean {
  return /(^|[/:_.-])(text-embedding|embedding|embed|nomic-embed|mxbai-embed|snowflake-arctic-embed|bge-(?:small|base|large|m3)|all-minilm|rerank|reranker)([/:_.-]|$)/i.test(
    modelId,
  );
}

function stripThinkingTags(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function isOpenAiReasoningModel(model: string): boolean {
  const base = model.trim().split('/').pop() ?? model;
  return /^(o1|o3|o4|gpt-5|gpt-6)([.-]|$)/i.test(base);
}

function normalizeAnthropicUrl(rawBaseUrl: string | null): { baseUrl: string; url: string } {
  const cleaned = stripTrailingSlash(rawBaseUrl || 'https://api.anthropic.com');
  if (cleaned.endsWith('/v1/messages')) {
    return { baseUrl: cleaned.slice(0, -'/v1/messages'.length), url: cleaned };
  }
  if (cleaned.endsWith('/v1')) {
    return { baseUrl: cleaned.slice(0, -'/v1'.length), url: `${cleaned}/messages` };
  }
  return { baseUrl: cleaned, url: `${cleaned}/v1/messages` };
}

function normalizeOllamaBaseUrl(rawBaseUrl: string | null): string {
  let cleaned = rewriteLoopbackBindAddress(stripTrailingSlash(rawBaseUrl || 'http://localhost:11434'));
  for (const suffix of ['/api/chat', '/api/tags', '/api/generate', '/api', '/v1']) {
    if (cleaned.endsWith(suffix)) {
      cleaned = cleaned.slice(0, -suffix.length);
    }
  }
  return stripTrailingSlash(cleaned) || 'http://localhost:11434';
}

function normalizeGeminiBase(rawBaseUrl: string): string {
  let cleaned = stripTrailingSlash(rawBaseUrl);
  for (const suffix of ['/v1beta', '/v1']) {
    if (cleaned.endsWith(suffix)) {
      cleaned = cleaned.slice(0, -suffix.length);
    }
  }
  return stripTrailingSlash(cleaned);
}

function normalizeOpenAiBaseUrl(
  provider: AiProviderId,
  rawBaseUrl: string | null,
  mode: AiMode,
): string {
  const fallback = getDefaultBaseUrl(provider, mode) ?? 'https://api.openai.com/v1';
  const cleaned = rewriteLoopbackBindAddress(stripTrailingSlash(rawBaseUrl || fallback));
  if (cleaned.endsWith('/chat/completions')) {
    return cleaned.slice(0, -'/chat/completions'.length);
  }
  if (cleaned.endsWith('/models')) {
    return cleaned.slice(0, -'/models'.length);
  }
  if (provider === 'lmstudio' && !cleaned.endsWith('/v1')) {
    return `${cleaned}/v1`;
  }
  return cleaned;
}

function extractApiErrorDetail(bodyText: string): string {
  if (!bodyText) return '';
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    if (typeof parsed.error === 'string') return parsed.error;
    if (parsed.error && typeof parsed.error === 'object') {
      const errObj = parsed.error as Record<string, unknown>;
      if (typeof errObj.message === 'string') return errObj.message;
    }
    if (typeof parsed.message === 'string') return parsed.message;
  } catch {
    // Non-JSON response
  }
  return bodyText.slice(0, 240);
}

function formatActionableError(
  config: LlmRuntimeConfig,
  baseUrl: string,
  status: number | null,
  rawMessage: string,
): string {
  const safeDetail = sanitizeSecretsFromText(rawMessage, [config.api_key]);

  if (
    status === 401 ||
    status === 403 ||
    (status === 400 && /api[_ ]?key|invalid[_ ]?key|unauthorized/i.test(safeDetail))
  ) {
    return `Authentication failed (HTTP ${status}) for ${config.provider}. Verify your API key and account permissions.${safeDetail ? ` Details: ${safeDetail}` : ''}`;
  }

  if (
    config.provider === 'lmstudio' &&
    (status === 400 || status === 404) &&
    /no models? loaded/i.test(safeDetail)
  ) {
    return `LM Studio at ${baseUrl} has no model loaded. Load a chat/coding model in LM Studio's Local Server tab and try again.`;
  }

  if (status === 404) {
    if (config.provider === 'ollama') {
      return `Model "${config.model}" was not found on Ollama (${baseUrl}). Run "ollama pull ${config.model}" or click "Fetch Available Local Models".`;
    }
    return `Endpoint or model "${config.model}" was not found at ${baseUrl} (HTTP 404).${safeDetail ? ` Details: ${safeDetail}` : ''}`;
  }

  if (status === 429) {
    return `Rate limit or quota exceeded (HTTP 429) for ${config.provider}.${safeDetail ? ` Details: ${safeDetail}` : ''}`;
  }

  if (status === 500 && config.provider === 'ollama' && /memory|vram|cuda|oom/i.test(safeDetail)) {
    return `Ollama ran out of memory loading "${config.model}". Try a smaller quantized model (e.g. 7B). Details: ${safeDetail}`;
  }

  if (status !== null) {
    return `${config.provider} returned HTTP ${status}.${safeDetail ? ` Details: ${safeDetail}` : ''}`;
  }

  const lower = safeDetail.toLowerCase();
  if (lower.includes('timeout') || lower.includes('aborted')) {
    return `Request timed out waiting for ${config.provider} at ${baseUrl}.`;
  }

  if (
    config.mode === 'local' ||
    config.provider === 'ollama' ||
    config.provider === 'lmstudio'
  ) {
    return `Could not connect to ${config.provider} at ${baseUrl}. Make sure the local server is running and reachable. (${safeDetail})`;
  }

  return `Failed to reach ${config.provider} at ${baseUrl}: ${safeDetail}`;
}

export class LlmClient {
  constructor(private readonly fetchImpl: FetchLike = globalThis.fetch) {}

  /**
   * Executes fetch and, if a `localhost` URL fails with a connection error (common on Windows
   * when Node resolves `localhost` to IPv6 `::1` while Ollama/LM Studio listens only on IPv4
   * `127.0.0.1`), automatically retries once against `127.0.0.1`.
   */
  private async fetchWithLocalhostFallback(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, init);
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      const isTimeout = name === 'TimeoutError' || name === 'AbortError' || msg.includes('timeout') || msg.includes('aborted');
      const isLocalhost = /^https?:\/\/localhost(?::\d+)?(?:\/|$)/i.test(url);
      if (!isTimeout && isLocalhost) {
        const ipv4Url = url.replace(/^(https?:\/\/)localhost(?=(?::\d+)?(?:\/|$))/i, '$1127.0.0.1');
        return await this.fetchImpl(ipv4Url, init);
      }
      throw err;
    }
  }

  public async complete(
    config: LlmRuntimeConfig,
    req: LlmCompletionRequest,
  ): Promise<LlmCompletionResponse> {
    const temperature = req.temperature ?? 0;
    const maxTokens = req.maxTokens ?? 4096;
    const timeoutMs = req.timeoutMs ?? (config.mode === 'local' ? 180_000 : 90_000);
    const started = Date.now();

    if (!config.model || !config.model.trim()) {
      throw new Error('No AI model configured. Open AI Settings to choose or fetch a model.');
    }

    const requiresKey =
      config.mode === 'cloud' &&
      (config.provider === 'anthropic' ||
        config.provider === 'gemini' ||
        config.provider === 'openai');
    if (requiresKey && (!config.api_key || !config.api_key.trim())) {
      throw new Error(
        `An API key is required for ${config.provider}. Open AI Settings to configure your API key.`,
      );
    }

    if (config.provider === 'anthropic') {
      return this.completeAnthropic(config, req, temperature, maxTokens, timeoutMs, started);
    }
    if (config.provider === 'gemini') {
      return this.completeGemini(config, req, temperature, maxTokens, timeoutMs, started);
    }
    if (config.provider === 'ollama') {
      return this.completeOllama(config, req, temperature, maxTokens, timeoutMs, started);
    }
    return this.completeOpenAiCompatible(config, req, temperature, maxTokens, timeoutMs, started);
  }

  /**
   * Executes an LLM completion with optional token-cap enforcement, usage telemetry logging,
   * and automatic failover to a configured secondary provider on transient/quota errors.
   */
  public async completeWithFallback(
    primary: LlmRuntimeConfig,
    fallback: LlmRuntimeConfig | null,
    req: LlmCompletionRequest,
    telemetry?: LlmTelemetryContext,
  ): Promise<LlmCompletionResponse> {
    if (
      telemetry?.usageRepo &&
      telemetry.jobId &&
      typeof telemetry.maxTokensPerJob === 'number' &&
      telemetry.maxTokensPerJob > 0
    ) {
      const usedSoFar = telemetry.usageRepo.getJobTotalTokens(telemetry.jobId);
      if (usedSoFar >= telemetry.maxTokensPerJob) {
        throw new Error(
          `AI token budget exceeded for job ${telemetry.jobId} (${usedSoFar.toLocaleString()} / ${telemetry.maxTokensPerJob.toLocaleString()} tokens). Raise "Max Tokens per Job" in AI Settings to allow larger runs.`,
        );
      }
    }

    const started = Date.now();
    try {
      const resp = await this.complete(primary, req);
      telemetry?.usageRepo?.record({
        jobId: telemetry.jobId,
        operation: telemetry.operation,
        provider: resp.provider,
        model: resp.model,
        usedFallback: false,
        promptTokens: resp.usage.promptTokens,
        completionTokens: resp.usage.completionTokens,
        latencyMs: resp.latencyMs,
        status: 'success',
      });
      return { ...resp, usedFallback: false };
    } catch (primaryErr) {
      const primaryErrMsg = sanitizeSecretsFromText(
        primaryErr instanceof Error ? primaryErr.message : String(primaryErr),
        [primary.api_key, fallback?.api_key],
      );
      telemetry?.usageRepo?.record({
        jobId: telemetry.jobId,
        operation: telemetry.operation,
        provider: primary.provider,
        model: primary.model,
        usedFallback: false,
        promptTokens: estimateTokensFromText(`${req.systemPrompt}\n${req.userPrompt}`),
        completionTokens: 0,
        latencyMs: Date.now() - started,
        status: 'failed',
        errorSummary: primaryErrMsg,
      });

      const canFailover =
        Boolean(fallback) &&
        !(
          fallback!.provider === primary.provider &&
          fallback!.mode === primary.mode &&
          fallback!.model === primary.model
        ) &&
        isFailoverEligibleError(primaryErr);

      if (!canFailover || !fallback) {
        throw primaryErr;
      }

      const fbStarted = Date.now();
      try {
        const fbResp = await this.complete(fallback, req);
        telemetry?.usageRepo?.record({
          jobId: telemetry.jobId,
          operation: telemetry.operation,
          provider: fbResp.provider,
          model: fbResp.model,
          usedFallback: true,
          promptTokens: fbResp.usage.promptTokens,
          completionTokens: fbResp.usage.completionTokens,
          latencyMs: fbResp.latencyMs,
          status: 'success',
        });
        return {
          ...fbResp,
          usedFallback: true,
          failoverReason: primaryErrMsg,
        };
      } catch (fbErr) {
        const fbErrMsg = sanitizeSecretsFromText(
          fbErr instanceof Error ? fbErr.message : String(fbErr),
          [primary.api_key, fallback.api_key],
        );
        telemetry?.usageRepo?.record({
          jobId: telemetry.jobId,
          operation: telemetry.operation,
          provider: fallback.provider,
          model: fallback.model,
          usedFallback: true,
          promptTokens: estimateTokensFromText(`${req.systemPrompt}\n${req.userPrompt}`),
          completionTokens: 0,
          latencyMs: Date.now() - fbStarted,
          status: 'failed',
          errorSummary: fbErrMsg,
        });
        throw new Error(
          `Primary (${primary.provider}) failed: ${primaryErrMsg} | Fallback (${fallback.provider}) also failed: ${fbErrMsg}`,
        );
      }
    }
  }

  private async completeAnthropic(
    config: LlmRuntimeConfig,
    req: LlmCompletionRequest,
    temperature: number,
    maxTokens: number,
    timeoutMs: number,
    started: number,
  ): Promise<LlmCompletionResponse> {
    const { baseUrl, url } = normalizeAnthropicUrl(config.base_url);

    const res = await this.safeFetch(config, baseUrl, url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': (config.api_key ?? '').trim(),
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: config.model,
        max_tokens: maxTokens,
        temperature,
        system: req.systemPrompt,
        messages: [{ role: 'user', content: req.userPrompt }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const data = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    const text = (data.content ?? [])
      .filter((block) => block.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text!)
      .join('\n')
      .trim();

    if (!text) {
      throw new Error('Anthropic returned an empty completion response.');
    }

    return {
      content: text,
      provider: config.provider,
      model: config.model,
      latencyMs: Date.now() - started,
      usage: buildUsage(req, text, data.usage?.input_tokens, data.usage?.output_tokens),
    };
  }

  private async completeGemini(
    config: LlmRuntimeConfig,
    req: LlmCompletionRequest,
    temperature: number,
    maxTokens: number,
    timeoutMs: number,
    started: number,
  ): Promise<LlmCompletionResponse> {
    const rawKey = (config.api_key ?? '').trim();
    const isAqKey = rawKey.startsWith('AQ.');
    const rawBase = config.base_url ? normalizeGeminiBase(config.base_url) : '';
    const isDefaultOrEmptyBase =
      !rawBase || rawBase === 'https://generativelanguage.googleapis.com';
    const isExplicitVertexBase = rawBase.includes('aiplatform.googleapis.com');

    const cleanModel = config.model.replace(/^models\//, '');
    const buildVertexUrl = (base: string) =>
      `${base}/v1/publishers/google/models/${encodeURIComponent(cleanModel)}:generateContent`;
    const buildAiStudioUrl = (base: string) =>
      `${base}/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;

    const generationConfig: Record<string, unknown> = {
      temperature,
      maxOutputTokens: maxTokens,
    };
    if (req.jsonMode) {
      generationConfig.responseMimeType = 'application/json';
    }

    const payload = JSON.stringify({
      systemInstruction: {
        parts: [{ text: req.systemPrompt }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: req.userPrompt }],
        },
      ],
      generationConfig,
    });

    const makeInit = (): RequestInit => ({
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': rawKey,
      },
      body: payload,
      signal: AbortSignal.timeout(timeoutMs),
    });

    let res: Response;
    if (isExplicitVertexBase) {
      res = await this.safeFetch(config, rawBase, buildVertexUrl(rawBase), makeInit());
    } else if (isAqKey && isDefaultOrEmptyBase) {
      // Newly created Google AI Studio keys ALSO start with AQ.Ab... (in addition to Vertex AI Express keys).
      // Try Google AI Studio (free-tier compatible) FIRST; only fall back to Vertex AI if AI Studio rejects auth.
      const aiStudioBase = 'https://generativelanguage.googleapis.com';
      const aiStudioRes = await this.fetchImpl(buildAiStudioUrl(aiStudioBase), makeInit()).catch(
        () => null,
      );
      if (aiStudioRes && aiStudioRes.ok) {
        res = aiStudioRes;
      } else if (
        aiStudioRes &&
        (aiStudioRes.status === 400 || aiStudioRes.status === 401 || aiStudioRes.status === 403)
      ) {
        const aiStudioErrText = await aiStudioRes.text().catch(() => '');
        const aiStudioDetail = extractApiErrorDetail(aiStudioErrText);

        const vertexBase = 'https://aiplatform.googleapis.com';
        const vertexRes = await this.fetchImpl(buildVertexUrl(vertexBase), makeInit()).catch(
          () => null,
        );
        if (vertexRes && vertexRes.ok) {
          res = vertexRes;
        } else if (vertexRes) {
          const vertexErrText = await vertexRes.text().catch(() => '');
          const vertexDetail = extractApiErrorDetail(vertexErrText);
          // Surface BOTH details when both fail so a Vertex billing message never hides the real AI Studio error
          const combinedDetail =
            vertexDetail && vertexDetail !== aiStudioDetail
              ? `AI Studio (HTTP ${aiStudioRes.status}): ${aiStudioDetail} | Vertex AI (HTTP ${vertexRes.status}): ${vertexDetail}`
              : aiStudioDetail || vertexDetail;
          throw new Error(
            formatActionableError(config, aiStudioBase, aiStudioRes.status, combinedDetail),
          );
        } else {
          throw new Error(
            formatActionableError(config, aiStudioBase, aiStudioRes.status, aiStudioDetail),
          );
        }
      } else if (aiStudioRes) {
        // Non-auth error (e.g. 429 quota/free-tier limit or 404 model name) — report AI Studio's exact error directly
        const text = await aiStudioRes.text().catch(() => '');
        throw new Error(
          formatActionableError(config, aiStudioBase, aiStudioRes.status, extractApiErrorDetail(text)),
        );
      } else {
        const vertexBase = 'https://aiplatform.googleapis.com';
        res = await this.safeFetch(config, vertexBase, buildVertexUrl(vertexBase), makeInit());
      }
    } else {
      const baseUrl = rawBase || 'https://generativelanguage.googleapis.com';
      res = await this.safeFetch(config, baseUrl, buildAiStudioUrl(baseUrl), makeInit());
    }

    const data = (await res.json()) as {
      candidates?: Array<{
        finishReason?: string;
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
      };
    };
    const candidate = data.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    // Exclude Gemini 2.5 internal thinking parts (`thought: true`) so chain-of-thought never pollutes code/JSON
    const answerParts = parts.filter((p) => !p.thought && typeof p.text === 'string');
    if (answerParts.length === 0 && parts.some((p) => p.thought)) {
      throw new Error(
        `Google Gemini exhausted its token budget (${candidate?.finishReason ?? 'MAX_TOKENS'}) during internal thinking without emitting a final answer.`,
      );
    }
    const text = answerParts
      .map((p) => p.text ?? '')
      .join('')
      .trim();

    if (!text) {
      throw new Error('Google Gemini returned an empty completion response.');
    }

    return {
      content: text,
      provider: config.provider,
      model: config.model,
      latencyMs: Date.now() - started,
      usage: buildUsage(
        req,
        text,
        data.usageMetadata?.promptTokenCount,
        data.usageMetadata?.candidatesTokenCount,
      ),
    };
  }

  private async completeOllama(
    config: LlmRuntimeConfig,
    req: LlmCompletionRequest,
    temperature: number,
    maxTokens: number,
    timeoutMs: number,
    started: number,
  ): Promise<LlmCompletionResponse> {
    const baseUrl = normalizeOllamaBaseUrl(config.base_url);
    const url = `${baseUrl}/api/chat`;

    // Set num_ctx explicitly (Ollama defaults to 2048 which silently truncates multi-column profiles!)
    const numCtx = maxTokens <= 1024 ? 4096 : 16384;
    const body: Record<string, unknown> = {
      model: config.model,
      stream: false,
      options: {
        temperature,
        num_predict: maxTokens,
        num_ctx: numCtx,
      },
      messages: [
        { role: 'system', content: req.systemPrompt },
        { role: 'user', content: req.userPrompt },
      ],
    };
    if (req.jsonMode) {
      body.format = 'json';
    }

    const res = await this.safeFetch(config, baseUrl, url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });

    const data = (await res.json()) as {
      message?: { content?: string; thinking?: string };
      response?: string;
      prompt_eval_count?: number;
      eval_count?: number;
    };
    const rawText = (data.message?.content ?? data.response ?? '').trim();
    const text = stripThinkingTags(rawText);

    if (!text) {
      if (data.message?.thinking && data.message.thinking.trim().length > 0) {
        throw new Error(
          `Ollama model "${config.model}" exhausted its token limit during reasoning without emitting a final answer.`,
        );
      }
      throw new Error('Ollama returned an empty completion response.');
    }

    return {
      content: text,
      provider: config.provider,
      model: config.model,
      latencyMs: Date.now() - started,
      usage: buildUsage(req, text, data.prompt_eval_count, data.eval_count),
    };
  }

  private async completeOpenAiCompatible(
    config: LlmRuntimeConfig,
    req: LlmCompletionRequest,
    temperature: number,
    maxTokens: number,
    timeoutMs: number,
    started: number,
  ): Promise<LlmCompletionResponse> {
    const baseUrl = normalizeOpenAiBaseUrl(config.provider, config.base_url, config.mode);
    const url = `${baseUrl}/chat/completions`;

    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    if (config.api_key && config.api_key.trim().length > 0) {
      headers.authorization = `Bearer ${config.api_key.trim()}`;
    }

    const reasoningModel = config.provider === 'openai' && isOpenAiReasoningModel(config.model);

    const buildBody = (includeResponseFormat: boolean): Record<string, unknown> => {
      const b: Record<string, unknown> = {
        model: config.model,
        messages: [
          { role: 'system', content: req.systemPrompt },
          { role: 'user', content: req.userPrompt },
        ],
      };
      if (reasoningModel) {
        // OpenAI o1/o3/o4/gpt-5 reasoning models require max_completion_tokens and reject temperature=0
        b.max_completion_tokens = maxTokens;
      } else {
        b.temperature = temperature;
        b.max_tokens = maxTokens;
      }
      if (includeResponseFormat && req.jsonMode) {
        b.response_format = { type: 'json_object' };
      }
      return b;
    };

    const allowJsonModeRetry = req.jsonMode && config.provider !== 'openai';
    const allowLocalV1Fallback =
      config.mode === 'local' && config.provider === 'custom_openai' && !baseUrl.endsWith('/v1');

    const postOpenAi = async (targetUrl: string, includeResponseFormat: boolean): Promise<Response> => {
      try {
        return await this.fetchWithLocalhostFallback(targetUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(buildBody(includeResponseFormat)),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(formatActionableError(config, baseUrl, null, msg));
      }
    };

    let activeUrl = url;
    let res = await postOpenAi(activeUrl, Boolean(req.jsonMode));

    // If a local custom OpenAI-compatible server omits /v1 and gets 404, retry with /v1/chat/completions
    if (!res.ok && res.status === 404 && allowLocalV1Fallback) {
      const v1Url = `${baseUrl}/v1/chat/completions`;
      const v1Res = await postOpenAi(v1Url, Boolean(req.jsonMode));
      if (v1Res.ok || v1Res.status !== 404) {
        activeUrl = v1Url;
        res = v1Res;
      }
    }

    // Many LM Studio / llama.cpp / custom servers reject response_format: json_object — retry cleanly without it
    if (!res.ok && allowJsonModeRetry && (res.status === 400 || res.status === 422)) {
      res = await postOpenAi(activeUrl, false);
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(
        formatActionableError(config, baseUrl, res.status, extractApiErrorDetail(errText)),
      );
    }

    const data = (await res.json()) as {
      choices?: Array<{
        message?: { content?: string; reasoning_content?: string; reasoning?: string };
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const msgObj = data.choices?.[0]?.message;
    const rawText = (msgObj?.content ?? '').trim();
    const text = stripThinkingTags(rawText);
    if (!text) {
      if ((msgObj?.reasoning_content || msgObj?.reasoning || '').trim().length > 0) {
        throw new Error(
          `${config.provider} model "${config.model}" exhausted its token limit during reasoning without emitting a final answer.`,
        );
      }
      throw new Error(`${config.provider} returned an empty completion response.`);
    }

    return {
      content: text,
      provider: config.provider,
      model: config.model,
      latencyMs: Date.now() - started,
      usage: buildUsage(req, text, data.usage?.prompt_tokens, data.usage?.completion_tokens),
    };
  }

  private async safeFetch(
    config: LlmRuntimeConfig,
    baseUrl: string,
    url: string,
    init: RequestInit,
  ): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchWithLocalhostFallback(url, init);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(formatActionableError(config, baseUrl, null, msg));
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const detail = extractApiErrorDetail(text);
      throw new Error(formatActionableError(config, baseUrl, res.status, detail));
    }
    return res;
  }

  public async testConnection(
    config: LlmRuntimeConfig,
    usageRepo?: AiUsageRepository,
  ): Promise<AiTestConnectionResult> {
    const started = Date.now();
    try {
      const res = await this.complete(config, {
        systemPrompt: 'You are a concise health check endpoint.',
        userPrompt: 'Reply with exactly: OK',
        temperature: 0,
        // 1024 tokens ensures thinking/reasoning models (Gemini 2.5 Pro, o4-mini, DeepSeek-R1) have ample room after thinking tokens
        maxTokens: 1024,
        // Local LLMs may take 20-50s on cold start while loading weights into VRAM/RAM
        timeoutMs: config.mode === 'local' ? 60_000 : 25_000,
      });
      usageRepo?.record({
        operation: 'test_connection',
        provider: res.provider,
        model: res.model,
        usedFallback: false,
        promptTokens: res.usage.promptTokens,
        completionTokens: res.usage.completionTokens,
        latencyMs: res.latencyMs,
        status: 'success',
      });
      return {
        ok: true,
        provider: config.provider,
        model: config.model,
        latency_ms: res.latencyMs,
        reply_preview: res.content.slice(0, 80),
      };
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      const safeErr = sanitizeSecretsFromText(raw, [config.api_key]);
      usageRepo?.record({
        operation: 'test_connection',
        provider: config.provider,
        model: config.model,
        usedFallback: false,
        promptTokens: 20,
        completionTokens: 0,
        latencyMs: Date.now() - started,
        status: 'failed',
        errorSummary: safeErr,
      });
      return {
        ok: false,
        provider: config.provider,
        model: config.model,
        latency_ms: Date.now() - started,
        error: safeErr,
      };
    }
  }

  public async fetchLocalModels(
    provider: 'ollama' | 'lmstudio' | 'custom_openai',
    rawBaseUrl?: string | null,
    apiKey?: string | null,
  ): Promise<LocalModelsResponse> {
    if (provider === 'ollama') {
      const baseUrl = normalizeOllamaBaseUrl(rawBaseUrl ?? null);
      const url = `${baseUrl}/api/tags`;
      let res: Response;
      try {
        res = await this.fetchWithLocalhostFallback(url, {
          method: 'GET',
          signal: AbortSignal.timeout(8_000),
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(
          `Could not reach Ollama at ${baseUrl}. Ensure Ollama is installed and running ("ollama serve"). (${msg})`,
        );
      }

      if (!res.ok) {
        throw new Error(`Ollama returned HTTP ${res.status} when listing models at ${url}.`);
      }

      const data = (await res.json()) as {
        models?: Array<{ name?: string; model?: string; size?: number; modified_at?: string }>;
      };

      const allModels: LocalModelInfo[] = (data.models ?? [])
        .map((m) => {
          const id = String(m.name || m.model || '').trim();
          return {
            id,
            name: id,
            size_bytes: typeof m.size === 'number' ? m.size : null,
            modified_at: typeof m.modified_at === 'string' ? m.modified_at : null,
          };
        })
        .filter((m) => m.id.length > 0)
        .sort((a, b) => a.name.localeCompare(b.name));

      // Exclude embedding/reranker models so chat/code models are auto-selected cleanly
      const chatModels = allModels.filter((m) => !isLikelyEmbeddingModel(m.id));
      const models = chatModels.length > 0 ? chatModels : allModels;

      return { provider, base_url: baseUrl, models };
    }

    // LM Studio or Custom OpenAI-Compatible local server
    let normalizedBase = normalizeOpenAiBaseUrl(provider, rawBaseUrl ?? null, 'local');
    let url = `${normalizedBase}/models`;
    const headers: Record<string, string> = {};
    if (apiKey && apiKey.trim().length > 0) {
      headers.authorization = `Bearer ${apiKey.trim()}`;
    }

    let res: Response;
    try {
      res = await this.fetchWithLocalhostFallback(url, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(8_000),
      });
      // If custom_openai local server omitted /v1 and returned 404, retry with /v1/models
      if (!res.ok && res.status === 404 && provider === 'custom_openai' && !normalizedBase.endsWith('/v1')) {
        const v1Base = `${normalizedBase}/v1`;
        const v1Url = `${v1Base}/models`;
        const v1Res = await this.fetchWithLocalhostFallback(v1Url, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(8_000),
        });
        if (v1Res.ok) {
          normalizedBase = v1Base;
          url = v1Url;
          res = v1Res;
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Could not reach ${provider === 'lmstudio' ? 'LM Studio' : 'local OpenAI-compatible server'} at ${normalizedBase}. Make sure the local server is started. (${msg})`,
      );
    }

    if (!res.ok) {
      throw new Error(`Local server returned HTTP ${res.status} when listing models at ${url}.`);
    }

    const data = (await res.json()) as {
      data?: Array<{ id?: string }>;
      models?: Array<{ id?: string; name?: string }>;
    };

    const rawList = data.data ?? data.models ?? [];
    const allModels: LocalModelInfo[] = rawList
      .map((m) => {
        const id = String(m.id ?? ('name' in m ? m.name : '') ?? '').trim();
        return { id, name: id };
      })
      .filter((m) => m.id.length > 0)
      .sort((a, b) => a.name.localeCompare(b.name));

    const chatModels = allModels.filter((m) => !isLikelyEmbeddingModel(m.id));
    const models = chatModels.length > 0 ? chatModels : allModels;

    return { provider, base_url: normalizedBase, models };
  }
}
