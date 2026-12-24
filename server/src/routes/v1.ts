import fs from 'node:fs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  chartQueryRequestSchema,
  datasetExportFormatSchema,
  datasetPushJsonSchema,
  type ApiTokenScope,
  type DatasetPushMode,
} from '@prism/shared';
import {
  hasRequiredScope,
  type ApiTokensRepository,
  type VerifiedApiToken,
} from '../db/apiTokensRepository.js';
import type { AppDatabase } from '../db/database.js';
import type { RecipesRepository } from '../db/recipesRepository.js';
import type { AnalyticsRepository } from '../db/repository.js';
import type { AlertService } from '../services/alertService.js';
import {
  detectFileType,
  parseUploadedFilePath,
} from '../services/connectors/fileConnector.js';
import type { CurationService } from '../services/curation/curationService.js';
import { exportDatasetToFormat } from '../services/exportService.js';
import type { IngestionService } from '../services/ingestion.js';
import { executeChartQueryAsync } from '../services/queryEngine.js';
import { cleanupDiskFile, createDiskUpload } from '../utils/diskUpload.js';

interface AuthenticatedRequest extends Request {
  apiToken?: VerifiedApiToken;
}

function extractRawBearerToken(req: Request): string | null {
  const auth = req.header('authorization') ?? '';
  if (/^bearer\s+/i.test(auth)) {
    return auth.replace(/^bearer\s+/i, '').trim() || null;
  }
  const apiKeyHeader = req.header('x-api-key');
  if (apiKeyHeader && apiKeyHeader.trim()) {
    return apiKeyHeader.trim();
  }
  return null;
}

function getParamId(val: string | string[] | undefined): string {
  return Array.isArray(val) ? (val[0] ?? '') : (val ?? '');
}

