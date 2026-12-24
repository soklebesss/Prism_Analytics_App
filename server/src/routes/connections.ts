import { Router } from 'express';
import {
  savedConnectionCreateSchema,
  savedConnectionKindSchema,
  savedConnectionUpdateSchema,
  type SavedConnectionKind,
} from '@prism/shared';
import type { AppDatabase } from '../db/database.js';
import { buildRestAuthHeaders, type ConnectionsRepository } from '../db/connectionsRepository.js';
import { inspectSqlSource } from '../services/connectors/sqlConnector.js';
import { safeFetchWithRedirects } from '../utils/ssrfGuard.js';

export function createConnectionsRouter(
  appDb: AppDatabase,
  connectionsRepo: ConnectionsRepository,
): Router {
  const router = Router();

  router.get('/', (req, res) => {
    let kind: SavedConnectionKind | undefined;
    if (typeof req.query.kind === 'string' && req.query.kind.trim()) {
      const parsed = savedConnectionKindSchema.safeParse(req.query.kind.trim());
      if (parsed.success) kind = parsed.data;
    }
    res.json({ connections: connectionsRepo.list(kind) });
  });

  router.post('/', (req, res, next) => {
    try {
      const parsed = savedConnectionCreateSchema.parse(req.body);
      const created = connectionsRepo.create(parsed);
      res.status(201).json({ connection: created });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', (req, res) => {
    const conn = connectionsRepo.getPublic(req.params.id);
    if (!conn) {
      res.status(404).json({ error: 'Saved connection not found.' });
      return;
    }
    res.json({ connection: conn });
  });

  router.patch('/:id', (req, res, next) => {
    try {
      const parsed = savedConnectionUpdateSchema.parse(req.body);
      const updated = connectionsRepo.update(req.params.id, parsed);
      if (!updated) {
        res.status(404).json({ error: 'Saved connection not found.' });
        return;
      }
      res.json({ connection: updated });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', (req, res) => {
    const deleted = connectionsRepo.delete(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Saved connection not found.' });
      return;
    }
    res.status(204).send();
  });

  router.post('/:id/test', async (req, res) => {
    const stored = connectionsRepo.getStored(req.params.id);
    if (!stored) {
      res.status(404).json({ error: 'Saved connection not found.' });
      return;
    }
    const started = Date.now();
    try {
      if (stored.kind === 'postgres' || stored.kind === 'mysql' || stored.kind === 'sqlite') {
        const cfg = connectionsRepo.resolveSqlConfig(stored.id, {
          engine: stored.kind,
          mode: 'table' as const,
        });
        const inspected = await inspectSqlSource(cfg, appDb.dataDir);
        res.json({
          ok: true,
          latencyMs: Date.now() - started,
          detail: `Connected cleanly (${inspected.tables.length} tables/views visible).`,
        });
        return;
      }

      // REST API profile check
      const targetUrl = stored.decryptedConfig.baseUrl;
      if (!targetUrl) {
        res.json({
          ok: true,
          latencyMs: Date.now() - started,
          detail: 'REST API auth headers stored and encrypted (no Base URL configured to ping).',
        });
        return;
      }
      const headers = buildRestAuthHeaders(stored.decryptedConfig);
      const pingRes = await safeFetchWithRedirects(targetUrl, {
        method: 'GET',
        headers: {
          Accept: 'application/json, text/csv, */*',
          ...headers,
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!pingRes.ok) {
        res.json({
          ok: false,
          latencyMs: Date.now() - started,
          detail: `Endpoint responded with HTTP ${pingRes.status} (${pingRes.statusText}).`,
        });
        return;
      }
      res.json({
        ok: true,
        latencyMs: Date.now() - started,
        detail: `Endpoint reachable (HTTP ${pingRes.status}).`,
      });
    } catch (err) {
      res.json({
        ok: false,
        latencyMs: Date.now() - started,
        detail: err instanceof Error ? err.message : 'Connection test failed.',
      });
    }
  });

  return router;
}
