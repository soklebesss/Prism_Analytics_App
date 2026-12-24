import { Router } from 'express';
import {
  alertRuleCreateSchema,
  alertRuleUpdateSchema,
  refreshScheduleCreateSchema,
  refreshScheduleUpdateSchema,
} from '@prism/shared';
import type { AutomationRepository } from '../db/automationRepository.js';
import type { RecipesRepository } from '../db/recipesRepository.js';
import type { AnalyticsRepository } from '../db/repository.js';
import type { AlertService } from '../services/alertService.js';
import type { SchedulerService } from '../services/schedulerService.js';

export function createAutomationRouter(
  repo: AnalyticsRepository,
  autoRepo: AutomationRepository,
  recipesRepo: RecipesRepository,
  schedulerService: SchedulerService,
  alertService: AlertService,
): Router {
  const router = Router();

  // ---- Scheduled Refreshes ----

  router.get('/schedules', (req, res) => {
    const datasetId =
      typeof req.query.datasetId === 'string' && req.query.datasetId.trim()
        ? req.query.datasetId.trim()
        : undefined;
    res.json({ schedules: autoRepo.listSchedules(datasetId) });
  });

  router.post('/schedules', (req, res, next) => {
    try {
      const parsed = refreshScheduleCreateSchema.parse(req.body);
      const ds = repo.getStoredDataset(parsed.datasetId);
      if (!ds) {
        res.status(404).json({ error: 'Target dataset not found.' });
        return;
      }
      if (ds.sourceType === 'file') {
        res.status(400).json({
          error:
            'Uploaded local file datasets cannot be auto-refreshed on a schedule. Choose a URL, Google Sheet, SQL, or Virtual Query Lab dataset.',
        });
        return;
      }
      if (parsed.recipeId && !recipesRepo.get(parsed.recipeId)) {
        res.status(404).json({ error: 'Selected curation recipe not found.' });
        return;
      }
      const schedule = autoRepo.createSchedule(parsed);
      res.status(201).json({ schedule });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/schedules/:id', (req, res, next) => {
    try {
      const parsed = refreshScheduleUpdateSchema.parse(req.body);
      if (parsed.recipeId && !recipesRepo.get(parsed.recipeId)) {
        res.status(404).json({ error: 'Selected curation recipe not found.' });
        return;
      }
      const updated = autoRepo.updateSchedule(req.params.id, parsed);
      if (!updated) {
        res.status(404).json({ error: 'Refresh schedule not found.' });
        return;
      }
      res.json({ schedule: updated });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/schedules/:id', (req, res) => {
    const deleted = autoRepo.deleteSchedule(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Refresh schedule not found.' });
      return;
    }
    res.status(204).send();
  });

  router.post('/schedules/:id/run', async (req, res, next) => {
    try {
      const result = await schedulerService.runScheduleNow(req.params.id);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/schedules/:id/runs', (req, res) => {
    const existing = autoRepo.getSchedule(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Refresh schedule not found.' });
      return;
    }
    res.json({ runs: autoRepo.listScheduleRuns(req.params.id) });
  });

  // ---- Metric Alerts & Drift Watchers ----

  router.get('/alerts', (req, res) => {
    const datasetId =
      typeof req.query.datasetId === 'string' && req.query.datasetId.trim()
        ? req.query.datasetId.trim()
        : undefined;
    const rules = autoRepo.listAlertRules(datasetId).map((r) => autoRepo.toPublicAlertRule(r));
    res.json({ rules });
  });

  router.get('/alerts/events', (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const ruleId =
      typeof req.query.ruleId === 'string' && req.query.ruleId.trim()
        ? req.query.ruleId.trim()
        : undefined;
    res.json({ events: autoRepo.listAlertEvents(limit, ruleId) });
  });

  router.post('/alerts', (req, res, next) => {
    try {
      const parsed = alertRuleCreateSchema.parse(req.body);
      const ds = repo.getStoredDataset(parsed.datasetId);
      if (!ds) {
        res.status(404).json({ error: 'Target dataset not found.' });
        return;
      }
      if (parsed.channel.type.startsWith('webhook_')) {
        const url = parsed.channel.webhookUrl?.trim();
        if (!url || !/^https?:\/\//i.test(url)) {
          res.status(400).json({ error: 'A valid http:// or https:// webhook URL is required.' });
          return;
        }
      }
      const created = autoRepo.createAlertRule(parsed);
      res.status(201).json({ rule: autoRepo.toPublicAlertRule(created) });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/alerts/:id', (req, res, next) => {
    try {
      const parsed = alertRuleUpdateSchema.parse(req.body);
      const updated = autoRepo.updateAlertRule(req.params.id, parsed);
      if (!updated) {
        res.status(404).json({ error: 'Alert rule not found.' });
        return;
      }
      res.json({ rule: autoRepo.toPublicAlertRule(updated) });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/alerts/:id', (req, res) => {
    const deleted = autoRepo.deleteAlertRule(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Alert rule not found.' });
      return;
    }
    res.status(204).send();
  });

  router.post('/alerts/:id/evaluate', async (req, res, next) => {
    try {
      const force = req.query.force === 'true' || req.body?.force === true;
      const result = await alertService.evaluateRule(req.params.id, { force });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
