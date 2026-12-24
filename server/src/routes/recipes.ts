import fs from 'node:fs';
import { Router } from 'express';
import {
  curationRecipeCreateSchema,
  curationRecipeUpdateSchema,
  type RecipeKind,
} from '@prism/shared';
import type { AppDatabase } from '../db/database.js';
import type { RecipesRepository } from '../db/recipesRepository.js';
import type { CurationService } from '../services/curation/curationService.js';
import { compileRecipeStepsToScript } from '../services/curation/recipeCompiler.js';
import { cleanupDiskFiles, createDiskUpload } from '../utils/diskUpload.js';

export function createRecipesRouter(
  appDb: AppDatabase,
  recipesRepo: RecipesRepository,
  curationService: CurationService,
): Router {
  const router = Router();
  const recipeUpload = createDiskUpload(appDb.dataDir, {
    fileSize: 200 * 1024 * 1024,
    files: 10,
  });

  router.get('/', (_req, res) => {
    res.json({ recipes: recipesRepo.list() });
  });

  router.get('/:id', (req, res) => {
    const recipe = recipesRepo.get(req.params.id);
    if (!recipe) {
      res.status(404).json({ error: 'Curation recipe not found.' });
      return;
    }
    res.json({ recipe });
  });

  router.post('/', (req, res, next) => {
    try {
      const parsed = curationRecipeCreateSchema.parse(req.body);
      let kind: RecipeKind = parsed.kind ?? (parsed.steps && parsed.steps.length > 0 ? 'steps' : 'script');
      let scriptCode = parsed.scriptCode?.trim() ?? '';
      let sourceJobId: string | null = null;

      if (parsed.fromJobId) {
        const jobScript = curationService.getJobScript(parsed.fromJobId);
        if (!jobScript) {
          res.status(404).json({ error: `Verified script not found for curation job "${parsed.fromJobId}".` });
          return;
        }
        kind = 'script';
        scriptCode = jobScript.code;
        sourceJobId = parsed.fromJobId;
      } else if (kind === 'steps') {
        if (!parsed.steps || parsed.steps.length === 0) {
          res.status(400).json({ error: 'Provide at least one recipe step when kind is "steps".' });
          return;
        }
        scriptCode = compileRecipeStepsToScript(parsed.steps);
      } else if (!scriptCode) {
        res.status(400).json({
          error: 'Provide scriptCode, steps, or fromJobId to create a curation recipe.',
        });
        return;
      }

      const recipe = recipesRepo.create({
        name: parsed.name,
        description: parsed.description ?? null,
        kind,
        scriptCode,
        steps: parsed.steps ?? [],
        autoHealOnDrift: parsed.autoHealOnDrift,
        sourceJobId,
      });

      res.status(201).json({ recipe });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id', (req, res, next) => {
    try {
      const existing = recipesRepo.get(req.params.id);
      if (!existing) {
        res.status(404).json({ error: 'Curation recipe not found.' });
        return;
      }
      const parsed = curationRecipeUpdateSchema.parse(req.body);
      let nextScript = parsed.scriptCode;
      if (parsed.steps && parsed.steps.length > 0 && parsed.scriptCode === undefined) {
        nextScript = compileRecipeStepsToScript(parsed.steps);
      }

      const updated = recipesRepo.update(req.params.id, {
        name: parsed.name,
        description: parsed.description,
        scriptCode: nextScript,
        steps: parsed.steps,
        autoHealOnDrift: parsed.autoHealOnDrift,
        bumpVersion: nextScript !== undefined && nextScript !== existing.scriptCode,
      });

      res.json({ recipe: updated });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', (req, res) => {
    const deleted = recipesRepo.delete(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Curation recipe not found.' });
      return;
    }
    res.status(204).send();
  });

  /**
   * Executes a saved Curation Recipe on uploaded files (multipart `files`) OR on an existing
   * workspace dataset (`{ datasetId, name? }`) with 0 LLM tokens (unless autoHealOnDrift triggers).
   */
  router.post('/:id/run', recipeUpload.array('files', 10), async (req, res, next) => {
    const uploaded = (req.files as Express.Multer.File[] | undefined) ?? [];
    let stagedTempPath: string | null = null;
    try {
      const recipeId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      const recipe = recipeId ? recipesRepo.get(recipeId) : null;
      if (!recipe) {
        res.status(404).json({ error: 'Curation recipe not found.' });
        return;
      }

      const datasetName =
        typeof req.body?.name === 'string' && req.body.name.trim()
          ? req.body.name.trim()
          : undefined;
      const sourceDatasetId =
        typeof req.body?.datasetId === 'string' && req.body.datasetId.trim()
          ? req.body.datasetId.trim()
          : undefined;

      let inputFiles: Array<{ originalName: string; filePath: string }>;
      if (uploaded.length > 0) {
        inputFiles = uploaded.map((f) => ({ originalName: f.originalname, filePath: f.path }));
      } else if (sourceDatasetId) {
        const staged = await curationService.stageDatasetSnapshotAsRawFile(sourceDatasetId);
        stagedTempPath = staged.tempFilePath;
        inputFiles = [{ originalName: staged.originalName, filePath: staged.tempFilePath }];
      } else {
        res.status(400).json({
          error: 'Upload raw files under field "files" or provide "datasetId" to execute this recipe.',
        });
        return;
      }

      const result = await curationService.runRecipeOnFiles({
        recipe,
        files: inputFiles,
        datasetName,
        ingestToAnalytics: true,
      });

      const status = result.audit_report.status === 'failed' ? 422 : 201;
      res.status(status).json(result);
    } catch (err) {
      next(err);
    } finally {
      cleanupDiskFiles(uploaded);
      if (stagedTempPath) {
        fs.rmSync(stagedTempPath, { force: true });
      }
    }
  });

  return router;
}
