import { describe, expect, it } from 'vitest';
import { generateChartSuggestions } from '../chartAdvisor.js';
import type { ColumnProfile } from '../types.js';

function col(partial: Partial<ColumnProfile> & { name: string; type: ColumnProfile['type'] }): ColumnProfile {
  return {
    storageName: `c_${partial.name.toLowerCase()}`,
    nonNullCount: 100,
    nullCount: 0,
    distinctCount: 10,
    sampleValues: [],
    ...partial,
  };
}

describe('generateChartSuggestions', () => {
  it('returns empty list for empty schema or zero rows', () => {
    expect(generateChartSuggestions([], 100)).toEqual([]);
    expect(generateChartSuggestions([col({ name: 'Amount', type: 'number' })], 0)).toEqual([]);
  });

  it('generates rich KPI, trend, comparison, composition, relationship, and distribution charts for mixed datasets', () => {
    const columns: ColumnProfile[] = [
      col({ name: 'order_id', type: 'number', isLikelyId: true, distinctCount: 100 }),
      col({ name: 'Order Date', type: 'date', dateGranularity: 'month', distinctCount: 24 }),
      col({ name: 'Region', type: 'category', distinctCount: 4, topValues: [{ value: 'North', count: 25 }] }),
      col({ name: 'Category', type: 'category', distinctCount: 6, topValues: [{ value: 'Software', count: 30 }] }),
      col({
        name: 'Revenue',
        type: 'number',
        numberFormat: 'currency',
        currencySymbol: '$',
        min: 10,
        max: 5000,
        distinctCount: 90,
      }),
      col({
        name: 'Margin %',
        type: 'number',
        numberFormat: 'percent',
        min: 5,
        max: 60,
        distinctCount: 45,
      }),
    ];

    const suggestions = generateChartSuggestions(columns, 100);
    const types = suggestions.map((s) => s.config.chartType);

    // Should NEVER sum order_id
    expect(suggestions.some((s) => s.config.yColumn === 'order_id' || s.config.xColumn === 'order_id')).toBe(false);

    // Should include KPI, time series, categorical bar, donut, scatter, histogram
    expect(types).toContain('kpi');
    expect(types).toContain('area');
    expect(types).toContain('bar');
    expect(types).toContain('donut');
    expect(types).toContain('scatter');
    expect(types).toContain('histogram');

    // Percent metric should default to avg aggregation
    const marginKpi = suggestions.find((s) => s.config.chartType === 'kpi' && s.config.yColumn === 'Margin %');
    expect(marginKpi?.config.aggregation).toBe('avg');

    // Currency revenue KPI should default to sum and link date sparkline
    const revenueKpi = suggestions.find((s) => s.config.chartType === 'kpi' && s.config.yColumn === 'Revenue');
    expect(revenueKpi?.config.aggregation).toBe('sum');
    expect(revenueKpi?.config.kpiSparklineDateColumn).toBe('Order Date');
  });

  it('produces frequency bar and donut charts for category-only datasets without numeric columns', () => {
    const columns: ColumnProfile[] = [
      col({ name: 'Status', type: 'category', distinctCount: 3 }),
      col({ name: 'Department', type: 'category', distinctCount: 12 }),
    ];

    const suggestions = generateChartSuggestions(columns, 50);
    expect(suggestions.length).toBeGreaterThanOrEqual(3);
    expect(suggestions.some((s) => s.config.chartType === 'horizontal_bar')).toBe(true);
    expect(suggestions.some((s) => s.config.chartType === 'donut')).toBe(true);
    expect(suggestions.every((s) => s.config.aggregation === 'count')).toBe(true);
  });
});
