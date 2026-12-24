import type { AiMode, AiProviderId, AiProviderPreset, AuditProviderId } from '@prism/shared';

export const AI_PROVIDER_PRESETS: AiProviderPreset[] = [
  {
    id: 'anthropic',
    label: 'Anthropic (Claude)',
    mode: 'cloud',
    requiresApiKey: true,
    defaultBaseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-5-5',
    suggestedModels: [
      'claude-haiku-5-5',
      'claude-sonnet-5-5',
      'claude-opus-5-5',
      'claude-fable-5-2',
    ],
    suggestedModelLabels: {
      'claude-haiku-5-5': 'Claude Haiku 5.5 (claude-haiku-5-5)',
      'claude-sonnet-5-5': 'Claude Sonnet 5.5 (claude-sonnet-5-5)',
      'claude-opus-5-5': 'Claude Opus 5.5 (claude-opus-5-5)',
      'claude-fable-5-2': 'Claude Fable 5.2 (claude-fable-5-2)',
    },
    description: 'High-accuracy code generation for complex Polars & Pandera pipelines.',
  },
  {
    id: 'gemini',
    label: 'Google Gemini (AI Studio / Vertex AI)',
    mode: 'cloud',
    requiresApiKey: true,
    defaultBaseUrl: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-4-hydrogen',
    suggestedModels: [
      'gemini-4-hydrogen',
      'gemini-helium',
      'gemini-4-carbon',
      'gemini-4-neon',
    ],
    suggestedModelLabels: {
      'gemini-4-hydrogen': 'Hydrogen (gemini-4-hydrogen)',
      'gemini-helium': 'Helium (gemini-helium)',
      'gemini-4-carbon': 'Carbon (gemini-4-carbon)',
      'gemini-4-neon': 'Neon (gemini-4-neon)',
    },
    description:
      'Supports both Google AI Studio (AIza... / AQ....) free-tier keys and Vertex AI Express Mode keys automatically.',
  },
  {
    id: 'openai',
    label: 'OpenAI (GPT)',
    mode: 'cloud',
    requiresApiKey: true,
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-6.2-sol',
    suggestedModels: [
      'gpt-6-luna',
      'gpt-6.1-terra',
      'gpt-6.2-sol',
      'gpt-6.3-astra',
    ],
    suggestedModelLabels: {
      'gpt-6-luna': 'GPT-6 Luna (gpt-6-luna)',
      'gpt-6.1-terra': 'GPT-6.1 Terra (gpt-6.1-terra)',
      'gpt-6.2-sol': 'GPT-6.2 Sol (gpt-6.2-sol)',
      'gpt-6.3-astra': 'GPT-6.3 Astra (gpt-6.3-astra)',
    },
    description: 'Reliable structured JSON and Python script generation via OpenAI API.',
  },
  {
    id: 'custom_openai',
    label: 'Custom OpenAI-Compatible (Cloud)',
    mode: 'cloud',
    requiresApiKey: true,
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemini-4-hydrogen',
    suggestedModels: [
      'google/gemini-4-hydrogen',
      'google/gemini-helium',
      'google/gemini-4-carbon',
      'google/gemini-4-neon',
      'anthropic/claude-haiku-5-5',
      'anthropic/claude-sonnet-5-5',
      'anthropic/claude-opus-5-5',
      'anthropic/claude-fable-5-2',
      'openai/gpt-6-luna',
      'openai/gpt-6.1-terra',
      'openai/gpt-6.2-sol',
      'openai/gpt-6.3-astra',
    ],
    suggestedModelLabels: {
      'google/gemini-4-hydrogen': 'Gemini Hydrogen (google/gemini-4-hydrogen)',
      'google/gemini-helium': 'Gemini Helium (google/gemini-helium)',
      'google/gemini-4-carbon': 'Gemini Carbon (google/gemini-4-carbon)',
      'google/gemini-4-neon': 'Gemini Neon (google/gemini-4-neon)',
      'anthropic/claude-haiku-5-5': 'Claude Haiku 5.5 (anthropic/claude-haiku-5-5)',
      'anthropic/claude-sonnet-5-5': 'Claude Sonnet 5.5 (anthropic/claude-sonnet-5-5)',
      'anthropic/claude-opus-5-5': 'Claude Opus 5.5 (anthropic/claude-opus-5-5)',
      'anthropic/claude-fable-5-2': 'Claude Fable 5.2 (anthropic/claude-fable-5-2)',
      'openai/gpt-6-luna': 'GPT-6 Luna (openai/gpt-6-luna)',
      'openai/gpt-6.1-terra': 'GPT-6.1 Terra (openai/gpt-6.1-terra)',
      'openai/gpt-6.2-sol': 'GPT-6.2 Sol (openai/gpt-6.2-sol)',
      'openai/gpt-6.3-astra': 'GPT-6.3 Astra (openai/gpt-6.3-astra)',
    },
    description: 'Connect OpenRouter, Groq, Together, Fireworks, or any OpenAI-compatible cloud API.',
  },
  {
    id: 'ollama',
    label: 'Ollama (Local)',
    mode: 'local',
    requiresApiKey: false,
    defaultBaseUrl: 'http://localhost:11434',
    defaultModel: 'qwen2.5-coder:7b',
    suggestedModels: ['qwen2.5-coder:7b', 'qwen2.5-coder:14b', 'llama3.1:8b', 'deepseek-r1:8b'],
    description: 'Run private local models with zero data leaving your machine via Ollama.',
  },
  {
    id: 'lmstudio',
    label: 'LM Studio (Local)',
    mode: 'local',
    requiresApiKey: false,
    defaultBaseUrl: 'http://localhost:1234/v1',
    defaultModel: 'qwen2.5-coder-7b-instruct',
    suggestedModels: ['qwen2.5-coder-7b-instruct', 'meta-llama-3.1-8b-instruct'],
    description: 'Connect to LM Studio local OpenAI-compatible server with model auto-discovery.',
  },
  {
    id: 'custom_openai',
    label: 'Custom OpenAI-Compatible (Local)',
    mode: 'local',
    requiresApiKey: false,
    defaultBaseUrl: 'http://localhost:8000/v1',
    defaultModel: 'local-model',
    suggestedModels: ['local-model'],
    description: 'Connect vLLM, llama.cpp server, LocalAI, or any self-hosted OpenAI-compatible server.',
  },
];

export function getPreset(provider: AiProviderId, mode?: AiMode): AiProviderPreset {
  const exact = AI_PROVIDER_PRESETS.find(
    (p) => p.id === provider && (mode ? p.mode === mode : true),
  );
  if (exact) return exact;
  return AI_PROVIDER_PRESETS.find((p) => p.id === provider) ?? AI_PROVIDER_PRESETS[0]!;
}

export function getDefaultBaseUrl(provider: AiProviderId, mode: AiMode): string | null {
  return getPreset(provider, mode).defaultBaseUrl;
}

export function toAuditProviderId(provider: AiProviderId): AuditProviderId {
  return provider === 'custom_openai' ? 'custom' : provider;
}