export function createV1Router(
  appDb: AppDatabase,
  repo: AnalyticsRepository,
  tokensRepo: ApiTokensRepository,
  ingestion: IngestionService,
  recipesRepo: RecipesRepository,
  curationService: CurationService,
  alertService: AlertService,
): Router {
  const router = Router();
  const upload = createDiskUpload(appDb.dataDir, { fileSize: 100 * 1024 * 1024 });

  function requireScope(scope: ApiTokenScope) {
    return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
      const raw = extractRawBearerToken(req);
      if (!raw) {
        res.status(401).json({
          error: 'Missing API token. Provide "Authorization: Bearer prism_pk_..." or "X-API-Key".',
        });
        return;
      }
      const verified = tokensRepo.verifyBearerToken(raw);
      if (!verified) {
        res.status(401).json({ error: 'Invalid, expired, or revoked API token.' });
        return;
      }
      if (!hasRequiredScope(verified.scopes, scope)) {
        res.status(403).json({
          error: `API token "${verified.name}" lacks required scope "${scope}".`,
        });
        return;
      }
      req.apiToken = verified;
      next();
    };
  }

  // ---- Datasets (read) ----
  router.get('/datasets', requireScope('read'), (_req, res) => {
    res.json({ datasets: repo.listDatasets() });
  });

  router.get('/datasets/:id', requireScope('read'), (req, res) => {
    const ds = repo.getDatasetDetail(getParamId(req.params.id));
    if (!ds) {
      res.status(404).json({ error: 'Dataset not found.' });
      return;
    }
    res.json({ dataset: ds });
  });

  // ---- Programmatic Query (read) ----
  router.post('/datasets/:id/query', requireScope('read'), async (req, res, next) => {
    try {
      const stored = repo.getStoredDataset(getParamId(req.params.id));
      if (!stored) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      const parsed = chartQueryRequestSchema.parse(req.body ?? {});
      const result = await executeChartQueryAsync(appDb, stored, parsed);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  // ---- Programmatic Export (read) ----
  router.get('/datasets/:id/export', requireScope('read'), async (req, res, next) => {
    try {
      const stored = repo.getStoredDataset(getParamId(req.params.id));
      if (!stored) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      const fmt = datasetExportFormatSchema.parse(
        typeof req.query.format === 'string' ? req.query.format.toLowerCase() : 'csv',
      );
      const exported = await exportDatasetToFormat(appDb, stored, fmt);
      res.setHeader('Content-Type', exported.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${exported.fileName}"`);
      res.send(exported.buffer);
    } catch (err) {
      next(err);
    }
  });

  // ---- Programmatic Push (write): JSON body OR multipart file (CSV/JSON/Parquet/XLSX), replace or append ----
  router.post(
    '/datasets/:id/push',
    requireScope('write'),
    upload.single('file'),
    async (req, res, next) => {
      try {
        const datasetId = getParamId(req.params.id);
        const stored = repo.getStoredDataset(datasetId);
        if (!stored) {
          res.status(404).json({ error: 'Dataset not found.' });
          return;
        }

        const rawMode =
          (typeof req.query.mode === 'string' ? req.query.mode : undefined) ??
          (typeof req.body?.mode === 'string' ? req.body.mode : undefined) ??
          'replace';
        const mode: DatasetPushMode = rawMode === 'append' ? 'append' : 'replace';

        let updatedDataset;
        let rowsPushed = 0;

        if (req.file) {
          const detectedType = detectFileType(req.file.originalname);
          if (detectedType === 'parquet') {
            if (mode === 'append') {
              const out = await ingestion.appendParquetToDataset(datasetId, req.file.path, {
                note: `Push API v1 append (${req.file.originalname})`,
              });
              updatedDataset = out.dataset;
              rowsPushed = out.rowsPushed;
            } else {
              updatedDataset = await ingestion.replaceDatasetFromParquet(datasetId, req.file.path, {
                trigger: 'replace',
                sourceSummary: `${stored.name} • Push API v1 (${req.file.originalname})`,
              });
              rowsPushed = updatedDataset.rowCount;
            }
          } else {
            const parsed = await parseUploadedFilePath(req.file.originalname, req.file.path);
            rowsPushed = parsed.rows.length;
            if (mode === 'append') {
              updatedDataset = await ingestion.appendRowsToDataset(datasetId, parsed.rows, {
                note: `Push API v1 append (${req.file.originalname})`,
              });
            } else {
              updatedDataset = ingestion.replaceDatasetRows(datasetId, parsed.rows, {
                sourceSummary: `${stored.name} • Push API v1 (${req.file.originalname})`,
              });
              await ingestion.captureVersionIfEnabled(
                datasetId,
                'replace',
                `Push API v1 replace (${req.file.originalname})`,
              );
            }
          }
        } else {
          // JSON payload: accept either { mode, rows: [...] } or raw array [...]
          const bodyObj = Array.isArray(req.body)
            ? { mode, rows: req.body }
            : { mode, ...(req.body ?? {}) };
          const parsed = datasetPushJsonSchema.parse(bodyObj);
          rowsPushed = parsed.rows.length;

          if (parsed.mode === 'append') {
            updatedDataset = await ingestion.appendRowsToDataset(datasetId, parsed.rows, {
              note: `Push API v1 append (${rowsPushed} JSON rows)`,
            });
          } else {
            updatedDataset = ingestion.replaceDatasetRows(datasetId, parsed.rows, {
              sourceSummary: `${stored.name} • Push API v1 (JSON)`,
            });
            await ingestion.captureVersionIfEnabled(
              datasetId,
              'replace',
              `Push API v1 replace (${rowsPushed} JSON rows)`,
            );
          }
        }

        // Fire Phase 7 alerts non-fatally after programmatic push
        try {
          await alertService.evaluateDatasetAlerts(datasetId);
        } catch {
          // non-fatal
        }

        res.json({
          dataset: updatedDataset,
          mode,
          rowsPushed,
          totalRows: updatedDataset.rowCount,
        });
      } catch (err) {
        next(err);
      } finally {
        cleanupDiskFile(req.file?.path);
      }
    },
  );

  // ---- Programmatic Recipe Execution (curate) ----
  router.post(
    '/recipes/:id/run',
    requireScope('curate'),
    upload.array('files', 10),
    async (req, res, next) => {
      const uploadedFiles = (req.files as Express.Multer.File[] | undefined) ?? [];
      let stagedTempPath: string | null = null;
      try {
        const recipe = recipesRepo.get(getParamId(req.params.id));
        if (!recipe) {
          res.status(404).json({ error: 'Curation recipe not found.' });
          return;
        }
        const customName =
          typeof req.body?.name === 'string' && req.body.name.trim()
            ? req.body.name.trim()
            : undefined;
        const sourceDatasetId =
          typeof req.body?.datasetId === 'string' && req.body.datasetId.trim()
            ? req.body.datasetId.trim()
            : undefined;

        let filesInput: Array<{ originalName: string; filePath: string }> = [];
        if (uploadedFiles.length > 0) {
          filesInput = uploadedFiles.map((f) => ({
            originalName: f.originalname,
            filePath: f.path,
          }));
        } else if (sourceDatasetId) {
          const staged = await curationService.stageDatasetSnapshotAsRawFile(sourceDatasetId);
          stagedTempPath = staged.tempFilePath;
          filesInput = [{ originalName: staged.originalName, filePath: staged.tempFilePath }];
        } else {
          res.status(400).json({ error: 'Provide either multipart "files" or a "datasetId".' });
          return;
        }

        const result = await curationService.runRecipeOnFiles({
          recipe,
          files: filesInput,
          datasetName: customName,
          ingestToAnalytics: true,
        });

        const statusCode = result.audit_report.status === 'failed' ? 422 : 201;
        res.status(statusCode).json(result);
      } catch (err) {
        next(err);
      } finally {
        for (const f of uploadedFiles) cleanupDiskFile(f.path);
        if (stagedTempPath) fs.rmSync(stagedTempPath, { force: true });
      }
    },
  );

  // ---- Programmatic AI Curation Run (curate) ----
  router.post(
    '/curation/run',
    requireScope('curate'),
    upload.array('files', 10),
    async (req, res, next) => {
      const uploadedFiles = (req.files as Express.Multer.File[] | undefined) ?? [];
      try {
        if (uploadedFiles.length === 0) {
          res.status(400).json({ error: 'Upload at least one file under the "files" field.' });
          return;
        }
        const customName =
          typeof req.body?.name === 'string' && req.body.name.trim()
            ? req.body.name.trim()
            : undefined;
        const userInstructions =
          typeof req.body?.userInstructions === 'string' && req.body.userInstructions.trim()
            ? req.body.userInstructions.trim()
            : undefined;
        const privacyMode =
          req.body?.privacyMode === 'true' || req.body?.privacyMode === true ? true : undefined;

        const result = await curationService.runCurationJob({
          files: uploadedFiles.map((f) => ({ originalName: f.originalname, filePath: f.path })),
          datasetName: customName,
          userInstructions,
          privacyModeOverride: privacyMode,
          ingestToAnalytics: true,
        });

        const statusCode = result.audit_report.status === 'failed' ? 422 : 201;
        res.status(statusCode).json(result);
      } catch (err) {
        next(err);
      } finally {
        for (const f of uploadedFiles) cleanupDiskFile(f.path);
      }
    },
  );

  return router;
}
