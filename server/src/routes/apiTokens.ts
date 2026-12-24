import { Router } from 'express';
import { createApiTokenSchema } from '@prism/shared';
import type { ApiTokensRepository } from '../db/apiTokensRepository.js';

export function createApiTokensRouter(tokensRepo: ApiTokensRepository): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    res.json({ tokens: tokensRepo.list() });
  });

  router.post('/', (req, res, next) => {
    try {
      const parsed = createApiTokenSchema.parse(req.body ?? {});
      const created = tokensRepo.create(parsed);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/revoke', (req, res) => {
    const ok = tokensRepo.revoke(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'API token not found or already revoked.' });
      return;
    }
    res.json({ ok: true });
  });

  router.delete('/:id', (req, res) => {
    const ok = tokensRepo.delete(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'API token not found.' });
      return;
    }
    res.status(204).end();
  });

  return router;
}
