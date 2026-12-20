import type {
  ChartConfig,
  ChartQueryRequest,
  ChartQueryResult,
  ColumnValuesResponse,
  DashboardDetail,
  DashboardFilterDefinition,
  DashboardSummary,
  DashboardWidget,
  DataPreviewResult,
  DatasetDetail,
  DatasetSummary,
  SqlEngine,
  SqlTableInfo,
  TableQueryResult,
  WidgetLayout,
} from '@prism/shared';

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

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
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
    const res = await requestJson<{ datasets: DatasetSummary[] }>('/api/datasets');
    return res.datasets;
  },

  async getDataset(id: string): Promise<DatasetDetail> {
    const res = await requestJson<{ dataset: DatasetDetail }>(`/api/datasets/${encodeURIComponent(id)}`);
    return res.dataset;
  },

  async updateDataset(
    id: string,
    updates: { name?: string; description?: string | null },
  ): Promise<DatasetDetail> {
    const res = await requestJson<{ dataset: DatasetDetail }>(
      `/api/datasets/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(updates) },
    );
    return res.dataset;
  },

  async deleteDataset(id: string): Promise<void> {
    await handleResponse<void>(
      await fetch(`/api/datasets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    );
  },

  async inspectUploadedFile(
    file: File,
    opts?: { sheetName?: string; jsonPath?: string; delimiter?: string },
  ): Promise<DataPreviewResult> {
    const fd = new FormData();
    fd.append('file', file);
    if (opts?.sheetName) fd.append('sheetName', opts.sheetName);
    if (opts?.jsonPath) fd.append('jsonPath', opts.jsonPath);
    if (opts?.delimiter) fd.append('delimiter', opts.delimiter);
    const res = await fetch('/api/datasets/upload/inspect', { method: 'POST', body: fd });
    return handleResponse<DataPreviewResult>(res);
  },

  async uploadFileDataset(
    file: File,
    opts: { name?: string; description?: string; sheetName?: string; jsonPath?: string },
  ): Promise<DatasetDetail> {
    const fd = new FormData();
    fd.append('file', file);
    if (opts.name) fd.append('name', opts.name);
    if (opts.description) fd.append('description', opts.description);
    if (opts.sheetName) fd.append('sheetName', opts.sheetName);
    if (opts.jsonPath) fd.append('jsonPath', opts.jsonPath);
    const res = await fetch('/api/datasets/upload', { method: 'POST', body: fd });
    const data = await handleResponse<{ dataset: DatasetDetail }>(res);
    return data.dataset;
  },

  async replaceDatasetFile(
    datasetId: string,
    file: File,
    opts?: { sheetName?: string; jsonPath?: string },
  ): Promise<DatasetDetail> {
    const fd = new FormData();
    fd.append('file', file);
    if (opts?.sheetName) fd.append('sheetName', opts.sheetName);
    if (opts?.jsonPath) fd.append('jsonPath', opts.jsonPath);
    const res = await fetch(`/api/datasets/${encodeURIComponent(datasetId)}/replace-file`, {
      method: 'POST',
      body: fd,
    });
    const data = await handleResponse<{ dataset: DatasetDetail }>(res);
    return data.dataset;
  },

  async previewUrl(payload: {
    url: string;
    format: 'auto' | 'json' | 'csv';
    jsonPath?: string;
    headers?: Record<string, string>;
  }): Promise<DataPreviewResult> {
    return requestJson<DataPreviewResult>('/api/datasets/url/preview', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async connectUrlDataset(payload: {
    name: string;
    description?: string;
    url: string;
    format: 'auto' | 'json' | 'csv';
    jsonPath?: string;
    headers?: Record<string, string>;
    maxRows?: number;
  }): Promise<DatasetDetail> {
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
    const res = await fetch('/api/datasets/sql/upload-sqlite', { method: 'POST', body: fd });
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
    return requestJson<ChartQueryResult>(`/api/datasets/${encodeURIComponent(id)}/query`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async getDatasetRows(
    id: string,
    opts: { page?: number; pageSize?: number; sortBy?: string; sortDir?: 'asc' | 'desc'; search?: string } = {},
  ): Promise<TableQueryResult> {
    const params = new URLSearchParams();
    if (opts.page) params.set('page', String(opts.page));
    if (opts.pageSize) params.set('pageSize', String(opts.pageSize));
    if (opts.sortBy) params.set('sortBy', opts.sortBy);
    if (opts.sortDir) params.set('sortDir', opts.sortDir);
    if (opts.search) params.set('search', opts.search);
    const qs = params.toString();
    return requestJson<TableQueryResult>(
      `/api/datasets/${encodeURIComponent(id)}/rows${qs ? `?${qs}` : ''}`,
    );
  },

  async getColumnValues(id: string, column: string, search?: string): Promise<ColumnValuesResponse> {
    const qs = search ? `?search=${encodeURIComponent(search)}` : '';
    return requestJson<ColumnValuesResponse>(
      `/api/datasets/${encodeURIComponent(id)}/columns/${encodeURIComponent(column)}/values${qs}`,
    );
  },

  // ---- Dashboards ----
  async listDashboards(): Promise<DashboardSummary[]> {
    const res = await requestJson<{ dashboards: DashboardSummary[] }>('/api/dashboards');
    return res.dashboards;
  },

  async getDashboard(id: string): Promise<DashboardDetail> {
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
    },
  ): Promise<DashboardDetail> {
    const res = await requestJson<{ dashboard: DashboardDetail }>(
      `/api/dashboards/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) },
    );
    return res.dashboard;
  },

  async deleteDashboard(id: string): Promise<void> {
    await handleResponse<void>(
      await fetch(`/api/dashboards/${encodeURIComponent(id)}`, { method: 'DELETE' }),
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
    const res = await requestJson<{ dashboard: DashboardDetail }>(
      `/api/dashboards/${encodeURIComponent(dashboardId)}/layout`,
      { method: 'PUT', body: JSON.stringify({ layouts }) },
    );
    return res.dashboard;
  },

  async deleteWidget(dashboardId: string, widgetId: string): Promise<void> {
    await handleResponse<void>(
      await fetch(
        `/api/dashboards/${encodeURIComponent(dashboardId)}/widgets/${encodeURIComponent(widgetId)}`,
        { method: 'DELETE' },
      ),
    );
  },
};
