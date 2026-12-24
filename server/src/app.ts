import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import multer from 'multer';
import { ZodError } from 'zod';
import { AppDatabase, type AppDatabaseOptions } from './db/database.js';
import { AnalyticsRepository } from './db/repository.js';
import { AiSettingsRepository } from './db/aiSettingsRepository.js';
import { AiUsageRepository } from './db/aiUsageRepository.js';
import { ApiTokensRepository } from './db/apiTokensRepository.js';
import { AutomationRepository } from './db/automationRepository.js';
import { BriefingsRepository } from './db/briefingsRepository.js';
import { ConnectionsRepository } from './db/connectionsRepository.js';
import { CurationRepository } from './db/curationRepository.js';
import { QueryLabRepository } from './db/queryLabRepository.js';
import { RecipesRepository } from './db/recipesRepository.js';
import { VersionsRepository } from './db/versionsRepository.js';
import { WorkspaceSettingsRepository } from './db/workspaceSettingsRepository.js';
import { IngestionService } from './services/ingestion.js';
import { AskDataService } from './services/ai/askDataService.js';
import { BriefingService } from './services/ai/briefingService.js';
import { LlmClient, type FetchLike } from './services/ai/llmClient.js';
import { AlertService, type WebhookFetchLike } from './services/alertService.js';
import { AnalyticsStatsService } from './services/analyticsStatsService.js';
import { CurationService } from './services/curation/curationService.js';
import { CurationJobQueue } from './services/curation/jobQueue.js';
import { QueryValidationError } from './services/queryEngine.js';
import { FormulaValidationError } from './services/formulaCompiler.js';
import { QueryLabService, QueryLabValidationError } from './services/queryLabService.js';
import { SchedulerService } from './services/schedulerService.js';
import { VersionService } from './services/versionService.js';
import { createDatasetsRouter } from './routes/datasets.js';
import { createDashboardsRouter } from './routes/dashboards.js';
import { createAiRouter } from './routes/ai.js';
import { createAiSettingsRouter } from './routes/aiSettings.js';
import { createApiTokensRouter } from './routes/apiTokens.js';
import { createAnalyzeRouter } from './routes/analyze.js';
import { createAutomationRouter } from './routes/automation.js';
import { createV1Router } from './routes/v1.js';
import { createCurationRouter } from './routes/curation.js';
import { createRecipesRouter } from './routes/recipes.js';
import { createVersionsRouter } from './routes/versions.js';
import { createWorkspaceSettingsRouter } from './routes/workspaceSettings.js';
import { createConnectionsRouter } from './routes/connections.js';
import { createQueryLabRouter } from './routes/queryLab.js';
import { createRateLimiter } from './utils/rateLimiter.js';
import type { SmtpSendFn } from './utils/smtpSender.js';
import { SsrfBlockedError } from './utils/ssrfGuard.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface CreateAppOptions extends AppDatabaseOptions {
  serveStaticClient?: boolean;
  llmFetch?: FetchLike;
  webhookFetch?: WebhookFetchLike;
  emailSender?: SmtpSendFn;
  enableScheduler?: boolean;
  allowedOrigins?: string[];
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
}

