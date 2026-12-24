import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import {
  chartQueryRequestSchema,
  datasetColumnMetadataUpdateSchema,
  datasetExportFormatSchema,
  datasetMetricCreateSchema,
  datasetMetricUpdateSchema,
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
import type { ConnectionsRepository } from '../db/connectionsRepository.js';
import { MetricsRepository } from '../db/metricsRepository.js';
import type { AnalyticsRepository } from '../db/repository.js';
import type { IngestionService } from '../services/ingestion.js';
import type { VersionService } from '../services/versionService.js';
import {
  detectFileType,
  exportDuckDbTableToTempParquet,
  inspectUploadedFilePath,
  parseUploadedFilePath,
} from '../services/connectors/fileConnector.js';
import { getSharedDuckDbWorker } from '../services/duckdbBridge.js';
import { exportDatasetToFormat } from '../services/exportService.js';
import { cleanupDiskFile, createDiskUpload } from '../utils/diskUpload.js';
import { fetchUrlData, previewUrlData } from '../services/connectors/urlConnector.js';
import {
  buildSqlSourceSummary,
  fetchSqlSource,
  inspectSqlSource,
  previewSqlSource,
} from '../services/connectors/sqlConnector.js';
import {
  executeChartQueryAsync,
  getColumnValuesAsync,
  getDatasetRowsAsync,
} from '../services/queryEngine.js';

export function createDatasetsRouter(
  appDb: AppDatabase,
  repo: AnalyticsRepository,
  ingestion: IngestionService,
  connectionsRepo?: ConnectionsRepository,
  versionService?: VersionService,
): Router {
  const router = Router();
  const metricsRepo = new MetricsRepository(appDb);
  const upload = createDiskUpload(appDb.dataDir, { fileSize: 100 * 1024 * 1024 }); // 100 MB disk-streamed

  router.get('/', (_req, res) => {
    res.json({ datasets: repo.listDatasets() });
  });

  router.post('/upload/inspect', upload.single('file'), async (req, res, next) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Please select a CSV, Excel (.xlsx), JSON, Parquet, or DuckDB file.' });
        return;
      }
      const sheetName = typeof req.body.sheetName === 'string' && req.body.sheetName ? req.body.sheetName : undefined;
      const tableName = typeof req.body.tableName === 'string' && req.body.tableName ? req.body.tableName : undefined;
      const jsonPath = typeof req.body.jsonPath === 'string' && req.body.jsonPath ? req.body.jsonPath : undefined;
      const delimiter = typeof req.body.delimiter === 'string' && req.body.delimiter ? req.body.delimiter : undefined;

      const preview = await inspectUploadedFilePath(req.file.originalname, req.file.path, {
        sheetName,
        tableName,
        jsonPath,
        delimiter,
      });
      res.json(preview);
    } catch (err) {
      next(err);
    } finally {
      cleanupDiskFile(req.file?.path);
    }
  });

  router.post('/upload', upload.single('file'), async (req, res, next) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Please upload a CSV, Excel (.xlsx), JSON, Parquet, or DuckDB file.' });
        return;
      }

      const sheetName = typeof req.body.sheetName === 'string' && req.body.sheetName ? req.body.sheetName : undefined;
      const tableName = typeof req.body.tableName === 'string' && req.body.tableName ? req.body.tableName : undefined;
      const jsonPath = typeof req.body.jsonPath === 'string' && req.body.jsonPath ? req.body.jsonPath : undefined;
      const delimiter = typeof req.body.delimiter === 'string' && req.body.delimiter ? req.body.delimiter : undefined;
      const customName = typeof req.body.name === 'string' ? req.body.name.trim() : '';
      const description = typeof req.body.description === 'string' ? req.body.description.trim() : undefined;

      const fallbackName = path.parse(req.file.originalname).name || 'Uploaded Dataset';
      const detectedType = detectFileType(req.file.originalname);

      if (detectedType === 'duckdb') {
        const exported = await exportDuckDbTableToTempParquet(req.file.path, tableName);
        try {
          const dataset = await ingestion.createDatasetFromParquet({
            name: customName || `${fallbackName} (${exported.selectedTable})`,
            description,
            sourceType: 'file',
            sourceSubtype: 'duckdb',
            sourceConfig: {
              originalFileName: req.file.originalname,
              fileType: 'duckdb',
              tableName: exported.selectedTable,
            },
            sourceSummary: `${req.file.originalname} • DuckDB Table: ${exported.selectedTable}`,
            sourceParquetPath: exported.tempParquetPath,
          });
          res.status(201).json({ dataset });
          return;
        } finally {
          fs.rmSync(exported.tempParquetPath, { force: true });
        }
      }

      if (detectedType === 'parquet') {
        const dataset = await ingestion.createDatasetFromParquet({
          name: customName || fallbackName,
          description,
          sourceType: 'file',
          sourceSubtype: 'parquet',
          sourceConfig: {
            originalFileName: req.file.originalname,
            fileType: 'parquet',
          },
          sourceSummary: `${req.file.originalname} • Parquet (DuckDB)`,
          sourceParquetPath: req.file.path,
        });
        res.status(201).json({ dataset });
        return;
      }

      const parsed = await parseUploadedFilePath(req.file.originalname, req.file.path, {
        sheetName,
        jsonPath,
        delimiter,
      });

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
      await ingestion.captureVersionIfEnabled(dataset.id, 'initial', summary);

      res.status(201).json({ dataset });
    } catch (err) {
      next(err);
    } finally {
      cleanupDiskFile(req.file?.path);
    }
  });

  router.post('/url/preview', async (req, res, next) => {
    try {
      const parsed = urlPreviewRequestSchema.parse(req.body);
      const resolvedCfg: UrlSourceConfig =
        parsed.connectionId && connectionsRepo
          ? connectionsRepo.resolveUrlConfig(parsed.connectionId, {
              url: parsed.url,
              format: parsed.format,
              jsonPath: parsed.jsonPath || undefined,
              headers: parsed.headers,
              pagination: parsed.pagination,
            })
          : parsed;
      const preview = await previewUrlData(resolvedCfg);
      res.json(preview);
    } catch (err) {
      next(err);
    }
  });

  router.post('/url', async (req, res, next) => {
    try {
      const parsed = urlConnectRequestSchema.parse(req.body);
      const baseCfg: UrlSourceConfig = {
        url: parsed.url,
        format: parsed.format,
        jsonPath: parsed.jsonPath || undefined,
        headers: parsed.headers,
        maxRows: parsed.maxRows,
        connectionId: parsed.connectionId,
        pagination: parsed.pagination,
      };
      const cfg =
        parsed.connectionId && connectionsRepo
          ? connectionsRepo.resolveUrlConfig(parsed.connectionId, baseCfg)
          : baseCfg;
      const fetched = await fetchUrlData(cfg);
      try {
        const host = new URL(fetched.resolvedUrl).hostname;
        const summary = fetched.isGoogleSheet
          ? `Google Sheet • ${host}`
          : fetched.pagesFetched > 1
            ? `URL (${fetched.detectedFormat.toUpperCase()} · ${fetched.pagesFetched} pages) • ${host}`
            : `URL (${fetched.detectedFormat.toUpperCase()}) • ${host}`;

        if (fetched.detectedFormat === 'parquet' && fetched.tempParquetPath) {
          const dataset = await ingestion.createDatasetFromParquet({
            name: parsed.name,
            description: parsed.description,
            sourceType: 'url',
            sourceSubtype: 'parquet_url',
            sourceConfig: {
              ...cfg,
              resolvedUrl: fetched.resolvedUrl,
              isGoogleSheet: false,
            },
            sourceSummary: summary,
            sourceParquetPath: fetched.tempParquetPath,
          });
          res.status(201).json({ dataset });
          return;
        }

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
        await ingestion.captureVersionIfEnabled(dataset.id, 'initial', summary);

        res.status(201).json({ dataset });
      } finally {
        if (fetched.tempParquetPath) {
          fs.rmSync(fetched.tempParquetPath, { force: true });
        }
      }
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
      fs.copyFileSync(req.file.path, fullPath);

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
    } finally {
      cleanupDiskFile(req.file?.path);
    }
  });

  router.post('/sql/inspect', async (req, res, next) => {
    try {
      const parsed = sqlConnectionBaseSchema.parse(req.body);
      const baseCfg: SqlSourceConfig = { ...parsed, mode: 'table' };
      const cfg =
        parsed.connectionId && connectionsRepo
          ? connectionsRepo.resolveSqlConfig(parsed.connectionId, baseCfg)
          : baseCfg;
      const result = await inspectSqlSource(cfg, appDb.dataDir);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/sql/preview', async (req, res, next) => {
    try {
      const parsed = sqlPreviewRequestSchema.parse(req.body);
      const cfg: SqlSourceConfig =
        parsed.connectionId && connectionsRepo
          ? connectionsRepo.resolveSqlConfig(parsed.connectionId, parsed)
          : parsed;
      const preview = await previewSqlSource(cfg, appDb.dataDir);
      res.json(preview);
    } catch (err) {
      next(err);
    }
  });

  router.post('/sql', async (req, res, next) => {
    try {
      const parsed = sqlConnectRequestSchema.parse(req.body);
      const rawCfg: SqlSourceConfig = {
        engine: parsed.engine,
        connectionId: parsed.connectionId,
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
      const cfg =
        parsed.connectionId && connectionsRepo
          ? connectionsRepo.resolveSqlConfig(parsed.connectionId, rawCfg)
          : rawCfg;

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
      await ingestion.captureVersionIfEnabled(dataset.id, 'initial', buildSqlSourceSummary(cfg));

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
    const curationJobId = stored.decryptedSourceConfig.curationJobId;
    repo.deleteDataset(req.params.id);
    versionService?.cleanupDatasetVersions(req.params.id);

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

    // Clean up orphaned curation job artifacts on disk when deleting its linked dataset
    if (typeof curationJobId === 'string' && /^cur_[a-f0-9]+$/i.test(curationJobId)) {
      const remaining = repo.listDatasets();
      const stillReferenced = remaining.some((d) => {
        const s = repo.getStoredDataset(d.id);
        return s?.decryptedSourceConfig.curationJobId === curationJobId;
      });
      if (!stillReferenced) {
        const jobsRoot = path.resolve(appDb.dataDir, 'curation', 'jobs');
        const targetDir = path.resolve(jobsRoot, curationJobId);
        if (targetDir.startsWith(jobsRoot)) {
          fs.rmSync(targetDir, { recursive: true, force: true });
        }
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
        res.status(400).json({ error: 'Please upload a replacement CSV, Excel (.xlsx), JSON, or Parquet file.' });
        return;
      }

      const sheetName = typeof req.body.sheetName === 'string' && req.body.sheetName ? req.body.sheetName : undefined;
      const jsonPath = typeof req.body.jsonPath === 'string' && req.body.jsonPath ? req.body.jsonPath : undefined;

      if (detectFileType(req.file.originalname) === 'parquet') {
        const dataset = await ingestion.replaceDatasetFromParquet(existing.id, req.file.path, {
          sourceSummary: `${req.file.originalname} • Parquet (DuckDB)`,
          sourceConfig: {
            originalFileName: req.file.originalname,
            fileType: 'parquet',
          },
        });
        res.json({ dataset });
        return;
      }

      const parsed = await parseUploadedFilePath(req.file.originalname, req.file.path, {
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
      await ingestion.captureVersionIfEnabled(dataset.id, 'replace', summary);
      res.json({ dataset });
    } catch (err) {
      next(err);
    } finally {
      cleanupDiskFile(req.file?.path);
    }
  });

  router.get('/:id/export', async (req, res, next) => {
    try {
      const dataset = repo.getStoredDataset(req.params.id);
      if (!dataset) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      const format = datasetExportFormatSchema.parse(
        typeof req.query.format === 'string' ? req.query.format.toLowerCase() : 'csv',
      );
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const sortBy = typeof req.query.sortBy === 'string' ? req.query.sortBy : undefined;
      const sortDir = req.query.sortDir === 'desc' ? 'desc' : 'asc';

      const payload = await exportDatasetToFormat(appDb, dataset, format, {
        search,
        sortBy,
        sortDir,
      });
      res.setHeader('Content-Type', payload.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${payload.fileName}"`);
      res.send(payload.buffer);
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

  router.get('/:id/metrics', (req, res) => {
    const dataset = repo.getStoredDataset(req.params.id);
    if (!dataset) {
      res.status(404).json({ error: 'Dataset not found.' });
      return;
    }
    res.json({ metrics: metricsRepo.listByDataset(dataset.id) });
  });

  router.post('/:id/metrics', (req, res, next) => {
    try {
      const dataset = repo.getStoredDataset(req.params.id);
      if (!dataset) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      const parsed = datasetMetricCreateSchema.parse(req.body);
      const created = metricsRepo.create(dataset.id, dataset.columns, parsed);
      res.status(201).json({ metric: created });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id/metrics/:metricId', (req, res, next) => {
    try {
      const dataset = repo.getStoredDataset(req.params.id);
      if (!dataset) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      const parsed = datasetMetricUpdateSchema.parse(req.body);
      const updated = metricsRepo.update(dataset.id, req.params.metricId, dataset.columns, parsed);
      if (!updated) {
        res.status(404).json({ error: 'Calculated metric not found.' });
        return;
      }
      res.json({ metric: updated });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id/metrics/:metricId', (req, res) => {
    const deleted = metricsRepo.delete(req.params.id, req.params.metricId);
    if (!deleted) {
      res.status(404).json({ error: 'Calculated metric not found.' });
      return;
    }
    res.status(204).send();
  });

  router.patch('/:id/columns/metadata', (req, res, next) => {
    try {
      const parsed = datasetColumnMetadataUpdateSchema.parse(req.body);
      const updated = repo.updateDatasetColumnMetadata(req.params.id, parsed.columns);
      if (!updated) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      res.json({ dataset: updated });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/quality-scan', async (req, res, next) => {
    try {
      const dataset = repo.getStoredDataset(req.params.id);
      if (!dataset) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }

      const otherDatasets = repo
        .listDatasets()
        .filter((d) => d.id !== dataset.id)
        .slice(0, 10)
        .map((d) => repo.getStoredDataset(d.id))
        .filter((s): s is NonNullable<typeof s> => s !== null)
        .map((s) => ({
          datasetId: s.id,
          datasetName: s.name,
          storageFormat: s.storageFormat,
          parquetPath: s.parquetPath,
          sqliteDbPath: appDb.dbPath !== ':memory:' ? appDb.dbPath : undefined,
          tableName: s.tableName,
          columns: s.columns,
        }));

      const worker = getSharedDuckDbWorker();
      const report = await worker.qualityScan({
        datasetId: dataset.id,
        datasetName: dataset.name,
        storageFormat: dataset.storageFormat,
        parquetPath: dataset.parquetPath,
        sqliteDbPath: appDb.dbPath !== ':memory:' ? appDb.dbPath : undefined,
        tableName: dataset.tableName,
        columns: dataset.columns,
        otherDatasets,
      });

      res.json({ report });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/query', async (req, res, next) => {
    try {
      const dataset = repo.getStoredDataset(req.params.id);
      if (!dataset) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      const parsed = chartQueryRequestSchema.parse(req.body);
      const result = await executeChartQueryAsync(appDb, dataset, parsed);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/rows', async (req, res, next) => {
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
      const maskPii = req.query.maskPii === 'false' ? false : true;

      const result = await getDatasetRowsAsync(appDb, dataset, {
        page,
        pageSize,
        sortBy,
        sortDir,
        search,
        maskPii,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/columns/:col/values', async (req, res, next) => {
    try {
      const dataset = repo.getStoredDataset(req.params.id);
      if (!dataset) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const values = await getColumnValuesAsync(appDb, dataset, req.params.col, search);
      res.json(values);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
