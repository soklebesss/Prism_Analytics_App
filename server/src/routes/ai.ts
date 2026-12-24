import { Router } from 'express';
import {
  askDataRequestSchema,
  briefingScheduleCreateSchema,
  generateBriefingRequestSchema,
} from '@prism/shared';
import type { BriefingsRepository } from '../db/briefingsRepository.js';
import type { AnalyticsRepository } from '../db/repository.js';
import type { AskDataService } from '../services/ai/askDataService.js';
import type { BriefingService } from '../services/ai/briefingService.js';

export function createAiRouter(
  repo: AnalyticsRepository,
  briefingsRepo: BriefingsRepository,
  askDataService: AskDataService,
  briefingService: BriefingService,
): Router {
  const router = Router();

  // ---- "Ask Your Data" Copilot ----
  router.post('/ask', async (req, res, next) => {
    try {
      const parsed = askDataRequestSchema.parse(req.body ?? {});
      const result = await askDataService.ask(parsed);
      res.json({ result });
    } catch (err) {
      next(err);
    }
  });

  // ---- Executive Briefings ----
  router.post('/dashboards/:id/briefing', async (req, res, next) => {
    try {
      const dash = repo.getDashboardDetail(req.params.id);
      if (!dash) {
        res.status(404).json({ error: 'Dashboard not found.' });
        return;
      }
      const parsed = generateBriefingRequestSchema.parse(req.body ?? {});
      const briefing = await briefingService.generateForDashboard(dash.id, parsed);
      res.status(201).json({ briefing });
    } catch (err) {
      next(err);
    }
  });

  router.get('/dashboards/:id/briefings', (req, res) => {
    const dash = repo.getDashboardDetail(req.params.id);
    if (!dash) {
      res.status(404).json({ error: 'Dashboard not found.' });
      return;
    }
    const briefings = briefingsRepo.listByDashboard(dash.id);
    res.json({ briefings });
  });

  router.delete('/briefings/:id', (req, res) => {
    const deleted = briefingsRepo.deleteBriefing(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Briefing not found.' });
      return;
    }
    res.status(204).end();
  });

  // ---- Scheduled Executive Briefings ----
  router.get('/briefing-schedules', (req, res) => {
    const dashboardId =
      typeof req.query.dashboardId === 'string' && req.query.dashboardId.trim()
        ? req.query.dashboardId.trim()
        : undefined;
    const schedules = briefingsRepo
      .listSchedules(dashboardId)
      .map((s) => briefingsRepo.toPublicSchedule(s));
    res.json({ schedules });
  });

  router.post('/briefing-schedules', (req, res, next) => {
    try {
      const parsed = briefingScheduleCreateSchema.parse(req.body ?? {});
      const dash = repo.getDashboardDetail(parsed.dashboardId);
      if (!dash) {
        res.status(404).json({ error: 'Dashboard not found.' });
        return;
      }
      const created = briefingsRepo.createSchedule(parsed);
      res.status(201).json({ schedule: briefingsRepo.toPublicSchedule(created) });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/briefing-schedules/:id', (req, res) => {
    const deleted = briefingsRepo.deleteSchedule(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Briefing schedule not found.' });
      return;
    }
    res.status(204).end();
  });

  router.post('/briefing-schedules/:id/run', async (req, res, next) => {
    try {
      const briefing = await briefingService.runScheduleNow(req.params.id);
      const sched = briefingsRepo.getSchedule(req.params.id);
      res.json({
        briefing,
        schedule: sched ? briefingsRepo.toPublicSchedule(sched) : null,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
