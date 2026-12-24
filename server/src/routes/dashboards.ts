import crypto from 'node:crypto';
import { Router } from 'express';
import {
  createDashboardSchema,
  createWidgetSchema,
  importBlueprintRequestSchema,
  updateDashboardLayoutSchema,
  updateDashboardSchema,
  updateWidgetSchema,
  type DashboardFilterDefinition,
} from '@prism/shared';
import type { AppDatabase } from '../db/database.js';
import type { AnalyticsRepository } from '../db/repository.js';
import {
  buildDashboardHtmlSnapshotAsync,
  exportDashboardBlueprint,
  importDashboardBlueprint,
} from '../services/exportService.js';

export function createDashboardsRouter(repo: AnalyticsRepository, appDb?: AppDatabase): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    res.json({ dashboards: repo.listDashboards() });
  });

  router.post('/', (req, res, next) => {
    try {
      const parsed = createDashboardSchema.parse(req.body);
      const initialFilters: DashboardFilterDefinition[] = [];

      const sourceDataset = parsed.fromDatasetId
        ? repo.getDatasetDetail(parsed.fromDatasetId)
        : null;

      if (parsed.fromDatasetId && !sourceDataset) {
        res.status(404).json({ error: 'Source dataset not found.' });
        return;
      }

      if (sourceDataset) {
        const topCategory = sourceDataset.columns.find(
          (c) => (c.type === 'category' || c.type === 'boolean') && c.distinctCount >= 2 && c.distinctCount <= 40,
        );
        if (topCategory) {
          initialFilters.push({
            id: `flt-${crypto.randomBytes(4).toString('hex')}`,
            label: topCategory.name,
            columnName: topCategory.name,
            filterType: 'multiselect',
          });
        }
        const topDate = sourceDataset.columns.find((c) => c.type === 'date' && c.distinctCount >= 2);
        if (topDate) {
          initialFilters.push({
            id: `flt-${crypto.randomBytes(4).toString('hex')}`,
            label: topDate.name,
            columnName: topDate.name,
            filterType: 'date_range',
          });
        }
      }

      const created = repo.createDashboard({
        name: parsed.name,
        description: parsed.description ?? null,
        globalFilters: initialFilters,
      });

      if (sourceDataset && sourceDataset.suggestions.length > 0) {
        const kpis = sourceDataset.suggestions
          .filter((s) => s.config.chartType === 'kpi')
          .slice(0, 3);
        const charts = sourceDataset.suggestions
          .filter((s) => s.config.chartType !== 'kpi')
          .slice(0, 6);

        const kpiWidth = kpis.length === 1 ? 12 : kpis.length === 2 ? 6 : 4;
        let currentY = 0;

        kpis.forEach((sug, idx) => {
          repo.addWidget({
            dashboardId: created.id,
            datasetId: sourceDataset.id,
            title: sug.config.title,
            subtitle: sug.reason,
            chartConfig: sug.config,
            layout: { x: idx * kpiWidth, y: 0, w: kpiWidth, h: 3, minW: 3, minH: 2 },
          });
        });

        if (kpis.length > 0) {
          currentY = 3;
        }

        charts.forEach((sug, idx) => {
          const col = idx % 2;
          const row = Math.floor(idx / 2);
          repo.addWidget({
            dashboardId: created.id,
            datasetId: sourceDataset.id,
            title: sug.config.title,
            subtitle: sug.config.subtitle ?? sug.reason,
            chartConfig: sug.config,
            layout: {
              x: col * 6,
              y: currentY + row * 6,
              w: 6,
              h: 6,
              minW: 4,
              minH: 4,
            },
          });
        });
      }

      const full = repo.getDashboardDetail(created.id)!;
      res.status(201).json({ dashboard: full });
    } catch (err) {
      next(err);
    }
  });

  router.post('/import-blueprint', (req, res, next) => {
    try {
      const parsed = importBlueprintRequestSchema.parse(req.body);
      const result = importDashboardBlueprint(repo, parsed);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id/blueprint', (req, res) => {
    const blueprint = exportDashboardBlueprint(repo, req.params.id);
    if (!blueprint) {
      res.status(404).json({ error: 'Dashboard not found.' });
      return;
    }
    res.json({ blueprint });
  });

  router.get('/:id/snapshot', async (req, res, next) => {
    try {
      if (!appDb) {
        res.status(501).json({ error: 'Snapshot generator is unavailable.' });
        return;
      }
      const snapshot = await buildDashboardHtmlSnapshotAsync(appDb, repo, req.params.id);
      if (!snapshot) {
        res.status(404).json({ error: 'Dashboard not found.' });
        return;
      }
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${snapshot.fileName}"`);
      res.send(snapshot.html);
    } catch (err) {
      next(err);
    }
  });

  router.get('/:id', (req, res) => {
    const dashboard = repo.getDashboardDetail(req.params.id);
    if (!dashboard) {
      res.status(404).json({ error: 'Dashboard not found.' });
      return;
    }
    res.json({ dashboard });
  });

  router.patch('/:id', (req, res, next) => {
    try {
      const parsed = updateDashboardSchema.parse(req.body);
      const updated = repo.updateDashboard(req.params.id, parsed);
      if (!updated) {
        res.status(404).json({ error: 'Dashboard not found.' });
        return;
      }
      res.json({ dashboard: updated });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id', (req, res) => {
    const deleted = repo.deleteDashboard(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Dashboard not found.' });
      return;
    }
    res.status(204).send();
  });

  router.post('/:id/widgets', (req, res, next) => {
    try {
      const dashboard = repo.getDashboardDetail(req.params.id);
      if (!dashboard) {
        res.status(404).json({ error: 'Dashboard not found.' });
        return;
      }
      const parsed = createWidgetSchema.parse(req.body);
      const dataset = repo.getDatasetDetail(parsed.datasetId);
      if (!dataset) {
        res.status(404).json({ error: 'Dataset not found.' });
        return;
      }

      const widget = repo.addWidget({
        dashboardId: dashboard.id,
        datasetId: parsed.datasetId,
        title: parsed.title,
        subtitle: parsed.subtitle ?? null,
        chartConfig: parsed.chartConfig,
        layout: parsed.layout,
      });

      res.status(201).json({ widget });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id/widgets/:widgetId', (req, res, next) => {
    try {
      const parsed = updateWidgetSchema.parse(req.body);
      const updated = repo.updateWidget(req.params.id, req.params.widgetId, parsed);
      if (!updated) {
        res.status(404).json({ error: 'Widget not found.' });
        return;
      }
      res.json({ widget: updated });
    } catch (err) {
      next(err);
    }
  });

  router.put('/:id/layout', (req, res, next) => {
    try {
      const parsed = updateDashboardLayoutSchema.parse(req.body);
      const updated = repo.updateDashboardLayouts(req.params.id, parsed.layouts);
      if (!updated) {
        res.status(404).json({ error: 'Dashboard not found.' });
        return;
      }
      res.json({ dashboard: updated });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/:id/widgets/:widgetId', (req, res) => {
    const deleted = repo.deleteWidget(req.params.id, req.params.widgetId);
    if (!deleted) {
      res.status(404).json({ error: 'Widget not found.' });
      return;
    }
    res.status(204).send();
  });

  return router;
}
