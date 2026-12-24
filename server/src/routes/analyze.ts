import { Router } from 'express';
import {
  anomalyDetectionRequestSchema,
  correlationRequestSchema,
  forecastRequestSchema,
  keyDriversRequestSchema,
} from '@prism/shared';
import type { AnalyticsRepository } from '../db/repository.js';
import type { AnalyticsStatsService } from '../services/analyticsStatsService.js';

export function createAnalyzeRouter(
  repo: AnalyticsRepository,
  statsService: AnalyticsStatsService,
): Router {
  const router = Router();

  router.post('/:id/analyze/forecast', async (req, res, next) => {
    try {
      const stored = repo.getStoredDataset(req.params.id);
      if (!stored) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      const parsed = forecastRequestSchema.parse(req.body ?? {});
      const result = await statsService.forecast(stored, parsed);
      res.json({ result });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/analyze/drivers', async (req, res, next) => {
    try {
      const stored = repo.getStoredDataset(req.params.id);
      if (!stored) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      const parsed = keyDriversRequestSchema.parse(req.body ?? {});
      const result = await statsService.drivers(stored, parsed);
      res.json({ result });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/analyze/correlations', async (req, res, next) => {
    try {
      const stored = repo.getStoredDataset(req.params.id);
      if (!stored) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      const parsed = correlationRequestSchema.parse(req.body ?? {});
      const result = await statsService.correlations(stored, parsed);
      res.json({ result });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/analyze/anomalies', async (req, res, next) => {
    try {
      const stored = repo.getStoredDataset(req.params.id);
      if (!stored) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      const parsed = anomalyDetectionRequestSchema.parse(req.body ?? {});
      const result = await statsService.anomalies(stored, parsed);
      res.json({ result });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
