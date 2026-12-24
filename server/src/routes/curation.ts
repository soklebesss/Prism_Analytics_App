import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Router } from 'express';
import {
  curateFromDatasetSchema,
  type CurationJobEvent,
} from '@prism/shared';
import type { AppDatabase } from '../db/database.js';
import type { AiSettingsRepository } from '../db/aiSettingsRepository.js';
import type { CurationRepository } from '../db/curationRepository.js';
import type { RecipesRepository } from '../db/recipesRepository.js';
import type { CurationService } from '../services/curation/curationService.js';
import type { CurationJobQueue } from '../services/curation/jobQueue.js';
import { toAuditProviderId } from '../services/ai/providerRegistry.js';
import { exportCuratedParquetFile } from '../services/exportService.js';
import { cleanupDiskFiles, createDiskUpload } from '../utils/diskUpload.js';

export function createCurationRouter(
  appDb: AppDatabase,
  curationRepo: CurationRepository,
  curationService: CurationService,
  jobQueue?: CurationJobQueue,
  aiSettingsRepo?: AiSettingsRepository,
  recipesRepo?: RecipesRepository,
): Router {
  const router = Router();
  const curationUpload = createDiskUpload(appDb.dataDir, {
    fileSize: 200 * 1024 * 1024, // 200 MB per file (streamed to disk)
    files: 10,
  });

  router.post('/run', curationUpload.array('files', 10), async (req, res, next) => {
    const uploaded = (req.files as Express.Multer.File[] | undefined) ?? [];
    try {
      if (uploaded.length === 0) {
        res.status(400).json({
          error: 'Upload at least one file (CSV, Parquet, JSON, or Excel .xlsx) under field "files".',
        });
        return;
      }

      const datasetName =
        typeof req.body.name === 'string' && req.body.name.trim() ? req.body.name.trim() : undefined;
      const userInstructions =
        typeof req.body.userInstructions === 'string' && req.body.userInstructions.trim()
          ? req.body.userInstructions.trim()
          : undefined;
      const privacyModeOverride =
        req.body.privacyMode === 'true'
          ? true
          : req.body.privacyMode === 'false'
            ? false
            : undefined;
      const runAsync = req.query.async === 'true' || req.body.async === 'true';

      if (runAsync && jobQueue) {
        const jobId = `cur_${crypto.randomBytes(6).toString('hex')}`;
        const stageDir = path.join(os.tmpdir(), 'prism-async-uploads', jobId);
        fs.mkdirSync(stageDir, { recursive: true });
        const stagedFiles = uploaded.map((f, idx) => {
          const dest = path.join(stageDir, `${idx}_${path.basename(f.originalname).replace(/[^a-zA-Z0-9._-]/g, '_')}`);
          fs.copyFileSync(f.path, dest);
          return { originalName: f.originalname, filePath: dest };
        });

        const settings = aiSettingsRepo?.getResolvedSettings();
        curationRepo.createJob({
          jobId,
          providerUsed: settings ? toAuditProviderId(settings.provider) : 'custom',
          modelUsed: settings?.model ?? 'default',
          filesProcessed: stagedFiles.map((f) => f.originalName),
        });

        jobQueue.enqueue(
          jobId,
          async (ctx) => {
            try {
              const resObj = await curationService.runCurationJob({
                jobIdOverride: jobId,
                files: stagedFiles,
                datasetName,
                userInstructions,
                privacyModeOverride,
                ingestToAnalytics: true,
                signal: ctx.signal,
                onStage: (stage, message, extra) => ctx.emit(stage, message, extra),
              });
              return {
                audit_report: resObj.audit_report,
                datasetId: resObj.dataset?.id ?? null,
              };
            } finally {
              fs.rmSync(stageDir, { recursive: true, force: true });
            }
          },
          () => {
            curationRepo.updateStatus(jobId, 'cancelled');
            fs.rmSync(stageDir, { recursive: true, force: true });
          },
        );

        res.status(202).json({
          job_id: jobId,
          status: 'pending',
          events_url: `/api/curation/jobs/${jobId}/events`,
        });
        return;
      }

      const result = await curationService.runCurationJob({
        files: uploaded.map((f) => ({
          originalName: f.originalname,
          filePath: f.path,
        })),
        datasetName,
        userInstructions,
        privacyModeOverride,
        ingestToAnalytics: true,
      });

      const status = result.audit_report.status === 'failed' ? 422 : 201;
      res.status(status).json(result);
    } catch (err) {
      next(err);
    } finally {
      cleanupDiskFiles(uploaded);
    }
  });

  /**
   * Curate any existing workspace dataset (SQL, URL, Google Sheets, File, or Virtual)
   * using either AI Curation (sync or ?async=true) or a saved zero-token Recipe (`recipeId`).
   */
  router.post('/run-from-dataset/:datasetId', async (req, res, next) => {
    let stagedTempPath: string | null = null;
    try {
      const parsed = curateFromDatasetSchema.parse(req.body ?? {});
      const runAsync = req.query.async === 'true' || parsed.async === true;
      const staged = await curationService.stageDatasetSnapshotAsRawFile(req.params.datasetId);
      stagedTempPath = staged.tempFilePath;

      if (parsed.recipeId) {
        const recipe = recipesRepo?.get(parsed.recipeId);
        if (!recipe) {
          res.status(404).json({ error: 'Curation recipe not found.' });
          return;
        }
        const result = await curationService.runRecipeOnFiles({
          recipe,
          files: [{ originalName: staged.originalName, filePath: staged.tempFilePath }],
          datasetName: parsed.name || `${staged.datasetName} (${recipe.name})`,
          ingestToAnalytics: true,
        });
        const status = result.audit_report.status === 'failed' ? 422 : 201;
        res.status(status).json(result);
        return;
      }

      if (runAsync && jobQueue) {
        const jobId = `cur_${crypto.randomBytes(6).toString('hex')}`;
        const asyncTempPath = staged.tempFilePath;
        stagedTempPath = null; // Ownership transferred to queued task

        const settings = aiSettingsRepo?.getResolvedSettings();
        curationRepo.createJob({
          jobId,
          providerUsed: settings ? toAuditProviderId(settings.provider) : 'custom',
          modelUsed: settings?.model ?? 'default',
          filesProcessed: [staged.originalName],
        });

        jobQueue.enqueue(
          jobId,
          async (ctx) => {
            try {
              const resObj = await curationService.runCurationJob({
                jobIdOverride: jobId,
                files: [{ originalName: staged.originalName, filePath: asyncTempPath }],
                datasetName: parsed.name || `${staged.datasetName} (Curated)`,
                userInstructions: parsed.userInstructions,
                privacyModeOverride: parsed.privacyMode,
                ingestToAnalytics: true,
                signal: ctx.signal,
                onStage: (stage, message, extra) => ctx.emit(stage, message, extra),
              });
              return {
                audit_report: resObj.audit_report,
                datasetId: resObj.dataset?.id ?? null,
              };
            } finally {
              fs.rmSync(asyncTempPath, { force: true });
            }
          },
          () => {
            curationRepo.updateStatus(jobId, 'cancelled');
            fs.rmSync(asyncTempPath, { force: true });
          },
        );

        res.status(202).json({
          job_id: jobId,
          status: 'pending',
          events_url: `/api/curation/jobs/${jobId}/events`,
        });
        return;
      }

      const result = await curationService.runCurationJob({
        files: [{ originalName: staged.originalName, filePath: staged.tempFilePath }],
        datasetName: parsed.name || `${staged.datasetName} (Curated)`,
        userInstructions: parsed.userInstructions,
        privacyModeOverride: parsed.privacyMode,
        ingestToAnalytics: true,
      });
      const status = result.audit_report.status === 'failed' ? 422 : 201;
      res.status(status).json(result);
    } catch (err) {
      next(err);
    } finally {
      if (stagedTempPath) {
        fs.rmSync(stagedTempPath, { force: true });
      }
    }
  });

  router.get('/jobs', (req, res) => {
    const datasetId =
      typeof req.query.datasetId === 'string' && req.query.datasetId.trim()
        ? req.query.datasetId.trim()
        : undefined;
    res.json({ jobs: curationRepo.listJobs(datasetId) });
  });

  router.get('/datasets/:datasetId/audit', (req, res) => {
    const report = curationRepo.getLatestAuditForDataset(req.params.datasetId);
    if (!report) {
      res.status(404).json({ error: 'No curation audit report found for this dataset.' });
      return;
    }
    res.json({ audit_report: report });
  });

  router.get('/jobs/:jobId', (req, res) => {
    const report = curationRepo.getAuditReport(req.params.jobId);
    if (report) {
      res.json({ audit_report: report });
      return;
    }
    const summary = curationRepo.getJobSummary(req.params.jobId);
    if (summary) {
      res.json({ job: summary });
      return;
    }
    res.status(404).json({ error: 'Curation job not found.' });
  });

  router.get('/jobs/:jobId/events', (req, res) => {
    const jobId = req.params.jobId;
    const buffered = jobQueue?.getEvents(jobId) ?? [];
    const summary = curationRepo.getJobSummary(jobId);
    const report = curationRepo.getAuditReport(jobId);

    if (buffered.length === 0 && !summary && !report) {
      res.status(404).json({ error: 'Curation job not found.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeEvent = (evt: CurationJobEvent) => {
      if (res.writableEnded) return;
      res.write(`data: ${JSON.stringify(evt)}\n\n`);
    };

    for (const evt of buffered) {
      writeEvent(evt);
    }

    if (jobQueue?.isTerminal(jobId)) {
      res.end();
      return;
    }

    // If not actively tracked in memory, emit terminal snapshot from DB and close
    if (!jobQueue || buffered.length === 0) {
      if (report) {
        writeEvent({
          job_id: jobId,
          stage: report.status === 'failed' ? 'failed' : 'done',
          message:
            report.status === 'failed'
              ? report.error_summary || 'Curation failed.'
              : 'Curation completed.',
          timestamp: report.created_at || new Date().toISOString(),
          audit_report: report,
          dataset_id: report.dataset_id ?? null,
          error: report.error_summary ?? null,
        });
      } else if (summary) {
        writeEvent({
          job_id: jobId,
          stage: summary.status === 'cancelled' ? 'cancelled' : 'failed',
          message: `Job status: ${summary.status}`,
          timestamp: summary.updated_at,
        });
      }
      res.end();
      return;
    }

    const unsubscribe = jobQueue.subscribe(jobId, (evt) => {
      writeEvent(evt);
      if (evt.stage === 'done' || evt.stage === 'failed' || evt.stage === 'cancelled') {
        unsubscribe();
        if (!res.writableEnded) res.end();
      }
    });

    req.on('close', () => {
      unsubscribe();
    });
  });

  router.post('/jobs/:jobId/cancel', (req, res) => {
    const jobId = req.params.jobId;
    const outcome = jobQueue?.cancel(jobId) ?? { found: false, cancelled: false, state: 'unknown' };
    if (!outcome.found) {
      const summary = curationRepo.getJobSummary(jobId);
      if (!summary) {
        res.status(404).json({ error: 'Curation job not found.' });
        return;
      }
      res.json({ job_id: jobId, cancelled: summary.status === 'cancelled', status: summary.status });
      return;
    }
    if (outcome.cancelled) {
      curationRepo.updateStatus(jobId, 'cancelled');
    }
    res.json({ job_id: jobId, cancelled: outcome.cancelled, status: outcome.state });
  });

  router.get('/jobs/:jobId/script', (req, res) => {
    const script = curationService.getJobScript(req.params.jobId);
    if (!script) {
      res.status(404).json({ error: 'Generated curation script not found.' });
      return;
    }
    res.json(script);
  });

  router.get('/jobs/:jobId/export', async (req, res, next) => {
    try {
      const jobId = req.params.jobId;
      if (!/^cur_[a-f0-9]+$/i.test(jobId)) {
        res.status(400).json({ error: 'Invalid curation job ID.' });
        return;
      }
      const report = curationRepo.getAuditReport(jobId);
      if (!report || report.output_files.length === 0) {
        res.status(404).json({ error: 'No curated output files found for this job.' });
        return;
      }

      const curatedRoot = path.resolve(appDb.dataDir, 'curation', 'jobs', jobId, 'curated');
      if (!fs.existsSync(curatedRoot)) {
        res.status(404).json({ error: 'Curated output files are no longer on disk.' });
        return;
      }

      const candidates = fs
        .readdirSync(curatedRoot)
        .filter((f) => /\.(parquet|csv)$/i.test(f))
        .sort((a, b) => (a.endsWith('.parquet') ? -1 : b.endsWith('.parquet') ? 1 : a.localeCompare(b)));

      if (candidates.length === 0) {
        res.status(404).json({ error: 'No .parquet or .csv output found for this job.' });
        return;
      }

      const targetPath = path.resolve(curatedRoot, candidates[0]!);
      if (!targetPath.startsWith(curatedRoot)) {
        res.status(403).json({ error: 'Access denied.' });
        return;
      }

      const fmt = req.query.format === 'csv' ? 'csv' : 'parquet';
      const payload = await exportCuratedParquetFile(targetPath, fmt);
      res.setHeader('Content-Type', payload.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${payload.fileName}"`);
      res.send(payload.buffer);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
