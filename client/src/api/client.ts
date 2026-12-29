import type {
  AiSettingsPublic,
  AiSettingsResponse,
  AiSettingsUpdateInput,
  AiTestConnectionInput,
  AiTestConnectionResult,
  AiUsageSummary,
  AlertEvaluationResult,
  AlertEvent,
  AlertRule,
  AlertRuleInput,
  AnomalyDetectionRequest,
  AnomalyDetectionResult,
  ApiTokenPublic,
  AskDataRequest,
  AskDataResponse,
  AsyncCurationStartResponse,
  BriefingSchedule,
  BriefingScheduleInput,
  ChartConfig,
  ChartQueryRequest,
  ChartQueryResult,
  ColumnMetadataOverride,
  ColumnValuesResponse,
  CorrelationMatrixResult,
  CorrelationRequest,
  CreateApiTokenInput,
  CreateApiTokenResult,
  CurationAuditReport,
  CurationJobEvent,
  CurationJobSummary,
  CurationRecipe,
  CurationRecipeInput,
  CurationRecipeRunResult,
  DashboardBlueprint,
  DashboardBriefing,
  DashboardDetail,
  DashboardFilterDefinition,
  DashboardParameterDefinition,
  DashboardSummary,
  DashboardWidget,
  DataPreviewResult,
  DataQualityReport,
  DatasetDetail,
  DatasetExportFormat,
  DatasetMetric,
  DatasetMetricInput,
  DatasetRelationship,
  DatasetRelationshipInput,
  DatasetSummary,
  DatasetVersion,
  DatasetVersionDiff,
  ForecastRequest,
  ForecastResult,
  GenerateBriefingRequest,
  ImportBlueprintResult,
  KeyDriversRequest,
  KeyDriversResult,
  LocalModelsResponse,
  QueryLabExecuteRequest,
  QueryLabExecuteResult,
  QueryLabMaterializeResult,
  QueryLabPinResult,
  QueryLabTableInfo,
  RefreshSchedule,
  RefreshScheduleInput,
  RelationshipSuggestion,
  SavedConnectionCreateInput,
  SavedConnectionKind,
  SavedConnectionPublic,
  SavedConnectionTestResult,
  SavedConnectionUpdateInput,
  SavedQuery,
  SavedQueryInput,
  ScheduleRunLog,
  SqlEngine,
  SqlTableInfo,
  StorageCleanupResult,
  StorageUsageReport,
  TableQueryResult,
  UrlPaginationConfig,
  WidgetLayout,
  WorkspaceBackupBundle,
  WorkspaceRestoreResult,
  WorkspaceSettings,
  WorkspaceSettingsUpdateInput,
} from '@prism/shared';
import { isBrowserMode, resolveApiUrl } from './backendConfig';
import { browserApi } from './browserMode';

export {
  getApiBaseUrl,
  getStoredApiBaseUrl,
  isBrowserMode,
  isStaticHostingEnvironment,
  resolveApiUrl,
  setApiBaseUrl,
} from './backendConfig';
export { browserApi } from './browserMode';

export class ApiError extends Error {
  public readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (res.status === 204) {
    return undefined as T;
  }
  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (!res.ok) {
        throw new ApiError(text || `Request failed (${res.status})`, res.status);
      }
    }
  }
  if (!res.ok) {
    const msg =
      typeof data.error === 'string' && data.error
        ? data.error
        : `Request failed with status ${res.status}`;
    throw new ApiError(msg, res.status);
  }
  return data as T;
}

function browserModeFallbackResponse(url: string, init?: RequestInit): Response {
  const method = (init?.method ?? 'GET').toUpperCase();
  const path = url.split('?')[0] ?? url;
  if (method === 'GET') {
    const jsonResp = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    if (/^\/api\/curation\/datasets\/[^/]+\/audit$/.test(path)) {
      return jsonResp({ error: 'Not found' }, 404);
    }
    if (path === '/api/settings/ai') {
      return jsonResp({
        settings: {
          mode: 'cloud',
          provider: 'gemini',
          model: 'gemini-4-helium',
          base_url: null,
          has_api_key: false,
          api_key_masked: null,
          privacy_mode_schema_only: true,
          max_retries: 3,
          max_row_drop_pct: 20,
          updated_at: new Date().toISOString(),
        },
        providers: [],
      });
    }
    if (path === '/api/settings/ai/usage') {
      return jsonResp({
        usage: {
          total_calls: 0,
          total_input_tokens: 0,
          total_output_tokens: 0,
          total_estimated_cost_usd: 0,
          by_provider: [],
          recent: [],
        },
      });
    }
    if (path === '/api/settings/workspace/storage') {
      return jsonResp({
        storage: {
          dataDir: 'browser://localStorage',
          totalBytes: 0,
          sqliteDbBytes: 0,
          curationRawBytes: 0,
          curationCuratedBytes: 0,
          curationScriptsBytes: 0,
          uploadsBytes: 0,
          curationJobCount: 0,
          orphanedJobCount: 0,
          orphanedJobBytes: 0,
        },
      });
    }
    if (/\/metrics$/.test(path)) return jsonResp({ metrics: [] });
    if (/\/versions$/.test(path)) return jsonResp({ versions: [] });
    if (path === '/api/connections') return jsonResp({ connections: [] });
    if (path === '/api/curation/jobs') return jsonResp({ jobs: [] });
    if (path === '/api/recipes') return jsonResp({ recipes: [] });
    if (path === '/api/query-lab/tables') return jsonResp({ tables: [] });
    if (path === '/api/query-lab/saved') return jsonResp({ queries: [] });
    if (path === '/api/query-lab/relationships') return jsonResp({ relationships: [] });
    if (path === '/api/automation/schedules') return jsonResp({ schedules: [] });
    if (/\/runs$/.test(path)) return jsonResp({ runs: [] });
    if (path === '/api/automation/alerts') return jsonResp({ rules: [] });
    if (path === '/api/automation/alerts/events') return jsonResp({ events: [] });
    if (/\/briefings$/.test(path)) return jsonResp({ briefings: [] });
    if (path === '/api/ai/briefing-schedules') return jsonResp({ schedules: [] });
    if (path === '/api/settings/tokens') return jsonResp({ tokens: [] });
  }
  return new Response(
    JSON.stringify({
      error:
        'This feature requires the Prism Node.js/Python backend. Run locally with "npm run dev" or Docker, or configure a Remote Backend URL in Settings → General.',
    }),
    { status: 501, headers: { 'Content-Type': 'application/json' } },
  );
}

