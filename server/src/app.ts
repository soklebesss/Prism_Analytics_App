import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import multer from 'multer';
import { ZodError } from 'zod';
import { AppDatabase, type AppDatabaseOptions } from './db/database.js';
import { AnalyticsRepository } from './db/repository.js';
import { IngestionService } from './services/ingestion.js';
import { QueryValidationError } from './services/queryEngine.js';
import { createDatasetsRouter } from './routes/datasets.js';
import { createDashboardsRouter } from './routes/dashboards.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface CreateAppOptions extends AppDatabaseOptions {
  serveStaticClient?: boolean;
}

export function createApp(options: CreateAppOptions = {}) {
  const appDb = new AppDatabase(options);
  const repo = new AnalyticsRepository(appDb);
  const ingestion = new IngestionService(appDb, repo);

  const app = express();
  app.use(cors());
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  app.use('/api/datasets', createDatasetsRouter(appDb, repo, ingestion));
  app.use('/api/dashboards', createDashboardsRouter(repo));

  if (options.serveStaticClient) {
    const clientDist = path.resolve(__dirname, '../../client/dist');
    if (fs.existsSync(clientDist)) {
      app.use(express.static(clientDist));
      app.get('/{*splat}', (_req, res) => {
        res.sendFile(path.join(clientDist, 'index.html'));
      });
    }
  }

  // Error handler
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      const message = err.issues
        .map((i) => (i.path.length > 0 ? `${i.path.join('.')}: ${i.message}` : i.message))
        .join('; ');
      res.status(400).json({ error: message || 'Invalid request payload.' });
      return;
    }

    if (err instanceof multer.MulterError) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
      res.status(status).json({ error: `Upload error: ${err.message}` });
      return;
    }

    if (err instanceof QueryValidationError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }

    const message = err instanceof Error ? err.message : 'Unexpected server error.';
    const statusCode =
      typeof err === 'object' && err !== null && 'statusCode' in err && typeof (err as { statusCode: unknown }).statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : 400;

    res.status(statusCode).json({ error: message });
  });

  return { app, appDb, repo, ingestion };
}
