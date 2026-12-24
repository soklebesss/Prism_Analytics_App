import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { LlmClient, type FetchLike } from '../services/ai/llmClient.js';

interface CapturedFetch {
  url: string;
  init?: RequestInit;
}

function makeMockResponse(body: unknown, status = 200): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('AI Provider Settings, Encryption & Unified LLM Routing', () => {
  let tmpDir: string;
  let captured: CapturedFetch[];
  let mockHandler: (url: string, init?: RequestInit) => Promise<Response>;
  let created: ReturnType<typeof createApp>;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prism-ai-phase2-'));
    captured = [];
    mockHandler = async () => makeMockResponse({ message: { content: 'OK' } });

    const mockFetch: FetchLike = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      captured.push({ url, init });
      return mockHandler(url, init);
    };

    created = createApp({
      dbPath: path.join(tmpDir, 'ai_settings.db'),
      dataDir: tmpDir,
      llmFetch: mockFetch,
    });
  });

  afterAll(() => {
    created.appDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('encrypts API keys at rest, returns only masked values, and preserves keys across updates', async () => {
    const initial = await request(created.app).get('/api/settings/ai').expect(200);
    expect(initial.body.settings.mode).toBe('local');
    expect(initial.body.settings.provider).toBe('ollama');
    expect(initial.body.settings.has_api_key).toBe(false);
    expect(initial.body.presets.length).toBeGreaterThanOrEqual(6);

    const secretKey = 'sk-ant-super-secret-value-9876';
    const saved = await request(created.app)
      .put('/api/settings/ai')
      .send({
        mode: 'cloud',
        provider: 'anthropic',
        model: 'claude-sonnet-4-20250514',
        api_key: secretKey,
        privacy_mode_schema_only: true,
        max_retries: 4,
        max_row_drop_pct: 15.5,
      })
      .expect(200);

    expect(saved.body.settings.has_api_key).toBe(true);
    expect(saved.body.settings.api_key_masked).toBe('sk-...9876');
    expect(JSON.stringify(saved.body)).not.toContain(secretKey);

    // Raw SQLite row must store ciphertext, never plaintext
    const rawRow = created.appDb.db
      .prepare('SELECT api_key_encrypted FROM ai_settings WHERE id = ?')
      .get('default') as { api_key_encrypted: string };
    expect(rawRow.api_key_encrypted).toBeTruthy();
    expect(rawRow.api_key_encrypted).not.toContain(secretKey);
    expect(rawRow.api_key_encrypted.split('.')).toHaveLength(3);

    // Updating another field without sending api_key preserves the encrypted key
    const updated = await request(created.app)
      .put('/api/settings/ai')
      .send({
        mode: 'cloud',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        privacy_mode_schema_only: false,
        max_retries: 3,
        max_row_drop_pct: 20,
      })
      .expect(200);
    expect(updated.body.settings.has_api_key).toBe(true);
    expect(updated.body.settings.api_key_masked).toBe('sk-...9876');

    // Explicit clear_api_key removes stored key
    const cleared = await request(created.app)
      .put('/api/settings/ai')
      .send({
        mode: 'local',
        provider: 'ollama',
        model: 'qwen2.5-coder:7b',
        base_url: 'http://localhost:11434',
        clear_api_key: true,
        privacy_mode_schema_only: false,
        max_retries: 3,
        max_row_drop_pct: 20,
      })
      .expect(200);
    expect(cleared.body.settings.has_api_key).toBe(false);
    expect(cleared.body.settings.api_key_masked).toBeNull();
  });

  it('routes completions correctly across Cloud (Anthropic, Gemini, OpenAI) and Local (Ollama, LM Studio) with temperature=0', async () => {
    const calls: CapturedFetch[] = [];
    const client = new LlmClient(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      calls.push({ url, init });
      if (url.includes('anthropic.com')) {
        return makeMockResponse({ content: [{ type: 'text', text: 'anthropic-ok' }] });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        return makeMockResponse({
          candidates: [{ content: { parts: [{ text: 'gemini-ok' }] } }],
        });
      }
      if (url.includes('/api/chat')) {
        return makeMockResponse({ message: { content: 'ollama-ok' } });
      }
      return makeMockResponse({ choices: [{ message: { content: 'openai-compat-ok' } }] });
    });

    // 1. Anthropic
    const aRes = await client.complete(
      {
        mode: 'cloud',
        provider: 'anthropic',
        model: 'claude-sonnet-4-20250514',
        base_url: null,
        api_key: 'sk-ant-test-1234',
      },
      { systemPrompt: 'sys', userPrompt: 'usr' },
    );
    expect(aRes.content).toBe('anthropic-ok');
    const aBody = JSON.parse(String(calls[0]?.init?.body));
    expect(aBody.temperature).toBe(0);
    expect((calls[0]?.init?.headers as Record<string, string>)['x-api-key']).toBe('sk-ant-test-1234');

    // 2. Gemini AI Studio key (key MUST be in header, never in query URL)
    const gRes = await client.complete(
      {
        mode: 'cloud',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        base_url: null,
        api_key: 'AIzaSySecretGeminiKey9999',
      },
      { systemPrompt: 'sys', userPrompt: 'usr' },
    );
    expect(gRes.content).toBe('gemini-ok');
    expect(calls[1]?.url).not.toContain('AIzaSySecretGeminiKey9999');
    expect((calls[1]?.init?.headers as Record<string, string>)['x-goog-api-key']).toBe(
      'AIzaSySecretGeminiKey9999',
    );
    expect(JSON.parse(String(calls[1]?.init?.body)).generationConfig.temperature).toBe(0);

    // 2B. Gemini AQ.* key tries Google AI Studio first (for new AI Studio AQ.Ab... free-tier keys)
    const aqStudioClient = new LlmClient(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      expect(url).toBe(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
      );
      expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe('AQ.AbTestKey9876');
      return makeMockResponse({
        candidates: [{ content: { parts: [{ text: 'ai-studio-aq-ok' }] } }],
      });
    });
    const aqRes = await aqStudioClient.complete(
      {
        mode: 'cloud',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        base_url: 'https://generativelanguage.googleapis.com',
        api_key: 'AQ.AbTestKey9876',
      },
      { systemPrompt: 'sys', userPrompt: 'usr' },
    );
    expect(aqRes.content).toBe('ai-studio-aq-ok');

    // 3. OpenAI
    const oRes = await client.complete(
      {
        mode: 'cloud',
        provider: 'openai',
        model: 'gpt-4.1-mini',
        base_url: null,
        api_key: 'sk-openai-1234',
      },
      { systemPrompt: 'sys', userPrompt: 'usr' },
    );
    expect(oRes.content).toBe('openai-compat-ok');
    expect(calls[2]?.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(JSON.parse(String(calls[2]?.init?.body)).temperature).toBe(0);

    // 4. Local Ollama (no API key needed)
    const olRes = await client.complete(
      {
        mode: 'local',
        provider: 'ollama',
        model: 'qwen2.5-coder:7b',
        base_url: 'http://localhost:11434',
        api_key: null,
      },
      { systemPrompt: 'sys', userPrompt: 'usr' },
    );
    expect(olRes.content).toBe('ollama-ok');
    expect(calls[3]?.url).toBe('http://localhost:11434/api/chat');
    expect(JSON.parse(String(calls[3]?.init?.body)).options.temperature).toBe(0);

    // 5. Local LM Studio (normalizes /v1/chat/completions)
    const lmRes = await client.complete(
      {
        mode: 'local',
        provider: 'lmstudio',
        model: 'qwen2.5-coder-7b-instruct',
        base_url: 'http://localhost:1234',
        api_key: null,
      },
      { systemPrompt: 'sys', userPrompt: 'usr' },
    );
    expect(lmRes.content).toBe('openai-compat-ok');
    expect(calls[4]?.url).toBe('http://localhost:1234/v1/chat/completions');
  });

  it('discovers local models from Ollama (/api/tags) and LM Studio (/v1/models)', async () => {
    mockHandler = async (url) => {
      if (url.endsWith('/api/tags')) {
        return makeMockResponse({
          models: [
            { name: 'qwen2.5-coder:7b', size: 4_700_000_000 },
            { name: 'llama3.1:8b', size: 4_900_000_000 },
          ],
        });
      }
      if (url.endsWith('/v1/models')) {
        return makeMockResponse({
          data: [{ id: 'lmstudio-community/qwen2.5-coder-7b' }, { id: 'mistral-7b-instruct' }],
        });
      }
      return makeMockResponse({ error: 'unexpected' }, 404);
    };

    const ollamaRes = await request(created.app)
      .post('/api/settings/ai/local-models')
      .send({ provider: 'ollama', base_url: 'http://localhost:11434' })
      .expect(200);
    expect(ollamaRes.body.models.map((m: { id: string }) => m.id)).toEqual([
      'llama3.1:8b',
      'qwen2.5-coder:7b',
    ]);

    const lmRes = await request(created.app)
      .post('/api/settings/ai/local-models')
      .send({ provider: 'lmstudio', base_url: 'http://localhost:1234' })
      .expect(200);
    expect(lmRes.body.models.map((m: { id: string }) => m.id)).toEqual([
      'lmstudio-community/qwen2.5-coder-7b',
      'mistral-7b-instruct',
    ]);
  });

  it('returns actionable Test Connection diagnostics and scrubs API keys from error messages', async () => {
    const leakedKey = 'sk-should-never-leak-5555';
    mockHandler = async () =>
      makeMockResponse(
        { error: { message: `Incorrect API key provided: ${leakedKey}` } },
        401,
      );

    const testFail = await request(created.app)
      .post('/api/settings/ai/test')
      .send({
        mode: 'cloud',
        provider: 'openai',
        model: 'gpt-4.1-mini',
        api_key: leakedKey,
      })
      .expect(200);

    expect(testFail.body.ok).toBe(false);
    expect(testFail.body.error).toContain('Authentication failed');
    expect(testFail.body.error).not.toContain(leakedKey);
    expect(testFail.body.error).toContain('[REDACTED_KEY]');

    // Ollama model not pulled (404)
    mockHandler = async () => makeMockResponse({ error: 'model not found' }, 404);
    const ollama404 = await request(created.app)
      .post('/api/settings/ai/test')
      .send({
        mode: 'local',
        provider: 'ollama',
        model: 'missing-model:latest',
        base_url: 'http://localhost:11434',
      })
      .expect(200);
    expect(ollama404.body.ok).toBe(false);
    expect(ollama404.body.error).toContain('ollama pull missing-model:latest');
  });

  it('handles reasoning models (o4-mini, Gemini 2.5 thought parts), URL normalization, LM Studio json_object fallback, and per-provider key isolation', async () => {
    const reqLog: Array<{ url: string; body: Record<string, unknown> }> = [];
    let lmAttempt = 0;

    const smartClient = new LlmClient(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      reqLog.push({ url, body });

      if (url.includes('api.openai.com')) {
        expect(body.temperature).toBeUndefined();
        expect(body.max_tokens).toBeUndefined();
        expect(body.max_completion_tokens).toBe(1024);
        return makeMockResponse({ choices: [{ message: { content: 'OK' } }] });
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        expect(url).toBe(
          'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent',
        );
        return makeMockResponse({
          candidates: [
            {
              content: {
                parts: [
                  { thought: true, text: 'Internal chain of thought...' },
                  { text: '{"clean": true}' },
                ],
              },
            },
          ],
        });
      }
      if (url.includes('anthropic.com')) {
        expect(url).toBe('https://api.anthropic.com/v1/messages');
        return makeMockResponse({ content: [{ type: 'text', text: 'claude-ok' }] });
      }
      if (url.includes('11434')) {
        expect(url).toBe('http://localhost:11434/api/chat');
        return makeMockResponse({
          message: { content: '<think>reasoning...</think>\nOK' },
        });
      }
      if (url.includes('1234')) {
        lmAttempt++;
        if (lmAttempt === 1 && body.response_format) {
          return makeMockResponse({ error: 'response_format json_object unsupported' }, 400);
        }
        return makeMockResponse({ choices: [{ message: { content: '{"mapped": "ok"}' } }] });
      }
      return makeMockResponse({ error: 'unexpected' }, 404);
    });

    // 1. OpenAI o4-mini & GPT-6 reasoning models omit temperature & use max_completion_tokens
    const o4Res = await smartClient.testConnection({
      mode: 'cloud',
      provider: 'openai',
      model: 'o4-mini',
      base_url: null,
      api_key: 'sk-o4-key-1234',
    });
    expect(o4Res.ok).toBe(true);

    const gpt6Res = await smartClient.testConnection({
      mode: 'cloud',
      provider: 'openai',
      model: 'gpt-6.3-astra',
      base_url: null,
      api_key: 'sk-gpt6-key-1234',
    });
    expect(gpt6Res.ok).toBe(true);

    // Presets expose subscription models for Gemini, Anthropic, and OpenAI
    const presetsResp = await request(created.app).get('/api/settings/ai').expect(200);
    const geminiPreset = presetsResp.body.presets.find(
      (p: { id: string; mode: string }) => p.id === 'gemini' && p.mode === 'cloud',
    );
    expect(geminiPreset.suggestedModels).toEqual([
      'gemini-4-hydrogen',
      'gemini-helium',
      'gemini-4-carbon',
      'gemini-4-neon',
    ]);
    const anthropicPreset = presetsResp.body.presets.find(
      (p: { id: string; mode: string }) => p.id === 'anthropic' && p.mode === 'cloud',
    );
    expect(anthropicPreset.suggestedModels).toEqual([
      'claude-haiku-5-5',
      'claude-sonnet-5-5',
      'claude-opus-5-5',
      'claude-fable-5-2',
    ]);
    const openaiPreset = presetsResp.body.presets.find(
      (p: { id: string; mode: string }) => p.id === 'openai' && p.mode === 'cloud',
    );
    expect(openaiPreset.suggestedModels).toEqual([
      'gpt-6-luna',
      'gpt-6.1-terra',
      'gpt-6.2-sol',
      'gpt-6.3-astra',
    ]);

    // 2. Gemini 2.5 strips thought:true parts & normalizes /v1beta base URL without doubling
    const g25 = await smartClient.complete(
      {
        mode: 'cloud',
        provider: 'gemini',
        model: 'gemini-2.5-pro',
        base_url: 'https://generativelanguage.googleapis.com/v1beta',
        api_key: 'AIzaSyTestKey1234',
      },
      { systemPrompt: 'sys', userPrompt: 'usr', jsonMode: true },
    );
    expect(g25.content).toBe('{"clean": true}');

    // 3. Anthropic /v1 base URL does not double to /v1/v1/messages
    const ant = await smartClient.complete(
      {
        mode: 'cloud',
        provider: 'anthropic',
        model: 'claude-sonnet-4-20250514',
        base_url: 'https://api.anthropic.com/v1',
        api_key: 'sk-ant-1234',
      },
      { systemPrompt: 'sys', userPrompt: 'usr' },
    );
    expect(ant.content).toBe('claude-ok');

    // 4. Ollama /v1 base URL normalizes to /api/chat and strips <think> blocks
    const ol = await smartClient.complete(
      {
        mode: 'local',
        provider: 'ollama',
        model: 'deepseek-r1:8b',
        base_url: 'http://localhost:11434/v1',
        api_key: null,
      },
      { systemPrompt: 'sys', userPrompt: 'usr' },
    );
    expect(ol.content).toBe('OK');

    // 5. LM Studio automatically retries without response_format if HTTP 400
    const lm = await smartClient.complete(
      {
        mode: 'local',
        provider: 'lmstudio',
        model: 'local-coder',
        base_url: 'http://localhost:1234',
        api_key: null,
      },
      { systemPrompt: 'sys', userPrompt: 'usr', jsonMode: true },
    );
    expect(lm.content).toBe('{"mapped": "ok"}');
    expect(lmAttempt).toBe(2);

    // 6. Per-provider key isolation in SQLite vault
    await request(created.app)
      .put('/api/settings/ai')
      .send({
        mode: 'cloud',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        api_key: 'AQ.AbGeminiKey1111',
        privacy_mode_schema_only: false,
        max_retries: 3,
        max_row_drop_pct: 20,
      })
      .expect(200);

    const switchedToOpenAi = await request(created.app)
      .put('/api/settings/ai')
      .send({
        mode: 'cloud',
        provider: 'openai',
        model: 'gpt-4.1-mini',
        privacy_mode_schema_only: false,
        max_retries: 3,
        max_row_drop_pct: 20,
      })
      .expect(200);

    // Switching to OpenAI without entering an OpenAI key must NOT falsely show Gemini's key!
    expect(switchedToOpenAi.body.settings.has_api_key).toBe(false);
    expect(switchedToOpenAi.body.settings.api_key_masked).toBeNull();
    expect(switchedToOpenAi.body.settings.provider_keys_masked.gemini).toBe('AQ....1111');

    // 7. Cross-provider /test must NOT inherit stored Ollama base_url when testing Gemini
    await request(created.app)
      .put('/api/settings/ai')
      .send({
        mode: 'local',
        provider: 'ollama',
        model: 'qwen2.5-coder:7b',
        base_url: 'http://localhost:11434',
        privacy_mode_schema_only: false,
        max_retries: 3,
        max_row_drop_pct: 20,
      })
      .expect(200);

    let lastTestUrl = '';
    mockHandler = async (url) => {
      lastTestUrl = url;
      return makeMockResponse({
        candidates: [{ content: { parts: [{ text: 'OK' }] } }],
      });
    };

    const crossTest = await request(created.app)
      .post('/api/settings/ai/test')
      .send({
        mode: 'cloud',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
      })
      .expect(200);
    expect(crossTest.body.ok).toBe(true);
    expect(lastTestUrl).toContain('generativelanguage.googleapis.com');
    expect(lastTestUrl).not.toContain('localhost:11434');

    // 8. Gemini AQ.* HTTP 400 fallback from AI Studio to Vertex AI Express + thinking-only MAX_TOKENS guard
    let aiStudioHits = 0;
    const aq400Client = new LlmClient(async (input) => {
      const u = typeof input === 'string' ? input : input.toString();
      if (u.includes('generativelanguage.googleapis.com')) {
        aiStudioHits++;
        return makeMockResponse({ error: { message: 'API key not valid' } }, 400);
      }
      expect(u).toBe(
        'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent',
      );
      return makeMockResponse({
        candidates: [{ content: { parts: [{ text: 'vertex-express-fallback-ok' }] } }],
      });
    });
    const fbRes = await aq400Client.complete(
      {
        mode: 'cloud',
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        base_url: null,
        api_key: 'AQ.AbFallbackTest1234',
      },
      { systemPrompt: 'sys', userPrompt: 'usr' },
    );
    expect(aiStudioHits).toBe(1);
    expect(fbRes.content).toBe('vertex-express-fallback-ok');

    const thoughtOnlyClient = new LlmClient(async () =>
      makeMockResponse({
        candidates: [
          {
            finishReason: 'MAX_TOKENS',
            content: { parts: [{ thought: true, text: 'still thinking...' }] },
          },
        ],
      }),
    );
    await expect(
      thoughtOnlyClient.complete(
        {
          mode: 'cloud',
          provider: 'gemini',
          model: 'gemini-2.5-pro',
          base_url: null,
          api_key: 'AIzaSyTest1234',
        },
        { systemPrompt: 'sys', userPrompt: 'usr' },
      ),
    ).rejects.toThrow(/exhausted its token budget/i);
  });

  it('handles Local LLM traps: localhost->127.0.0.1 IPv4 fallback, 0.0.0.0 rewrite, Ollama num_ctx/thinking, embedding filter, local custom_openai /v1 + key isolation', async () => {
    // 1. localhost IPv6 ECONNREFUSED automatically retries against 127.0.0.1 + filters embedding models
    const seenUrls: string[] = [];
    const ipv4Client = new LlmClient(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      seenUrls.push(url);
      if (url.startsWith('http://localhost:')) {
        throw new TypeError('fetch failed: connect ECONNREFUSED ::1:11434');
      }
      if (url === 'http://127.0.0.1:11434/api/tags') {
        return makeMockResponse({
          models: [
            { name: 'nomic-embed-text:latest', size: 274_000_000 },
            { name: 'bge-large:latest', size: 670_000_000 },
            { name: 'qwen2.5-coder:7b', size: 4_700_000_000 },
          ],
        });
      }
      return makeMockResponse({ error: 'unexpected' }, 404);
    });

    const tagsRes = await ipv4Client.fetchLocalModels('ollama', 'http://localhost:11434');
    expect(seenUrls).toEqual([
      'http://localhost:11434/api/tags',
      'http://127.0.0.1:11434/api/tags',
    ]);
    // Embedding models must be filtered out so chat/code models are auto-selected
    expect(tagsRes.models.map((m) => m.id)).toEqual(['qwen2.5-coder:7b']);

    // 2. Ollama 0.0.0.0 rewrite + explicit num_ctx: 16384 for planning + num_predict + thinking-only error
    let ollamaPayload: Record<string, unknown> = {};
    let ollamaUrl = '';
    const ollamaClient = new LlmClient(async (input, init) => {
      ollamaUrl = typeof input === 'string' ? input : input.toString();
      ollamaPayload = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return makeMockResponse({ message: { content: 'print("ok")' } });
    });

    await ollamaClient.complete(
      {
        mode: 'local',
        provider: 'ollama',
        model: 'qwen2.5-coder:14b',
        base_url: 'http://0.0.0.0:11434',
        api_key: null,
      },
      { systemPrompt: 'sys', userPrompt: 'usr', maxTokens: 8192 },
    );
    expect(ollamaUrl).toBe('http://127.0.0.1:11434/api/chat');
    expect((ollamaPayload.options as Record<string, unknown>).num_ctx).toBe(16384);
    expect((ollamaPayload.options as Record<string, unknown>).num_predict).toBe(8192);

    const ollamaThinkOnly = new LlmClient(async () =>
      makeMockResponse({ message: { content: '', thinking: 'long internal monologue...' } }),
    );
    await expect(
      ollamaThinkOnly.complete(
        {
          mode: 'local',
          provider: 'ollama',
          model: 'deepseek-r1:8b',
          base_url: 'http://localhost:11434',
          api_key: null,
        },
        { systemPrompt: 'sys', userPrompt: 'usr', maxTokens: 512 },
      ),
    ).rejects.toThrow(/exhausted its token limit during reasoning/i);

    // 3. Local custom_openai /v1 auto-fallback + optional Bearer token + embedding filter
    const vllmHeaders: Array<string | undefined> = [];
    const vllmClient = new LlmClient(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      vllmHeaders.push((init?.headers as Record<string, string> | undefined)?.authorization);
      if (url === 'http://localhost:8000/models' || url === 'http://localhost:8000/chat/completions') {
        return makeMockResponse({ error: 'Not Found' }, 404);
      }
      if (url === 'http://localhost:8000/v1/models') {
        return makeMockResponse({
          data: [{ id: 'text-embedding-3-small' }, { id: 'Qwen/Qwen2.5-Coder-7B-Instruct' }],
        });
      }
      if (url === 'http://localhost:8000/v1/chat/completions') {
        return makeMockResponse({ choices: [{ message: { content: 'OK' } }] });
      }
      return makeMockResponse({ error: 'unexpected' }, 404);
    });

    const vllmModels = await vllmClient.fetchLocalModels(
      'custom_openai',
      'http://localhost:8000',
      'local-secret-token',
    );
    expect(vllmModels.base_url).toBe('http://localhost:8000/v1');
    expect(vllmModels.models.map((m) => m.id)).toEqual(['Qwen/Qwen2.5-Coder-7B-Instruct']);
    expect(vllmHeaders[0]).toBe('Bearer local-secret-token');

    const vllmChat = await vllmClient.complete(
      {
        mode: 'local',
        provider: 'custom_openai',
        model: 'Qwen/Qwen2.5-Coder-7B-Instruct',
        base_url: 'http://localhost:8000',
        api_key: 'local-secret-token',
      },
      { systemPrompt: 'sys', userPrompt: 'usr' },
    );
    expect(vllmChat.content).toBe('OK');

    // 4. LM Studio "No models loaded" actionable diagnostic
    const lmNoModel = new LlmClient(async () =>
      makeMockResponse({ error: { message: 'No models loaded. Please load a model in the developer page.' } }, 400),
    );
    const lmDiag = await lmNoModel.testConnection({
      mode: 'local',
      provider: 'lmstudio',
      model: 'qwen2.5-coder-7b-instruct',
      base_url: 'http://localhost:1234/v1',
      api_key: null,
    });
    expect(lmDiag.ok).toBe(false);
    expect(lmDiag.error).toMatch(/has no model loaded/i);

    // 5. Cloud custom_openai API key MUST NOT leak when switching to Local custom_openai!
    await request(created.app)
      .put('/api/settings/ai')
      .send({
        mode: 'cloud',
        provider: 'custom_openai',
        model: 'anthropic/claude-sonnet-4',
        base_url: 'https://openrouter.ai/api/v1',
        api_key: 'sk-or-v1-cloud-openrouter-7777',
        privacy_mode_schema_only: false,
        max_retries: 3,
        max_row_drop_pct: 20,
      })
      .expect(200);

    const switchedLocalCustom = await request(created.app)
      .put('/api/settings/ai')
      .send({
        mode: 'local',
        provider: 'custom_openai',
        model: 'local-model',
        base_url: 'http://localhost:8000/v1',
        privacy_mode_schema_only: false,
        max_retries: 3,
        max_row_drop_pct: 20,
      })
      .expect(200);

    expect(switchedLocalCustom.body.settings.has_api_key).toBe(false);
    expect(switchedLocalCustom.body.settings.api_key_masked).toBeNull();
    expect(created.aiSettingsRepo.getResolvedSettings().api_key).toBeNull();
    // Cloud custom_openai key remains safely preserved in its own slot
    expect(created.aiSettingsRepo.getKeyForProvider('custom_openai', 'cloud')).toBe(
      'sk-or-v1-cloud-openrouter-7777',
    );
  });
});
