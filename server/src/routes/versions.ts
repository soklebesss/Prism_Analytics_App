import { Router } from 'express';
import type { AnalyticsRepository } from '../db/repository.js';
import type { VersionService } from '../services/versionService.js';

export function createVersionsRouter(
  repo: AnalyticsRepository,
  versionService: VersionService,
): Router {
  const router = Router();

  router.get('/:id/versions', (req, res) => {
    const ds = repo.getDatasetDetail(req.params.id);
    if (!ds) {
      res.status(404).json({ error: 'Dataset not found.' });
      return;
    }
    res.json({ versions: versionService.listVersions(ds.id) });
  });

  router.get('/:id/versions/diff', async (req, res, next) => {
    try {
      const ds = repo.getDatasetDetail(req.params.id);
      if (!ds) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      const fromId = typeof req.query.from === 'string' ? req.query.from.trim() : '';
      const toId = typeof req.query.to === 'string' ? req.query.to.trim() : '';
      if (!fromId || !toId) {
        res.status(400).json({ error: 'Query parameters "from" and "to" version IDs are required.' });
        return;
      }
      const diff = await versionService.diffVersions(ds.id, fromId, toId);
      res.json({ diff });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/versions/:versionId/rollback', async (req, res, next) => {
    try {
      const ds = repo.getDatasetDetail(req.params.id);
      if (!ds) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      const result = await versionService.rollbackToVersion(ds.id, req.params.versionId);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
