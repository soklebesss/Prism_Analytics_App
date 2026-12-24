import { Router } from 'express';
import {
  generateJoinSqlSchema,
  queryLabExecuteSchema,
  queryLabMaterializeSchema,
  queryLabPinSchema,
  relationshipCreateSchema,
  savedQueryCreateSchema,
  savedQueryUpdateSchema,
} from '@prism/shared';
import type { QueryLabRepository } from '../db/queryLabRepository.js';
import {
  type QueryLabService,
  validateDuckDbReadOnlySql,
} from '../services/queryLabService.js';

export function createQueryLabRouter(
  labRepo: QueryLabRepository,
  labService: QueryLabService,
): Router {
  const router = Router();

  router.get('/tables', (_req, res) => {
    res.json({ tables: labService.listTables() });
  });

  router.post('/execute', async (req, res, next) => {
    try {
      const parsed = queryLabExecuteSchema.parse(req.body);
      const result = await labService.executeSql(parsed);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/materialize', async (req, res, next) => {
    try {
      const parsed = queryLabMaterializeSchema.parse(req.body);
      const result = await labService.materializeAsVirtualDataset(parsed);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/pin', async (req, res, next) => {
    try {
      const parsed = queryLabPinSchema.parse(req.body);
      const result = await labService.pinQueryToDashboard(parsed);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  // ---- Saved Queries ----
  router.get('/saved', (_req, res) => {
    res.json({ queries: labRepo.listSavedQueries() });
  });

  router.post('/saved', (req, res, next) => {
    try {
      const parsed = savedQueryCreateSchema.parse(req.body);
      const cleanedSql = validateDuckDbReadOnlySql(parsed.sql);
      const query = labRepo.createSavedQuery({ ...parsed, sql: cleanedSql });
      res.status(201).json({ query });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/saved/:id', (req, res, next) => {
    try {
      const parsed = savedQueryUpdateSchema.parse(req.body);
      const patch = parsed.sql
        ? { ...parsed, sql: validateDuckDbReadOnlySql(parsed.sql) }
        : parsed;
      const updated = labRepo.updateSavedQuery(req.params.id, patch);
      if (!updated) {
        res.status(404).json({ error: 'Saved query not found.' });
        return;
      }
      res.json({ query: updated });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/saved/:id', (req, res) => {
    const deleted = labRepo.deleteSavedQuery(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Saved query not found.' });
      return;
    }
    res.status(204).send();
  });

  // ---- Semantic Relationships ----
  router.get('/relationships', (_req, res) => {
    res.json({ relationships: labService.listRelationships() });
  });

  router.post('/relationships', (req, res, next) => {
    try {
      const parsed = relationshipCreateSchema.parse(req.body);
      const relationship = labService.createRelationship(parsed);
      res.status(201).json({ relationship });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/relationships/:id', (req, res) => {
    const deleted = labRepo.deleteRelationship(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Relationship not found.' });
      return;
    }
    res.status(204).send();
  });

  router.post('/relationships/suggest', async (_req, res, next) => {
    try {
      const suggestions = await labService.suggestRelationships();
      res.json({ suggestions });
    } catch (err) {
      next(err);
    }
  });

  router.post('/relationships/generate-sql', (req, res, next) => {
    try {
      const parsed = generateJoinSqlSchema.parse(req.body);
      const sql = labService.generateJoinSql(parsed.relationshipIds);
      res.json({ sql });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
