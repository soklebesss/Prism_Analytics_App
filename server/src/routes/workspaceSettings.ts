import { Router } from 'express';
import {
  storageCleanupSchema,
  workspaceBackupBundleSchema,
  workspaceSettingsUpdateSchema,
} from '@prism/shared';
import type { AnalyticsRepository } from '../db/repository.js';
import type { WorkspaceSettingsRepository } from '../db/workspaceSettingsRepository.js';

export function createWorkspaceSettingsRouter(
  workspaceSettingsRepo: WorkspaceSettingsRepository,
  analyticsRepo: AnalyticsRepository,
): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    res.json({ settings: workspaceSettingsRepo.getSettings() });
  });

  router.put('/', (req, res, next) => {
    try {
      const parsed = workspaceSettingsUpdateSchema.parse(req.body ?? {});
      const updated = workspaceSettingsRepo.updateSettings(parsed);
      res.json({ settings: updated });
    } catch (err) {
      next(err);
    }
  });

  router.get('/storage', (_req, res) => {
    res.json({ storage: workspaceSettingsRepo.getStorageUsage() });
  });

  router.post('/storage/cleanup', (req, res, next) => {
    try {
      const parsed = storageCleanupSchema.parse(req.body ?? {});
      const result = workspaceSettingsRepo.cleanupStorage(parsed);
      res.json({
        result,
        storage: workspaceSettingsRepo.getStorageUsage(),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/backup', (_req, res) => {
    const bundle = workspaceSettingsRepo.exportBackup(analyticsRepo);
    res.json({ backup: bundle });
  });

  router.post('/restore', (req, res, next) => {
    try {
      const payload =
        req.body && typeof req.body === 'object' && 'backup' in req.body
          ? (req.body as { backup: unknown }).backup
          : req.body;
      const parsed = workspaceBackupBundleSchema.parse(payload);
      const result = workspaceSettingsRepo.restoreBackup(analyticsRepo, {
        workspaceSettings: parsed.workspaceSettings,
        dashboards: parsed.dashboards.map((d) => ({
          name: d.name,
          description: d.description ?? null,
          globalFilters: d.globalFilters,
          widgets: d.widgets.map((w) => ({
            datasetId: w.datasetId,
            datasetName: w.datasetName,
            title: w.title,
            subtitle: w.subtitle ?? null,
            chartConfig: w.chartConfig,
            layout: w.layout,
          })),
        })),
      });
      res.json({
        result,
        settings: workspaceSettingsRepo.getSettings(),
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