async function apiFetch(url: string, init?: RequestInit): Promise<Response> {
  if (isBrowserMode() && url.startsWith('/api/')) {
    return browserModeFallbackResponse(url, init);
  }
  return fetch(resolveApiUrl(url), init);
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  return handleResponse<T>(res);
}

export interface SqlConnectionPayload {
  engine: SqlEngine;
  connectionId?: string;
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string;
  ssl?: boolean;
  sqlitePath?: string;
  uploadedSqliteFile?: string;
}

export interface SqlPreviewPayload extends SqlConnectionPayload {
  mode: 'table' | 'query';
  schemaName?: string;
  tableName?: string;
  sqlQuery?: string;
}

export interface SqlConnectPayload extends SqlPreviewPayload {
  name: string;
  description?: string;
  maxRows?: number;
}

export const api = {
  // ---- Datasets ----
  async listDatasets(): Promise<DatasetSummary[]> {
    if (isBrowserMode()) return browserApi.listDatasets();
    const res = await requestJson<{ datasets: DatasetSummary[] }>('/api/datasets');
    return res.datasets;
  },

  async getDataset(id: string): Promise<DatasetDetail> {
    if (isBrowserMode()) return browserApi.getDataset(id);
    const res = await requestJson<{ dataset: DatasetDetail }>(`/api/datasets/${encodeURIComponent(id)}`);
    return res.dataset;
  },

  async updateDataset(
    id: string,
    updates: { name?: string; description?: string | null },
  ): Promise<DatasetDetail> {
    if (isBrowserMode()) return browserApi.updateDataset(id, updates);
    const res = await requestJson<{ dataset: DatasetDetail }>(
      `/api/datasets/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(updates) },
    );
    return res.dataset;
  },

  async deleteDataset(id: string): Promise<void> {
    if (isBrowserMode()) return browserApi.deleteDataset(id);
    await handleResponse<void>(
      await apiFetch(`/api/datasets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    );
  },

  async inspectUploadedFile(
    file: File,
    opts?: { sheetName?: string; tableName?: string; jsonPath?: string; delimiter?: string },
  ): Promise<DataPreviewResult> {
    if (isBrowserMode()) return browserApi.inspectUploadedFile(file, opts);
    const fd = new FormData();
    fd.append('file', file);
    if (opts?.sheetName) fd.append('sheetName', opts.sheetName);
    if (opts?.tableName) fd.append('tableName', opts.tableName);
    if (opts?.jsonPath) fd.append('jsonPath', opts.jsonPath);
    if (opts?.delimiter) fd.append('delimiter', opts.delimiter);
    const res = await apiFetch('/api/datasets/upload/inspect', { method: 'POST', body: fd });
    return handleResponse<DataPreviewResult>(res);
  },

  async uploadFileDataset(
    file: File,
    opts: { name?: string; description?: string; sheetName?: string; tableName?: string; jsonPath?: string },
  ): Promise<DatasetDetail> {
    if (isBrowserMode()) return browserApi.uploadFileDataset(file, opts);
    const fd = new FormData();
    fd.append('file', file);
    if (opts.name) fd.append('name', opts.name);
    if (opts.description) fd.append('description', opts.description);
    if (opts.sheetName) fd.append('sheetName', opts.sheetName);
    if (opts.tableName) fd.append('tableName', opts.tableName);
    if (opts.jsonPath) fd.append('jsonPath', opts.jsonPath);
    const res = await apiFetch('/api/datasets/upload', { method: 'POST', body: fd });
    const data = await handleResponse<{ dataset: DatasetDetail }>(res);
    return data.dataset;
  },

  async replaceDatasetFile(
    datasetId: string,
    file: File,
    opts?: { sheetName?: string; jsonPath?: string },
  ): Promise<DatasetDetail> {
    if (isBrowserMode()) return browserApi.replaceDatasetFile(datasetId, file, opts);
    const fd = new FormData();
    fd.append('file', file);
    if (opts?.sheetName) fd.append('sheetName', opts.sheetName);
    if (opts?.jsonPath) fd.append('jsonPath', opts.jsonPath);
    const res = await apiFetch(`/api/datasets/${encodeURIComponent(datasetId)}/replace-file`, {
      method: 'POST',
      body: fd,
    });
    const data = await handleResponse<{ dataset: DatasetDetail }>(res);
    return data.dataset;
  },

  async previewUrl(payload: {
    url: string;
    format: 'auto' | 'json' | 'csv' | 'parquet';
    jsonPath?: string;
    headers?: Record<string, string>;
    connectionId?: string;
    pagination?: UrlPaginationConfig;
  }): Promise<DataPreviewResult> {
    if (isBrowserMode()) return browserApi.previewUrl(payload);
    return requestJson<DataPreviewResult>('/api/datasets/url/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async connectUrlDataset(payload: {
    name: string;
    description?: string;
    url: string;
    format: 'auto' | 'json' | 'csv' | 'parquet';
    jsonPath?: string;
    headers?: Record<string, string>;
    maxRows?: number;
    connectionId?: string;
    pagination?: UrlPaginationConfig;
  }): Promise<DatasetDetail> {
    if (isBrowserMode()) return browserApi.connectUrlDataset(payload);
    const res = await requestJson<{ dataset: DatasetDetail }>('/api/datasets/url', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.dataset;
  },

  async uploadSqliteFile(
    file: File,
  ): Promise<{ uploadedSqliteFile: string; originalFileName: string; tables: SqlTableInfo[] }> {
    const fd = new FormData();
    fd.append('file', file);
    const res = await apiFetch('/api/datasets/sql/upload-sqlite', { method: 'POST', body: fd });
    return handleResponse<{
      uploadedSqliteFile: string;
      originalFileName: string;
      tables: SqlTableInfo[];
    }>(res);
  },

  async inspectSql(payload: SqlConnectionPayload): Promise<{ tables: SqlTableInfo[] }> {
    return requestJson<{ tables: SqlTableInfo[] }>('/api/datasets/sql/inspect', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async previewSql(payload: SqlPreviewPayload): Promise<DataPreviewResult> {
    return requestJson<DataPreviewResult>('/api/datasets/sql/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async connectSqlDataset(payload: SqlConnectPayload): Promise<DatasetDetail> {
    const res = await requestJson<{ dataset: DatasetDetail }>('/api/datasets/sql', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.dataset;
  },

  async refreshDataset(id: string): Promise<DatasetDetail> {
    const res = await requestJson<{ dataset: DatasetDetail }>(
      `/api/datasets/${encodeURIComponent(id)}/refresh`,
      { method: 'POST' },
    );
    return res.dataset;
  },

  async queryDataset(id: string, payload: ChartQueryRequest): Promise<ChartQueryResult> {
    if (isBrowserMode()) return browserApi.queryDataset(id, payload);
    return requestJson<ChartQueryResult>(`/api/datasets/${encodeURIComponent(id)}/query`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async getDatasetRows(
    id: string,
    opts: {
      page?: number;
      pageSize?: number;
      sortBy?: string;
      sortDir?: 'asc' | 'desc';
      search?: string;
      maskPii?: boolean;
    } = {},
  ): Promise<TableQueryResult> {
    if (isBrowserMode()) return browserApi.getDatasetRows(id, opts);
    const params = new URLSearchParams();
    if (opts.page) params.set('page', String(opts.page));
    if (opts.pageSize) params.set('pageSize', String(opts.pageSize));
    if (opts.sortBy) params.set('sortBy', opts.sortBy);
    if (opts.sortDir) params.set('sortDir', opts.sortDir);
    if (opts.search) params.set('search', opts.search);
    if (opts.maskPii === false) params.set('maskPii', 'false');
    const qs = params.toString();
    return requestJson<TableQueryResult>(
      `/api/datasets/${encodeURIComponent(id)}/rows${qs ? `?${qs}` : ''}`,
    );
  },

  async updateColumnMetadata(
    datasetId: string,
    columns: Record<string, ColumnMetadataOverride>,
  ): Promise<DatasetDetail> {
    if (isBrowserMode()) return browserApi.updateColumnMetadata(datasetId, columns);
    const res = await requestJson<{ dataset: DatasetDetail }>(
      `/api/datasets/${encodeURIComponent(datasetId)}/columns/metadata`,
      { method: 'PATCH', body: JSON.stringify({ columns }) },
    );
    return res.dataset;
  },

  async runDatasetQualityScan(datasetId: string): Promise<DataQualityReport> {
    const res = await requestJson<{ report: DataQualityReport }>(
      `/api/datasets/${encodeURIComponent(datasetId)}/quality-scan`,
      { method: 'POST' },
    );
    return res.report;
  },

  async getColumnValues(id: string, column: string, search?: string): Promise<ColumnValuesResponse> {
    if (isBrowserMode()) return browserApi.getColumnValues(id, column, search);
    const qs = search ? `?search=${encodeURIComponent(search)}` : '';
    return requestJson<ColumnValuesResponse>(
      `/api/datasets/${encodeURIComponent(id)}/columns/${encodeURIComponent(column)}/values${qs}`,
    );
  },

  // ---- Calculated Metrics ----
  async listDatasetMetrics(datasetId: string): Promise<DatasetMetric[]> {
    const res = await requestJson<{ metrics: DatasetMetric[] }>(
      `/api/datasets/${encodeURIComponent(datasetId)}/metrics`,
    );
    return res.metrics;
  },

  async createDatasetMetric(
    datasetId: string,
    payload: DatasetMetricInput,
  ): Promise<DatasetMetric> {
    const res = await requestJson<{ metric: DatasetMetric }>(
      `/api/datasets/${encodeURIComponent(datasetId)}/metrics`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
    return res.metric;
  },

  async updateDatasetMetric(
    datasetId: string,
    metricId: string,
    payload: Partial<DatasetMetricInput>,
  ): Promise<DatasetMetric> {
    const res = await requestJson<{ metric: DatasetMetric }>(
      `/api/datasets/${encodeURIComponent(datasetId)}/metrics/${encodeURIComponent(metricId)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    );
    return res.metric;
  },

  async deleteDatasetMetric(datasetId: string, metricId: string): Promise<void> {
    await handleResponse<void>(
      await apiFetch(
        `/api/datasets/${encodeURIComponent(datasetId)}/metrics/${encodeURIComponent(metricId)}`,
        { method: 'DELETE' },
      ),
    );
  },

  // ---- Dashboards ----
  async listDashboards(): Promise<DashboardSummary[]> {
    if (isBrowserMode()) return browserApi.listDashboards();
    const res = await requestJson<{ dashboards: DashboardSummary[] }>('/api/dashboards');
    return res.dashboards;
  },

  async getDashboard(id: string): Promise<DashboardDetail> {
    if (isBrowserMode()) return browserApi.getDashboard(id);
    const res = await requestJson<{ dashboard: DashboardDetail }>(
      `/api/dashboards/${encodeURIComponent(id)}`,
    );
    return res.dashboard;
  },

  async createDashboard(payload: {
    name: string;
    description?: string;
    fromDatasetId?: string;
  }): Promise<DashboardDetail> {
    if (isBrowserMode()) return browserApi.createDashboard(payload);
    const res = await requestJson<{ dashboard: DashboardDetail }>('/api/dashboards', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.dashboard;
  },

  async updateDashboard(
    id: string,
    payload: {
      name?: string;
      description?: string | null;
      globalFilters?: DashboardFilterDefinition[];
      parameters?: DashboardParameterDefinition[];
    },
  ): Promise<DashboardDetail> {
    if (isBrowserMode()) return browserApi.updateDashboard(id, payload);
    const res = await requestJson<{ dashboard: DashboardDetail }>(
      `/api/dashboards/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    );
    return res.dashboard;
  },

  async deleteDashboard(id: string): Promise<void> {
    if (isBrowserMode()) return browserApi.deleteDashboard(id);
    await handleResponse<void>(
      await apiFetch(`/api/dashboards/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    );
  },

  async addWidget(
    dashboardId: string,
    payload: {
      datasetId: string;
      title: string;
      subtitle?: string | null;
      chartConfig: ChartConfig;
      layout?: WidgetLayout;
    },
  ): Promise<DashboardWidget> {
    if (isBrowserMode()) return browserApi.addWidget(dashboardId, payload);
    const res = await requestJson<{ widget: DashboardWidget }>(
      `/api/dashboards/${encodeURIComponent(dashboardId)}/widgets`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
    return res.widget;
  },

  async updateWidget(
    dashboardId: string,
    widgetId: string,
    payload: {
      title?: string;
      subtitle?: string | null;
      chartConfig?: ChartConfig;
      layout?: WidgetLayout;
    },
  ): Promise<DashboardWidget> {
    if (isBrowserMode()) return browserApi.updateWidget(dashboardId, widgetId, payload);
    const res = await requestJson<{ widget: DashboardWidget }>(
      `/api/dashboards/${encodeURIComponent(dashboardId)}/widgets/${encodeURIComponent(widgetId)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    );
    return res.widget;
  },

  async saveDashboardLayouts(
    dashboardId: string,
    layouts: Array<{ widgetId: string; layout: WidgetLayout }>,
  ): Promise<DashboardDetail> {
    if (isBrowserMode()) return browserApi.saveDashboardLayouts(dashboardId, layouts);
    const res = await requestJson<{ dashboard: DashboardDetail }>(
      `/api/dashboards/${encodeURIComponent(dashboardId)}/layout`,
      { method: 'PUT', body: JSON.stringify({ layouts }) },
    );
    return res.dashboard;
  },

  async deleteWidget(dashboardId: string, widgetId: string): Promise<void> {
    if (isBrowserMode()) return browserApi.deleteWidget(dashboardId, widgetId);
    await handleResponse<void>(
      await apiFetch(
        `/api/dashboards/${encodeURIComponent(dashboardId)}/widgets/${encodeURIComponent(widgetId)}`,
        { method: 'DELETE' },
      ),
    );
  },

  // ---- AI Provider Settings ----
  async getAiSettings(): Promise<AiSettingsResponse> {
    return requestJson<AiSettingsResponse>('/api/settings/ai');
  },

  async updateAiSettings(payload: AiSettingsUpdateInput): Promise<AiSettingsResponse> {
    return requestJson<AiSettingsResponse>('/api/settings/ai', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  async testAiConnection(payload: AiTestConnectionInput): Promise<AiTestConnectionResult> {
    return requestJson<AiTestConnectionResult>('/api/settings/ai/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async fetchLocalModels(payload: {
    provider: 'ollama' | 'lmstudio' | 'custom_openai';
    base_url?: string | null;
    api_key?: string | null;
  }): Promise<LocalModelsResponse> {
    return requestJson<LocalModelsResponse>('/api/settings/ai/local-models', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async getAiUsage(limit = 50): Promise<AiUsageSummary> {
    const res = await requestJson<{ usage: AiUsageSummary }>(
      `/api/settings/ai/usage?limit=${encodeURIComponent(String(limit))}`,
    );
    return res.usage;
  },

  async clearAiUsage(): Promise<{ deleted: number }> {
    return requestJson<{ deleted: number }>('/api/settings/ai/usage', { method: 'DELETE' });
  },

  // ---- Workspace Settings, Storage & Backup ----
  async getWorkspaceSettings(): Promise<WorkspaceSettings> {
    if (isBrowserMode()) return browserApi.getWorkspaceSettings();
    const res = await requestJson<{ settings: WorkspaceSettings }>('/api/settings/workspace');
    return res.settings;
  },

  async updateWorkspaceSettings(
    payload: WorkspaceSettingsUpdateInput,
  ): Promise<WorkspaceSettings> {
    if (isBrowserMode()) return browserApi.updateWorkspaceSettings(payload);
    const res = await requestJson<{ settings: WorkspaceSettings }>('/api/settings/workspace', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    return res.settings;
  },

  async getStorageUsage(): Promise<StorageUsageReport> {
    const res = await requestJson<{ storage: StorageUsageReport }>(
      '/api/settings/workspace/storage',
    );
    return res.storage;
  },

  async cleanupStorage(opts: {
    purgeOrphanedJobs?: boolean;
    purgeOlderThanDays?: number;
    vacuum?: boolean;
  }): Promise<{ result: StorageCleanupResult; storage: StorageUsageReport }> {
    return requestJson<{ result: StorageCleanupResult; storage: StorageUsageReport }>(
      '/api/settings/workspace/storage/cleanup',
      { method: 'POST', body: JSON.stringify(opts) },
    );
  },

  async exportWorkspaceBackup(): Promise<WorkspaceBackupBundle> {
    const res = await requestJson<{ backup: WorkspaceBackupBundle }>(
      '/api/settings/workspace/backup',
    );
    return res.backup;
  },

  async restoreWorkspaceBackup(
    backup: WorkspaceBackupBundle,
  ): Promise<{ result: WorkspaceRestoreResult; settings: WorkspaceSettings }> {
    return requestJson<{ result: WorkspaceRestoreResult; settings: WorkspaceSettings }>(
      '/api/settings/workspace/restore',
      { method: 'POST', body: JSON.stringify({ backup }) },
    );
  },

  // ---- Saved Connections Vault ----
  async listConnections(kind?: SavedConnectionKind): Promise<SavedConnectionPublic[]> {
    const qs = kind ? `?kind=${encodeURIComponent(kind)}` : '';
    const res = await requestJson<{ connections: SavedConnectionPublic[] }>(
      `/api/connections${qs}`,
    );
    return res.connections;
  },

  async createConnection(payload: SavedConnectionCreateInput): Promise<SavedConnectionPublic> {
    const res = await requestJson<{ connection: SavedConnectionPublic }>('/api/connections', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.connection;
  },

  async updateConnection(
    id: string,
    payload: SavedConnectionUpdateInput,
  ): Promise<SavedConnectionPublic> {
    const res = await requestJson<{ connection: SavedConnectionPublic }>(
      `/api/connections/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    );
    return res.connection;
  },

  async deleteConnection(id: string): Promise<void> {
    await handleResponse<void>(
      await apiFetch(`/api/connections/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    );
  },

  async testConnection(id: string): Promise<SavedConnectionTestResult> {
    return requestJson<SavedConnectionTestResult>(
      `/api/connections/${encodeURIComponent(id)}/test`,
      { method: 'POST' },
    );
  },

  // ---- Dataset Curation Pipeline ----
  async runCuration(
    files: File[],
    opts: { name?: string; userInstructions?: string; privacyMode?: boolean } = {},
  ): Promise<{ audit_report: CurationAuditReport; dataset?: DatasetDetail }> {
    const fd = new FormData();
    for (const file of files) {
      fd.append('files', file);
    }
    if (opts.name) fd.append('name', opts.name);
    if (opts.userInstructions) fd.append('userInstructions', opts.userInstructions);
    if (typeof opts.privacyMode === 'boolean') {
      fd.append('privacyMode', String(opts.privacyMode));
    }

    const res = await apiFetch('/api/curation/run', { method: 'POST', body: fd });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    if (text) {
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // Non-JSON
      }
    }
    // 422 returns a valid audit_report explaining why verification/execution failed
    if (res.status === 422 && data.audit_report) {
      return data as { audit_report: CurationAuditReport; dataset?: DatasetDetail };
    }
    if (!res.ok) {
      const msg =
        typeof data.error === 'string' && data.error
          ? data.error
          : `Curation failed with status ${res.status}`;
      throw new ApiError(msg, res.status);
    }
    return data as { audit_report: CurationAuditReport; dataset?: DatasetDetail };
  },

  async getDatasetCurationAudit(datasetId: string): Promise<CurationAuditReport | null> {
    const res = await apiFetch(`/api/curation/datasets/${encodeURIComponent(datasetId)}/audit`);
    if (res.status === 404) return null;
    const data = await handleResponse<{ audit_report: CurationAuditReport }>(res);
    return data.audit_report;
  },

  async listCurationJobs(datasetId?: string): Promise<CurationJobSummary[]> {
    const qs = datasetId ? `?datasetId=${encodeURIComponent(datasetId)}` : '';
    const res = await requestJson<{ jobs: CurationJobSummary[] }>(`/api/curation/jobs${qs}`);
    return res.jobs;
  },

  async getCurationJobScript(
    jobId: string,
  ): Promise<{ job_id: string; path: string; code: string }> {
    return requestJson<{ job_id: string; path: string; code: string }>(
      `/api/curation/jobs/${encodeURIComponent(jobId)}/script`,
    );
  },

  async runCurationAsync(
    files: File[],
    opts: { name?: string; userInstructions?: string; privacyMode?: boolean } = {},
  ): Promise<AsyncCurationStartResponse> {
    const fd = new FormData();
    for (const file of files) fd.append('files', file);
    if (opts.name) fd.append('name', opts.name);
    if (opts.userInstructions) fd.append('userInstructions', opts.userInstructions);
    if (typeof opts.privacyMode === 'boolean') fd.append('privacyMode', String(opts.privacyMode));
    const res = await apiFetch('/api/curation/run?async=true', { method: 'POST', body: fd });
    return handleResponse<AsyncCurationStartResponse>(res);
  },

  async cancelCurationJob(
    jobId: string,
  ): Promise<{ job_id: string; cancelled: boolean; status: string }> {
    return requestJson<{ job_id: string; cancelled: boolean; status: string }>(
      `/api/curation/jobs/${encodeURIComponent(jobId)}/cancel`,
      { method: 'POST' },
    );
  },

  subscribeCurationEvents(
    jobId: string,
    onEvent: (evt: CurationJobEvent) => void,
    onError?: () => void,
  ): () => void {
    const es = new EventSource(resolveApiUrl(`/api/curation/jobs/${encodeURIComponent(jobId)}/events`));
    es.onmessage = (msg) => {
      try {
        const parsed = JSON.parse(msg.data) as CurationJobEvent;
        onEvent(parsed);
        if (parsed.stage === 'done' || parsed.stage === 'failed' || parsed.stage === 'cancelled') {
          es.close();
        }
      } catch {
        // ignore malformed chunk
      }
    };
    es.onerror = () => {
      es.close();
      onError?.();
    };
    return () => es.close();
  },

  async curateFromDatasetAsync(
    datasetId: string,
    opts: { name?: string; userInstructions?: string; privacyMode?: boolean } = {},
  ): Promise<AsyncCurationStartResponse> {
    return requestJson<AsyncCurationStartResponse>(
      `/api/curation/run-from-dataset/${encodeURIComponent(datasetId)}?async=true`,
      { method: 'POST', body: JSON.stringify({ ...opts, async: true }) },
    );
  },

  async curateFromDatasetWithRecipe(
    datasetId: string,
    recipeId: string,
    name?: string,
  ): Promise<CurationRecipeRunResult> {
    const res = await apiFetch(
      `/api/curation/run-from-dataset/${encodeURIComponent(datasetId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipeId, name }),
      },
    );
    const text = await res.text();
    let data: Record<string, unknown> = {};
    if (text) {
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // non-json
      }
    }
    if (res.status === 422 && data.audit_report) {
      return data as unknown as CurationRecipeRunResult;
    }
    if (!res.ok) {
      throw new ApiError(
        typeof data.error === 'string' ? data.error : `Recipe execution failed (${res.status})`,
        res.status,
      );
    }
    return data as unknown as CurationRecipeRunResult;
  },

  // ---- Phase 6: Reusable Curation Recipes ----
  async listRecipes(): Promise<CurationRecipe[]> {
    const res = await requestJson<{ recipes: CurationRecipe[] }>('/api/recipes');
    return res.recipes;
  },

  async createRecipe(payload: CurationRecipeInput): Promise<CurationRecipe> {
    const res = await requestJson<{ recipe: CurationRecipe }>('/api/recipes', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.recipe;
  },

  async updateRecipe(
    id: string,
    payload: Partial<CurationRecipeInput>,
  ): Promise<CurationRecipe> {
    const res = await requestJson<{ recipe: CurationRecipe }>(
      `/api/recipes/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    );
    return res.recipe;
  },

  async deleteRecipe(id: string): Promise<void> {
    await handleResponse<void>(
      await apiFetch(`/api/recipes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    );
  },

  async runRecipeOnFiles(
    recipeId: string,
    files: File[],
    name?: string,
  ): Promise<CurationRecipeRunResult> {
    const fd = new FormData();
    for (const file of files) fd.append('files', file);
    if (name) fd.append('name', name);
    const res = await apiFetch(`/api/recipes/${encodeURIComponent(recipeId)}/run`, {
      method: 'POST',
      body: fd,
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    if (text) {
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // non-json
      }
    }
    if (res.status === 422 && data.audit_report) {
      return data as unknown as CurationRecipeRunResult;
    }
    if (!res.ok) {
      throw new ApiError(
        typeof data.error === 'string' ? data.error : `Recipe run failed (${res.status})`,
        res.status,
      );
    }
    return data as unknown as CurationRecipeRunResult;
  },

  async runRecipeOnDataset(
    recipeId: string,
    datasetId: string,
    name?: string,
  ): Promise<CurationRecipeRunResult> {
    const res = await apiFetch(`/api/recipes/${encodeURIComponent(recipeId)}/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ datasetId, name }),
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    if (text) {
      try {
        data = JSON.parse(text) as Record<string, unknown>;
      } catch {
        // non-json
      }
    }
    if (res.status === 422 && data.audit_report) {
      return data as unknown as CurationRecipeRunResult;
    }
    if (!res.ok) {
      throw new ApiError(
        typeof data.error === 'string' ? data.error : `Recipe run failed (${res.status})`,
        res.status,
      );
    }
    return data as unknown as CurationRecipeRunResult;
  },

  // ---- Phase 2: Universal Export, Blueprints & Snapshots ----
  getDatasetExportUrl(datasetId: string, format: DatasetExportFormat): string {
    return resolveApiUrl(
      `/api/datasets/${encodeURIComponent(datasetId)}/export?format=${encodeURIComponent(format)}`,
    );
  },

  getCurationExportUrl(jobId: string, format: 'parquet' | 'csv' = 'parquet'): string {
    return resolveApiUrl(
      `/api/curation/jobs/${encodeURIComponent(jobId)}/export?format=${encodeURIComponent(format)}`,
    );
  },

  getDashboardSnapshotUrl(dashboardId: string): string {
    return resolveApiUrl(`/api/dashboards/${encodeURIComponent(dashboardId)}/snapshot`);
  },

  async exportDashboardBlueprint(dashboardId: string): Promise<DashboardBlueprint> {
    const res = await requestJson<{ blueprint: DashboardBlueprint }>(
      `/api/dashboards/${encodeURIComponent(dashboardId)}/blueprint`,
    );
    return res.blueprint;
  },

  async importDashboardBlueprint(payload: {
    blueprint: DashboardBlueprint;
    name?: string;
    targetDatasetId?: string;
    datasetIdMap?: Record<string, string>;
  }): Promise<ImportBlueprintResult> {
    return requestJson<ImportBlueprintResult>('/api/dashboards/import-blueprint', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  // ---- Phase 5: SQL / DuckDB Query Lab & Semantic Relationships ----
  async listQueryLabTables(): Promise<QueryLabTableInfo[]> {
    const res = await requestJson<{ tables: QueryLabTableInfo[] }>('/api/query-lab/tables');
    return res.tables;
  },

  async executeQueryLab(payload: QueryLabExecuteRequest): Promise<QueryLabExecuteResult> {
    return requestJson<QueryLabExecuteResult>('/api/query-lab/execute', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async materializeQueryLab(payload: {
    name: string;
    description?: string | null;
    sql: string;
    savedQueryId?: string | null;
    maxRows?: number;
  }): Promise<QueryLabMaterializeResult> {
    return requestJson<QueryLabMaterializeResult>('/api/query-lab/materialize', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async pinQueryLab(payload: {
    name: string;
    sql: string;
    dashboardId?: string;
    newDashboardName?: string;
    widgetTitle?: string;
    chartConfig?: ChartConfig;
  }): Promise<QueryLabPinResult> {
    return requestJson<QueryLabPinResult>('/api/query-lab/pin', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async listSavedQueries(): Promise<SavedQuery[]> {
    const res = await requestJson<{ queries: SavedQuery[] }>('/api/query-lab/saved');
    return res.queries;
  },

  async createSavedQuery(payload: SavedQueryInput): Promise<SavedQuery> {
    const res = await requestJson<{ query: SavedQuery }>('/api/query-lab/saved', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.query;
  },

  async updateSavedQuery(id: string, payload: Partial<SavedQueryInput>): Promise<SavedQuery> {
    const res = await requestJson<{ query: SavedQuery }>(
      `/api/query-lab/saved/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    );
    return res.query;
  },

  async deleteSavedQuery(id: string): Promise<void> {
    await handleResponse<void>(
      await apiFetch(`/api/query-lab/saved/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    );
  },

  async listRelationships(): Promise<DatasetRelationship[]> {
    const res = await requestJson<{ relationships: DatasetRelationship[] }>(
      '/api/query-lab/relationships',
    );
    return res.relationships;
  },

  async createRelationship(payload: DatasetRelationshipInput): Promise<DatasetRelationship> {
    const res = await requestJson<{ relationship: DatasetRelationship }>(
      '/api/query-lab/relationships',
      { method: 'POST', body: JSON.stringify(payload) },
    );
    return res.relationship;
  },

  async deleteRelationship(id: string): Promise<void> {
    await handleResponse<void>(
      await apiFetch(`/api/query-lab/relationships/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    );
  },

  async suggestRelationships(): Promise<RelationshipSuggestion[]> {
    const res = await requestJson<{ suggestions: RelationshipSuggestion[] }>(
      '/api/query-lab/relationships/suggest',
      { method: 'POST' },
    );
    return res.suggestions;
  },

  async generateJoinSql(relationshipIds: string[]): Promise<string> {
    const res = await requestJson<{ sql: string }>('/api/query-lab/relationships/generate-sql', {
      method: 'POST',
      body: JSON.stringify({ relationshipIds }),
    });
    return res.sql;
  },

  // ---- Phase 7: Dataset Versioning, Schedules & Alerts ----
  async listDatasetVersions(datasetId: string): Promise<DatasetVersion[]> {
    const res = await requestJson<{ versions: DatasetVersion[] }>(
      `/api/datasets/${encodeURIComponent(datasetId)}/versions`,
    );
    return res.versions;
  },

  async diffDatasetVersions(
    datasetId: string,
    fromVersionId: string,
    toVersionId: string,
  ): Promise<DatasetVersionDiff> {
    const qs = new URLSearchParams({ from: fromVersionId, to: toVersionId }).toString();
    const res = await requestJson<{ diff: DatasetVersionDiff }>(
      `/api/datasets/${encodeURIComponent(datasetId)}/versions/diff?${qs}`,
    );
    return res.diff;
  },

  async rollbackDatasetVersion(
    datasetId: string,
    versionId: string,
  ): Promise<{ dataset: DatasetDetail; version: DatasetVersion | null }> {
    return requestJson<{ dataset: DatasetDetail; version: DatasetVersion | null }>(
      `/api/datasets/${encodeURIComponent(datasetId)}/versions/${encodeURIComponent(versionId)}/rollback`,
      { method: 'POST' },
    );
  },

  async listSchedules(datasetId?: string): Promise<RefreshSchedule[]> {
    const qs = datasetId ? `?datasetId=${encodeURIComponent(datasetId)}` : '';
    const res = await requestJson<{ schedules: RefreshSchedule[] }>(
      `/api/automation/schedules${qs}`,
    );
    return res.schedules;
  },

  async createSchedule(payload: RefreshScheduleInput): Promise<RefreshSchedule> {
    const res = await requestJson<{ schedule: RefreshSchedule }>('/api/automation/schedules', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.schedule;
  },

  async updateSchedule(
    id: string,
    payload: Partial<Pick<RefreshScheduleInput, 'name' | 'cronExpression' | 'enabled' | 'recipeId'>>,
  ): Promise<RefreshSchedule> {
    const res = await requestJson<{ schedule: RefreshSchedule }>(
      `/api/automation/schedules/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    );
    return res.schedule;
  },

  async deleteSchedule(id: string): Promise<void> {
    await handleResponse<void>(
      await apiFetch(`/api/automation/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    );
  },

  async runScheduleNow(
    id: string,
  ): Promise<{ schedule: RefreshSchedule; run: ScheduleRunLog }> {
    return requestJson<{ schedule: RefreshSchedule; run: ScheduleRunLog }>(
      `/api/automation/schedules/${encodeURIComponent(id)}/run`,
      { method: 'POST' },
    );
  },

  async listScheduleRuns(id: string): Promise<ScheduleRunLog[]> {
    const res = await requestJson<{ runs: ScheduleRunLog[] }>(
      `/api/automation/schedules/${encodeURIComponent(id)}/runs`,
    );
    return res.runs;
  },

  async listAlertRules(datasetId?: string): Promise<AlertRule[]> {
    const qs = datasetId ? `?datasetId=${encodeURIComponent(datasetId)}` : '';
    const res = await requestJson<{ rules: AlertRule[] }>(`/api/automation/alerts${qs}`);
    return res.rules;
  },

  async createAlertRule(payload: AlertRuleInput): Promise<AlertRule> {
    const res = await requestJson<{ rule: AlertRule }>('/api/automation/alerts', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.rule;
  },

  async updateAlertRule(
    id: string,
    payload: Partial<AlertRuleInput>,
  ): Promise<AlertRule> {
    const res = await requestJson<{ rule: AlertRule }>(
      `/api/automation/alerts/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    );
    return res.rule;
  },

  async deleteAlertRule(id: string): Promise<void> {
    await handleResponse<void>(
      await apiFetch(`/api/automation/alerts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    );
  },

  async evaluateAlertRule(id: string, force = false): Promise<AlertEvaluationResult> {
    return requestJson<AlertEvaluationResult>(
      `/api/automation/alerts/${encodeURIComponent(id)}/evaluate`,
      { method: 'POST', body: JSON.stringify({ force }) },
    );
  },

  async listAlertEvents(limit = 50): Promise<AlertEvent[]> {
    const res = await requestJson<{ events: AlertEvent[] }>(
      `/api/automation/alerts/events?limit=${encodeURIComponent(String(limit))}`,
    );
    return res.events;
  },

  // ---- Phase 8: Diagnostic & Predictive Analytics Suite ----
  async analyzeForecast(datasetId: string, payload: ForecastRequest): Promise<ForecastResult> {
    const res = await requestJson<{ result: ForecastResult }>(
      `/api/datasets/${encodeURIComponent(datasetId)}/analyze/forecast`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
    return res.result;
  },

  async analyzeDrivers(datasetId: string, payload: KeyDriversRequest): Promise<KeyDriversResult> {
    const res = await requestJson<{ result: KeyDriversResult }>(
      `/api/datasets/${encodeURIComponent(datasetId)}/analyze/drivers`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
    return res.result;
  },

  async analyzeCorrelations(
    datasetId: string,
    payload: CorrelationRequest,
  ): Promise<CorrelationMatrixResult> {
    const res = await requestJson<{ result: CorrelationMatrixResult }>(
      `/api/datasets/${encodeURIComponent(datasetId)}/analyze/correlations`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
    return res.result;
  },

  async analyzeAnomalies(
    datasetId: string,
    payload: AnomalyDetectionRequest,
  ): Promise<AnomalyDetectionResult> {
    const res = await requestJson<{ result: AnomalyDetectionResult }>(
      `/api/datasets/${encodeURIComponent(datasetId)}/analyze/anomalies`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
    return res.result;
  },

  // ---- Phase 9: Ask Your Data Copilot & Automated Executive Briefings ----
  async askData(payload: AskDataRequest): Promise<AskDataResponse> {
    const res = await requestJson<{ result: AskDataResponse }>('/api/ai/ask', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.result;
  },

  async generateDashboardBriefing(
    dashboardId: string,
    payload: GenerateBriefingRequest = {},
  ): Promise<DashboardBriefing> {
    const res = await requestJson<{ briefing: DashboardBriefing }>(
      `/api/ai/dashboards/${encodeURIComponent(dashboardId)}/briefing`,
      { method: 'POST', body: JSON.stringify(payload) },
    );
    return res.briefing;
  },

  async listDashboardBriefings(dashboardId: string): Promise<DashboardBriefing[]> {
    const res = await requestJson<{ briefings: DashboardBriefing[] }>(
      `/api/ai/dashboards/${encodeURIComponent(dashboardId)}/briefings`,
    );
    return res.briefings;
  },

  async deleteBriefing(id: string): Promise<void> {
    await handleResponse<void>(
      await apiFetch(`/api/ai/briefings/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    );
  },

  async listBriefingSchedules(dashboardId?: string): Promise<BriefingSchedule[]> {
    const qs = dashboardId ? `?dashboardId=${encodeURIComponent(dashboardId)}` : '';
    const res = await requestJson<{ schedules: BriefingSchedule[] }>(
      `/api/ai/briefing-schedules${qs}`,
    );
    return res.schedules;
  },

  async createBriefingSchedule(payload: BriefingScheduleInput): Promise<BriefingSchedule> {
    const res = await requestJson<{ schedule: BriefingSchedule }>('/api/ai/briefing-schedules', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res.schedule;
  },

  async deleteBriefingSchedule(id: string): Promise<void> {
    await handleResponse<void>(
      await apiFetch(`/api/ai/briefing-schedules/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    );
  },

  async runBriefingScheduleNow(
    id: string,
  ): Promise<{ briefing: DashboardBriefing; schedule: BriefingSchedule | null }> {
    return requestJson<{ briefing: DashboardBriefing; schedule: BriefingSchedule | null }>(
      `/api/ai/briefing-schedules/${encodeURIComponent(id)}/run`,
      { method: 'POST' },
    );
  },

  // ---- Phase 10: Personal API Tokens (Push API v1 & prism-cli) ----
  async listApiTokens(): Promise<ApiTokenPublic[]> {
    const res = await requestJson<{ tokens: ApiTokenPublic[] }>('/api/settings/tokens');
    return res.tokens;
  },

  async createApiToken(payload: CreateApiTokenInput): Promise<CreateApiTokenResult> {
    return requestJson<CreateApiTokenResult>('/api/settings/tokens', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async revokeApiToken(id: string): Promise<void> {
    await requestJson<{ ok: boolean }>(`/api/settings/tokens/${encodeURIComponent(id)}/revoke`, {
      method: 'POST',
    });
  },

  async deleteApiToken(id: string): Promise<void> {
    await handleResponse<void>(
      await apiFetch(`/api/settings/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    );
  },
};

export type { AiSettingsPublic };
