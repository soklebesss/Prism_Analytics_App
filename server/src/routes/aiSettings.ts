import { Router } from 'express';
import {
  aiSettingsUpdateSchema,
  aiTestConnectionSchema,
  fetchLocalModelsSchema,
} from '@prism/shared';
import type { AiSettingsRepository } from '../db/aiSettingsRepository.js';
import type { AiUsageRepository } from '../db/aiUsageRepository.js';
import type { LlmClient } from '../services/ai/llmClient.js';
import { AI_PROVIDER_PRESETS, getPreset } from '../services/ai/providerRegistry.js';

export function createAiSettingsRouter(
  aiSettingsRepo: AiSettingsRepository,
  llmClient: LlmClient,
  aiUsageRepo?: AiUsageRepository,
): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    res.json({
      settings: aiSettingsRepo.getPublicSettings(),
      presets: AI_PROVIDER_PRESETS,
    });
  });

  router.put('/', (req, res, next) => {
    try {
      const parsed = aiSettingsUpdateSchema.parse(req.body);
      const saved = aiSettingsRepo.saveSettings(parsed);
      res.json({
        settings: saved,
        presets: AI_PROVIDER_PRESETS,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/test', async (req, res, next) => {
    try {
      const parsed = aiTestConnectionSchema.parse(req.body ?? {});
      const stored = aiSettingsRepo.getResolvedSettings();
      const targetMode = parsed.mode ?? stored.mode;
      const targetProvider = parsed.provider ?? stored.provider;
      const sameProvider = targetProvider === stored.provider && targetMode === stored.mode;

      const draftKey =
        typeof parsed.api_key === 'string' && parsed.api_key.trim().length > 0
          ? parsed.api_key.trim()
          : aiSettingsRepo.getKeyForProvider(targetProvider, targetMode);

      const targetModel =
        typeof parsed.model === 'string' && parsed.model.trim().length > 0
          ? parsed.model.trim()
          : sameProvider
            ? stored.model
            : getPreset(targetProvider, targetMode).defaultModel;

      const targetBaseUrl =
        parsed.base_url !== undefined ? parsed.base_url : sameProvider ? stored.base_url : null;

      const result = await llmClient.testConnection(
        {
          mode: targetMode,
          provider: targetProvider,
          model: targetModel,
          base_url: targetBaseUrl,
          api_key: draftKey,
        },
        aiUsageRepo,
      );

      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/local-models', async (req, res, next) => {
    try {
      const parsed = fetchLocalModelsSchema.parse(req.body ?? {});
      const draftKey =
        typeof parsed.api_key === 'string' && parsed.api_key.trim().length > 0
          ? parsed.api_key.trim()
          : parsed.provider === 'custom_openai'
            ? aiSettingsRepo.getKeyForProvider('custom_openai', 'local')
            : null;
      const result = await llmClient.fetchLocalModels(parsed.provider, parsed.base_url, draftKey);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/usage', (req, res) => {
    const limit = Number(req.query.limit ?? 50) || 50;
    if (!aiUsageRepo) {
      res.json({
        usage: {
          total_calls: 0,
          success_calls: 0,
          failed_calls: 0,
          fallback_calls: 0,
          total_prompt_tokens: 0,
          total_completion_tokens: 0,
          total_tokens: 0,
          total_estimated_cost_usd: 0,
          avg_latency_ms: 0,
          by_provider: [],
          recent: [],
        },
      });
      return;
    }
    res.json({ usage: aiUsageRepo.getSummary(limit) });
  });

  router.delete('/usage', (_req, res) => {
    const deleted = aiUsageRepo?.clearLogs() ?? 0;
    res.json({ deleted });
  });

  return router;
}
