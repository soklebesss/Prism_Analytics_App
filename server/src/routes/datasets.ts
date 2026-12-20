import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import {
  chartQueryRequestSchema,
  sqlConnectRequestSchema,
  sqlConnectionBaseSchema,
  sqlPreviewRequestSchema,
  updateDatasetSchema,
  urlConnectRequestSchema,
  urlPreviewRequestSchema,
  type SqlSourceConfig,
  type UrlSourceConfig,
} from '@prism/shared';
import type { AppDatabase } from '../db/database.js';
import type { AnalyticsRepository } from '../db/repository.js';
import type { IngestionService } from '../services/ingestion.js';
import { inspectUploadedFile, parseUploadedFile } from '../services/connectors/fileConnector.js';
import { fetchUrlData, previewUrlData } from '../services/connectors/urlConnector.js';
import {
  buildSqlSourceSummary,
  fetchSqlSource,
  inspectSqlSource,
  previewSqlSource,
} from '../services/connectors/sqlConnector.js';
import { executeChartQuery, getColumnValues, getDatasetRows } from '../services/queryEngine.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 }, // 50 MB
});

export function createDatasetsRouter(
  appDb: AppDatabase,
  repo: AnalyticsRepository,
  ingestion: IngestionService,
): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    res.json({ datasets: repo.listDatasets() });
  });

  router.post('/upload/inspect', upload.single('file'), async (req, res, next) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Please select a CSV, Excel (.xlsx), or JSON file.' });
        return;
      }
      const sheetName = typeof req.body.sheetName === 'string' && req.body.sheetName ? req.body.sheetName : undefined;
      const jsonPath = typeof req.body.jsonPath === 'string' && req.body.jsonPath ? req.body.jsonPath : undefined;
      const delimiter = typeof req.body.delimiter === 'string' && req.body.delimiter ? req.body.delimiter : undefined;

      const preview = await inspectUploadedFile(req.file.originalname, req.file.buffer, {
        sheetName,
        jsonPath,
        delimiter,
      });
      res.json(preview);
    } catch (err) {
      next(err);
    }
  });

  router.post('/upload', upload.single('file'), async (req, res, next) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Please upload a CSV, Excel (.xlsx), or JSON file.' });
        return;
      }

      const sheetName = typeof req.body.sheetName === 'string' && req.body.sheetName ? req.body.sheetName : undefined;
      const jsonPath = typeof req.body.jsonPath === 'string' && req.body.jsonPath ? req.body.jsonPath : undefined;
      const delimiter = typeof req.body.delimiter === 'string' && req.body.delimiter ? req.body.delimiter : undefined;
      const customName = typeof req.body.name === 'string' ? req.body.name.trim() : '';
      const description = typeof req.body.description === 'string' ? req.body.description.trim() : undefined;

      const parsed = await parseUploadedFile(req.file.originalname, req.file.buffer, {
        sheetName,
        jsonPath,
        delimiter,
      });

      const fallbackName = path.parse(req.file.originalname).name || 'Uploaded Dataset';
      const datasetName = customName || (parsed.selectedSheet ? `${fallbackName} (${parsed.selectedSheet})` : fallbackName);
      const summary =
        parsed.fileType === 'xlsx' && parsed.selectedSheet
          ? `${req.file.originalname} • Sheet: ${parsed.selectedSheet}`
          : req.file.originalname;

      const dataset = ingestion.createDatasetFromRows({
        name: datasetName,
        description,
        sourceType: 'file',
        sourceSubtype: parsed.fileType,
        sourceConfig: {
          originalFileName: req.file.originalname,
          fileType: parsed.fileType,
          sheetName: parsed.selectedSheet,
          jsonPath,
          delimiter: parsed.delimiter,
        },
        sourceSummary: summary,
        rawRows: parsed.rows,
      });

      res.status(201).json({ dataset });
    } catch (err) {
      next(err);
    }
  });

  router.post('/url/preview', async (req, res, next) => {
    try {
      const parsed = urlPreviewRequestSchema.parse(req.body);
      const preview = await previewUrlData(parsed);
      res.json(preview);
    } catch (err) {
      next(err);
    }
  });

  router.post('/url', async (req, res, next) => {
    try {
      const parsed = urlConnectRequestSchema.parse(req.body);
      const cfg: UrlSourceConfig = {
        url: parsed.url,
        format: parsed.format,
        jsonPath: parsed.jsonPath || undefined,
        headers: parsed.headers,
        maxRows: parsed.maxRows,
      };
      const fetched = await fetchUrlData(cfg);
      const host = new URL(parsed.url).hostname;
      const summary = fetched.isGoogleSheet
        ? `Google Sheet • ${host}`
        : `URL (${fetched.detectedFormat.toUpperCase()}) • ${host}`;

      const dataset = ingestion.createDatasetFromRows({
        name: parsed.name,
        description: parsed.description,
        sourceType: 'url',
        sourceSubtype: fetched.sourceSubtype,
        sourceConfig: {
          ...cfg,
          resolvedUrl: fetched.resolvedUrl,
          isGoogleSheet: fetched.isGoogleSheet,
        },
        sourceSummary: summary,
        rawRows: fetched.rows,
      });

      res.status(201).json({ dataset });
    } catch (err) {
      next(err);
    }
  });

  router.post('/sql/upload-sqlite', upload.single('file'), async (req, res, next) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Please select a .sqlite or .db file.' });
        return;
      }
      const ext = path.extname(req.file.originalname).toLowerCase();
      if (!['.sqlite', '.sqlite3', '.db'].includes(ext)) {
        res.status(400).json({ error: 'Expected a .sqlite, .sqlite3, or .db file.' });
        return;
      }

      const uploadsDir = path.join(appDb.dataDir, 'uploads');
      fs.mkdirSync(uploadsDir, { recursive: true });
      const storedName = `${crypto.randomBytes(10).toString('hex')}${ext}`;
      const fullPath = path.join(uploadsDir, storedName);
      fs.writeFileSync(fullPath, req.file.buffer);

      try {
        const { tables } = await inspectSqlSource(
          { engine: 'sqlite', uploadedSqliteFile: storedName, mode: 'table' },
          appDb.dataDir,
        );
        res.json({
          uploadedSqliteFile: storedName,
          originalFileName: req.file.originalname,
          tables,
        });
      } catch (err) {
        fs.rmSync(fullPath, { force: true });
        throw err;
      }
    } catch (err) {
      next(err);
    }
  });

  router.post('/sql/inspect', async (req, res, next) => {
    try {
      const parsed = sqlConnectionBaseSchema.parse(req.body);
      const cfg: SqlSourceConfig = { ...parsed, mode: 'table' };
      const result = await inspectSqlSource(cfg, appDb.dataDir);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/sql/preview', async (req, res, next) => {
    try {
      const parsed = sqlPreviewRequestSchema.parse(req.body);
      const preview = await previewSqlSource(parsed, appDb.dataDir);
      res.json(preview);
    } catch (err) {
      next(err);
    }
  });

  router.post('/sql', async (req, res, next) => {
    try {
      const parsed = sqlConnectRequestSchema.parse(req.body);
      const cfg: SqlSourceConfig = {
        engine: parsed.engine,
        connectionString: parsed.connectionString || undefined,
        host: parsed.host || undefined,
        port: parsed.port,
        database: parsed.database || undefined,
        user: parsed.user || undefined,
        password: parsed.password,
        ssl: parsed.ssl,
        sqlitePath: parsed.sqlitePath || undefined,
        uploadedSqliteFile: parsed.uploadedSqliteFile || undefined,
        mode: parsed.mode,
        schemaName: parsed.schemaName || undefined,
        tableName: parsed.tableName || undefined,
        sqlQuery: parsed.sqlQuery || undefined,
        maxRows: parsed.maxRows,
      };

      const rows = await fetchSqlSource(cfg, appDb.dataDir);
      const dataset = ingestion.createDatasetFromRows({
        name: parsed.name,
        description: parsed.description,
        sourceType: 'sql',
        sourceSubtype: cfg.engine,
        sourceConfig: cfg as unknown as Record<string, unknown>,
        sourceSummary: buildSqlSourceSummary(cfg),
        rawRows: rows,
      });

      res.status(201).json({ dataset });
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', (req, res) => {
    const dataset = repo.getDatasetDetail(req.params.id);
    if (!dataset) {
      res.status(404).json({ error: 'Dataset not found.' });
      return;
    }
    res.json({ dataset });
  });

  router.patch('/:id', (req, res, next) => {
    try {
      const parsed = updateDatasetSchema.parse(req.body);
      const updated = repo.updateDatasetMeta(req.params.id, parsed);
      if (!updated) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      res.json({ dataset: updated });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', (req, res) => {
    const stored = repo.getStoredDataset(req.params.id);
    if (!stored) {
      res.status(404).json({ error: 'Dataset not found.' });
      return;
    }
    const uploadedSqlite = stored.decryptedSourceConfig.uploadedSqliteFile;
    repo.deleteDataset(req.params.id);

    if (typeof uploadedSqlite === 'string' && uploadedSqlite) {
      const remaining = repo.listDatasets();
      const stillReferenced = remaining.some((d) => {
        const s = repo.getStoredDataset(d.id);
        return s?.decryptedSourceConfig.uploadedSqliteFile === uploadedSqlite;
      });
      if (!stillReferenced) {
        const fullPath = path.join(appDb.dataDir, 'uploads', path.basename(uploadedSqlite));
        fs.rmSync(fullPath, { force: true });
      }
    }

    res.status(204).send();
  });

  router.post('/:id/replace-file', upload.single('file'), async (req, res, next) => {
    try {
      const datasetId = String(req.params.id ?? '');
      const existing = repo.getStoredDataset(datasetId);
      if (!existing) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      if (!req.file) {
        res.status(400).json({ error: 'Please upload a replacement CSV, Excel (.xlsx), or JSON file.' });
        return;
      }

      const sheetName = typeof req.body.sheetName === 'string' && req.body.sheetName ? req.body.sheetName : undefined;
      const jsonPath = typeof req.body.jsonPath === 'string' && req.body.jsonPath ? req.body.jsonPath : undefined;

      const parsed = await parseUploadedFile(req.file.originalname, req.file.buffer, {
        sheetName,
        jsonPath,
      });

      const summary =
        parsed.fileType === 'xlsx' && parsed.selectedSheet
          ? `${req.file.originalname} • Sheet: ${parsed.selectedSheet}`
          : req.file.originalname;

      const dataset = ingestion.replaceDatasetRows(existing.id, parsed.rows, {
        sourceSummary: summary,
        sourceConfig: {
          originalFileName: req.file.originalname,
          fileType: parsed.fileType,
          sheetName: parsed.selectedSheet,
          jsonPath,
          delimiter: parsed.delimiter,
        },
      });
      res.json({ dataset });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/refresh', async (req, res, next) => {
    try {
      const dataset = await ingestion.refreshDataset(req.params.id);
      res.json({ dataset });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/query', (req, res, next) => {
    try {
      const dataset = repo.getStoredDataset(req.params.id);
      if (!dataset) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      const parsed = chartQueryRequestSchema.parse(req.body);
      const result = executeChartQuery(appDb, dataset, parsed);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/rows', (req, res, next) => {
    try {
      const dataset = repo.getStoredDataset(req.params.id);
      if (!dataset) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      const page = Number(req.query.page ?? 1) || 1;
      const pageSize = Number(req.query.pageSize ?? 50) || 50;
      const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy : undefined;
      const sortDir = req.query.sortDir === 'desc' ? 'desc' : 'asc';
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;

      const result = getDatasetRows(appDb, dataset, { page, pageSize, sortBy, sortDir, search });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/columns/:col/values', (req, res, next) => {
    try {
      const dataset = repo.getStoredDataset(req.params.id);
      if (!dataset) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const values = getColumnValues(appDb, dataset, req.params.col, search);
      res.json(values);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