export function createApp(options: CreateAppOptions = {}) {
  const appDb = new AppDatabase(options);
  const repo = new AnalyticsRepository(appDb);
  const aiSettingsRepo = new AiSettingsRepository(appDb);
  const aiUsageRepo = new AiUsageRepository(appDb);
  const workspaceSettingsRepo = new WorkspaceSettingsRepository(appDb);
  const connectionsRepo = new ConnectionsRepository(appDb);
  const curationRepo = new CurationRepository(appDb);
  const recipesRepo = new RecipesRepository(appDb);
  const queryLabRepo = new QueryLabRepository(appDb);
  const versionsRepo = new VersionsRepository(appDb);
  const automationRepo = new AutomationRepository(appDb);
  const briefingsRepo = new BriefingsRepository(appDb);
  const apiTokensRepo = new ApiTokensRepository(appDb);
  const curationJobQueue = new CurationJobQueue(2);
  appDb.onClose(() => curationJobQueue.shutdown());
  const llmClient = new LlmClient(options.llmFetch);
  const ingestion = new IngestionService(appDb, repo, connectionsRepo);
  const versionService = new VersionService(appDb, repo, versionsRepo, ingestion);
  const analyticsStatsService = new AnalyticsStatsService(appDb);
  ingestion.setVersionCapturer(async (datasetId, trigger, note) => {
    await versionService.captureSnapshot(datasetId, trigger, note);
  });
  const queryLabService = new QueryLabService(appDb, repo, queryLabRepo, ingestion);
  ingestion.setVirtualRefresher((datasetId, sql, maxRows) =>
    queryLabService.refreshVirtualDataset(datasetId, sql, maxRows),
  );
  const curationService = new CurationService(
    appDb,
    aiSettingsRepo,
    curationRepo,
    llmClient,
    ingestion,
    workspaceSettingsRepo,
    aiUsageRepo,
    recipesRepo,
    repo,
  );
  const alertService = new AlertService(appDb, repo, automationRepo, curationRepo, {
    webhookFetch: options.webhookFetch,
    emailSender: options.emailSender,
  });
  const schedulerService = new SchedulerService(
    automationRepo,
    ingestion,
    recipesRepo,
    curationService,
    alertService,
  );
  const askDataService = new AskDataService(
    appDb,
    repo,
    aiSettingsRepo,
    aiUsageRepo,
    queryLabRepo,
    queryLabService,
    llmClient,
  );
  const briefingService = new BriefingService(
    appDb,
    repo,
    aiSettingsRepo,
    aiUsageRepo,
    briefingsRepo,
    analyticsStatsService,
    llmClient,
    {
      webhookFetch: options.webhookFetch,
      emailSender: options.emailSender,
    },
  );
  schedulerService.setBriefingTickHook((now) => briefingService.runDueSchedules(now));
  const shouldStartScheduler =
    options.enableScheduler ?? !(process.env.NODE_ENV === 'test' || process.env.VITEST);
  if (shouldStartScheduler) {
    schedulerService.start();
  }
  appDb.onClose(() => schedulerService.stop());

  const app = express();

  const envOrigins = (process.env.PRISM_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const allowedOrigins = options.allowedOrigins ?? envOrigins;
  app.use(
    allowedOrigins.length > 0
      ? cors({
          origin: (origin, cb) => {
            if (!origin || allowedOrigins.includes(origin)) {
              cb(null, true);
            } else {
              cb(new Error(`Origin "${origin}" is not allowed by CORS policy.`));
            }
          },
        })
      : cors(),
  );
  app.use(express.json({ limit: '10mb' }));

  const envRateMax = process.env.PRISM_RATE_LIMIT_MAX
    ? Number(process.env.PRISM_RATE_LIMIT_MAX)
    : undefined;
  const envRateWindow = process.env.PRISM_RATE_LIMIT_WINDOW_MS
    ? Number(process.env.PRISM_RATE_LIMIT_WINDOW_MS)
    : undefined;
  const effectiveRateMax =
    options.rateLimitMax ??
    (envRateMax !== undefined
      ? envRateMax
      : process.env.NODE_ENV === 'test' || process.env.VITEST
        ? 0
        : 300);
  if (effectiveRateMax > 0) {
    app.use(
      '/api',
      createRateLimiter({
        maxRequests: effectiveRateMax,
        windowMs: options.rateLimitWindowMs ?? envRateWindow ?? 60_000,
      }),
    );
  }

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  app.use('/api/datasets', createVersionsRouter(repo, versionService));
  app.use('/api/datasets', createAnalyzeRouter(repo, analyticsStatsService));
  app.use('/api/datasets', createDatasetsRouter(appDb, repo, ingestion, connectionsRepo, versionService));
  app.use('/api/dashboards', createDashboardsRouter(repo, appDb));
  app.use('/api/settings/ai', createAiSettingsRouter(aiSettingsRepo, llmClient, aiUsageRepo));
  app.use('/api/settings/tokens', createApiTokensRouter(apiTokensRepo));
  app.use('/api/settings/workspace', createWorkspaceSettingsRouter(workspaceSettingsRepo, repo));
  app.use('/api/connections', createConnectionsRouter(appDb, connectionsRepo));
  app.use(
    '/api/curation',
    createCurationRouter(
      appDb,
      curationRepo,
      curationService,
      curationJobQueue,
      aiSettingsRepo,
      recipesRepo,
    ),
  );
  app.use('/api/recipes', createRecipesRouter(appDb, recipesRepo, curationService));
  app.use('/api/query-lab', createQueryLabRouter(queryLabRepo, queryLabService));
  app.use('/api/ai', createAiRouter(repo, briefingsRepo, askDataService, briefingService));
  app.use(
    '/api/automation',
    createAutomationRouter(repo, automationRepo, recipesRepo, schedulerService, alertService),
  );
  app.use(
    '/api/v1',
    createV1Router(
      appDb,
      repo,
      apiTokensRepo,
      ingestion,
      recipesRepo,
      curationService,
      alertService,
    ),
  );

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

    if (
      err instanceof QueryValidationError ||
      err instanceof FormulaValidationError ||
      err instanceof QueryLabValidationError ||
      err instanceof SsrfBlockedError
    ) {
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

  return {
    app,
    appDb,
    repo,
    aiSettingsRepo,
    aiUsageRepo,
    workspaceSettingsRepo,
    connectionsRepo,
    curationRepo,
    recipesRepo,
    curationJobQueue,
    queryLabRepo,
    queryLabService,
    versionsRepo,
    versionService,
    automationRepo,
    alertService,
    schedulerService,
    llmClient,
    curationService,
    ingestion,
  };
}
