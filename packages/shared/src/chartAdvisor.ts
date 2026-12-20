import type {
  ChartConfig,
  ChartSuggestion,
  ColumnProfile,
  DateGranularity,
  SuggestionCategory,
} from './types.js';

const LIKELY_NON_SUMMABLE_NAME =
  /(^|[^a-z])(rate|ratio|pct|percent|percentage|avg|average|mean|score|rating|age|temp|temperature|price|lat|latitude|lng|lon|longitude|index|margin)([^a-z]|$)/i;

const LIKELY_CODE_COLUMN =
  /(^|[^a-z])(zip|postal|postcode|phone|ssn|isbn|sku|code|year)([^a-z]|$)/i;

function isRateOrAverageMetric(col: ColumnProfile): boolean {
  return col.numberFormat === 'percent' || LIKELY_NON_SUMMABLE_NAME.test(col.name);
}

function defaultAggregationFor(col: ColumnProfile): 'sum' | 'avg' {
  return isRateOrAverageMetric(col) ? 'avg' : 'sum';
}

function aggLabel(agg: 'sum' | 'avg' | 'count'): string {
  switch (agg) {
    case 'sum':
      return 'Total';
    case 'avg':
      return 'Average';
    case 'count':
      return 'Count of';
  }
}

function measureScore(col: ColumnProfile, rowCount: number): number {
  if (col.type !== 'number' || col.isLikelyId) return -1;
  if (col.nonNullCount === 0) return -1;
  let score = 50;
  const completeness = rowCount > 0 ? col.nonNullCount / rowCount : 1;
  score += completeness * 20;
  if (col.numberFormat === 'currency') score += 20;
  if (col.distinctCount >= 5) score += 10;
  if (col.distinctCount <= 1) score -= 30;
  if (LIKELY_CODE_COLUMN.test(col.name)) score -= 35;
  return score;
}

function categoryScore(col: ColumnProfile, rowCount: number): number {
  if (col.type !== 'category' && col.type !== 'boolean') return -1;
  if (col.distinctCount < 2 || col.distinctCount > 45) return -1;
  let score = 50;
  const completeness = rowCount > 0 ? col.nonNullCount / rowCount : 1;
  score += completeness * 20;
  if (col.distinctCount >= 3 && col.distinctCount <= 10) score += 25;
  else if (col.distinctCount <= 20) score += 12;
  else score -= 5;
  return score;
}

function dateScore(col: ColumnProfile, rowCount: number): number {
  if (col.type !== 'date' || col.distinctCount < 2) return -1;
  const completeness = rowCount > 0 ? col.nonNullCount / rowCount : 1;
  return 60 + completeness * 25 + Math.min(col.distinctCount, 30) * 0.5;
}

function avgLabelLength(col: ColumnProfile): number {
  if (!col.topValues || col.topValues.length === 0) return 8;
  const total = col.topValues.reduce((sum, item) => sum + item.value.length, 0);
  return total / col.topValues.length;
}

function hasOnlyNonNegativeValues(col: ColumnProfile): boolean {
  return typeof col.min === 'number' && col.min >= 0;
}

function formatGranularityNoun(granularity?: DateGranularity): string {
  switch (granularity) {
    case 'day':
      return 'daily';
    case 'week':
      return 'weekly';
    case 'month':
      return 'monthly';
    case 'quarter':
      return 'quarterly';
    case 'year':
      return 'yearly';
    default:
      return 'over time';
  }
}

export function generateChartSuggestions(
  columns: ColumnProfile[],
  rowCount: number,
): ChartSuggestion[] {
  if (columns.length === 0 || rowCount === 0) {
    return [];
  }

  const dates = columns
    .filter((c) => dateScore(c, rowCount) > 0)
    .sort((a, b) => dateScore(b, rowCount) - dateScore(a, rowCount));

  const measures = columns
    .filter((c) => measureScore(c, rowCount) > 0)
    .sort((a, b) => measureScore(b, rowCount) - measureScore(a, rowCount));

  const categories = columns
    .filter((c) => categoryScore(c, rowCount) > 0)
    .sort((a, b) => categoryScore(b, rowCount) - categoryScore(a, rowCount));

  const candidates: Array<Omit<ChartSuggestion, 'id'>> = [];
  const seenKeys = new Set<string>();

  const addCandidate = (
    score: number,
    category: SuggestionCategory,
    reason: string,
    config: ChartConfig,
  ) => {
    const key = [
      config.chartType,
      config.xColumn ?? '',
      config.yColumn ?? '',
      config.seriesColumn ?? '',
      config.aggregation,
    ].join('|');
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    candidates.push({ score, category, reason, config });
  };

  const primaryDate = dates[0];
  const primaryMeasure = measures[0];
  const secondaryMeasure = measures[1];
  const primaryCategory = categories[0];
  const secondaryCategory = categories[1];
  const lowCardCategory = categories.find((c) => c.distinctCount >= 2 && c.distinctCount <= 6);
  const donutCategory = categories.find((c) => c.distinctCount >= 2 && c.distinctCount <= 7);

  // 1. KPI Summary Cards
  if (primaryMeasure) {
    const agg = defaultAggregationFor(primaryMeasure);
    addCandidate(
      98,
      'kpi',
      `Headline ${aggLabel(agg).toLowerCase()} metric for ${primaryMeasure.name}`,
      {
        chartType: 'kpi',
        title: `${aggLabel(agg)} ${primaryMeasure.name}`,
        yColumn: primaryMeasure.name,
        aggregation: agg,
        kpiSparklineDateColumn: primaryDate?.name,
        dateGranularity: primaryDate?.dateGranularity ?? 'month',
        colorPalette: 'indigo',
      },
    );
  }

  if (secondaryMeasure) {
    const agg = defaultAggregationFor(secondaryMeasure);
    addCandidate(
      95,
      'kpi',
      `Headline ${aggLabel(agg).toLowerCase()} metric for ${secondaryMeasure.name}`,
      {
        chartType: 'kpi',
        title: `${aggLabel(agg)} ${secondaryMeasure.name}`,
        yColumn: secondaryMeasure.name,
        aggregation: agg,
        kpiSparklineDateColumn: primaryDate?.name,
        dateGranularity: primaryDate?.dateGranularity ?? 'month',
        colorPalette: 'sunset',
      },
    );
  }

  addCandidate(92, 'kpi', 'Total number of records in this dataset', {
    chartType: 'kpi',
    title: 'Total Records',
    aggregation: 'count',
    kpiSparklineDateColumn: primaryDate?.name,
    dateGranularity: primaryDate?.dateGranularity ?? 'month',
    colorPalette: 'forest',
  });

  // 2. Time-Series Trends
  if (primaryDate && primaryMeasure) {
    const agg = defaultAggregationFor(primaryMeasure);
    const gran = primaryDate.dateGranularity ?? 'month';
    addCandidate(
      94,
      'trend',
      `Tracks ${primaryMeasure.name} ${formatGranularityNoun(gran)} across ${primaryDate.name}`,
      {
        chartType: 'area',
        title: `${primaryMeasure.name} Over Time`,
        subtitle: `${aggLabel(agg)} by ${gran}`,
        xColumn: primaryDate.name,
        yColumn: primaryMeasure.name,
        aggregation: agg,
        dateGranularity: gran,
        sortBy: 'x_asc',
        smoothLine: true,
        showLegend: false,
        colorPalette: 'ocean',
      },
    );

    if (lowCardCategory) {
      addCandidate(
        87,
        'trend',
        `Compares ${primaryMeasure.name} trends across ${lowCardCategory.distinctCount} ${lowCardCategory.name} segments`,
        {
          chartType: 'line',
          title: `${primaryMeasure.name} Trend by ${lowCardCategory.name}`,
          subtitle: `${aggLabel(agg)} by ${gran}`,
          xColumn: primaryDate.name,
          yColumn: primaryMeasure.name,
          seriesColumn: lowCardCategory.name,
          aggregation: agg,
          dateGranularity: gran,
          sortBy: 'x_asc',
          smoothLine: true,
          showLegend: true,
          colorPalette: 'vivid',
        },
      );
    }
  } else if (primaryDate) {
    const gran = primaryDate.dateGranularity ?? 'month';
    addCandidate(
      90,
      'trend',
      `Tracks record volume ${formatGranularityNoun(gran)} across ${primaryDate.name}`,
      {
        chartType: 'area',
        title: `Records Over Time`,
        subtitle: `Count by ${gran}`,
        xColumn: primaryDate.name,
        aggregation: 'count',
        dateGranularity: gran,
        sortBy: 'x_asc',
        smoothLine: true,
        colorPalette: 'indigo',
      },
    );
  }

  // 3. Categorical Comparison (Bar / Horizontal Bar)
  if (primaryCategory && primaryMeasure) {
    const agg = defaultAggregationFor(primaryMeasure);
    const useHorizontal = primaryCategory.distinctCount > 8 || avgLabelLength(primaryCategory) > 13;
    addCandidate(
      91,
      'comparison',
      `Ranks ${primaryCategory.name} groups by ${aggLabel(agg).toLowerCase()} ${primaryMeasure.name}`,
      {
        chartType: useHorizontal ? 'horizontal_bar' : 'bar',
        title: `${primaryMeasure.name} by ${primaryCategory.name}`,
        subtitle: `${aggLabel(agg)} across top categories`,
        xColumn: primaryCategory.name,
        yColumn: primaryMeasure.name,
        aggregation: agg,
        sortBy: 'y_desc',
        limit: 15,
        showLegend: false,
        colorPalette: 'indigo',
      },
    );
  }

  // Secondary categorical comparison if another measure or category exists
  if (secondaryCategory && primaryMeasure) {
    const agg = defaultAggregationFor(primaryMeasure);
    const useHorizontal =
      secondaryCategory.distinctCount > 8 || avgLabelLength(secondaryCategory) > 13;
    addCandidate(
      82,
      'comparison',
      `Breaks down ${primaryMeasure.name} across ${secondaryCategory.name}`,
      {
        chartType: useHorizontal ? 'horizontal_bar' : 'bar',
        title: `${primaryMeasure.name} by ${secondaryCategory.name}`,
        xColumn: secondaryCategory.name,
        yColumn: primaryMeasure.name,
        aggregation: agg,
        sortBy: 'y_desc',
        limit: 15,
        colorPalette: 'sunset',
      },
    );
  }

  // 4. Part-to-Whole Donut Chart
  if (donutCategory) {
    if (primaryMeasure && hasOnlyNonNegativeValues(primaryMeasure) && defaultAggregationFor(primaryMeasure) === 'sum') {
      addCandidate(
        86,
        'composition',
        `Shows proportional share of ${primaryMeasure.name} across ${donutCategory.distinctCount} ${donutCategory.name} groups`,
        {
          chartType: 'donut',
          title: `${primaryMeasure.name} Share by ${donutCategory.name}`,
          xColumn: donutCategory.name,
          yColumn: primaryMeasure.name,
          aggregation: 'sum',
          sortBy: 'y_desc',
          limit: 8,
          showLegend: true,
          colorPalette: 'vivid',
        },
      );
    } else {
      addCandidate(
        84,
        'composition',
        `Shows record composition across ${donutCategory.distinctCount} ${donutCategory.name} categories`,
        {
          chartType: 'donut',
          title: `Share by ${donutCategory.name}`,
          xColumn: donutCategory.name,
          aggregation: 'count',
          sortBy: 'y_desc',
          limit: 8,
          showLegend: true,
          colorPalette: 'vivid',
        },
      );
    }
  }

  // 5. Stacked Bar (Two Categories + Measure or Count)
  if (
    primaryCategory &&
    secondaryCategory &&
    primaryCategory.distinctCount <= 12 &&
    secondaryCategory.distinctCount <= 7
  ) {
    const agg = primaryMeasure ? defaultAggregationFor(primaryMeasure) : 'count';
    addCandidate(
      81,
      'comparison',
      `Compares ${primaryCategory.name} segmented by ${secondaryCategory.name}`,
      {
        chartType: 'stacked_bar',
        title: primaryMeasure
          ? `${primaryMeasure.name} by ${primaryCategory.name} & ${secondaryCategory.name}`
          : `Records by ${primaryCategory.name} & ${secondaryCategory.name}`,
        xColumn: primaryCategory.name,
        yColumn: primaryMeasure?.name,
        seriesColumn: secondaryCategory.name,
        aggregation: agg,
        sortBy: 'y_desc',
        limit: 12,
        showLegend: true,
        colorPalette: 'ocean',
      },
    );
  }

  // 6. Scatter Plot (Relationship between 2 numeric columns)
  if (primaryMeasure && secondaryMeasure && primaryMeasure.distinctCount >= 5 && secondaryMeasure.distinctCount >= 5) {
    addCandidate(
      83,
      'relationship',
      `Explores relationship between ${primaryMeasure.name} and ${secondaryMeasure.name}`,
      {
        chartType: 'scatter',
        title: `${secondaryMeasure.name} vs. ${primaryMeasure.name}`,
        xColumn: primaryMeasure.name,
        yColumn: secondaryMeasure.name,
        seriesColumn: lowCardCategory?.name,
        aggregation: 'sum',
        showLegend: Boolean(lowCardCategory),
        colorPalette: 'sunset',
      },
    );
  }

  // 7. Distribution Histogram
  const histMeasure = measures.find((m) => m.distinctCount >= 8 && !LIKELY_CODE_COLUMN.test(m.name));
  if (histMeasure) {
    addCandidate(
      79,
      'distribution',
      `Visualizes the frequency distribution and spread of ${histMeasure.name}`,
      {
        chartType: 'histogram',
        title: `Distribution of ${histMeasure.name}`,
        xColumn: histMeasure.name,
        aggregation: 'count',
        binCount: 12,
        colorPalette: 'forest',
      },
    );
  }

  // 8. 2D Heatmap (Two Categories)
  if (
    primaryCategory &&
    secondaryCategory &&
    primaryCategory.distinctCount >= 2 &&
    primaryCategory.distinctCount <= 12 &&
    secondaryCategory.distinctCount >= 2 &&
    secondaryCategory.distinctCount <= 12
  ) {
    const agg = primaryMeasure ? defaultAggregationFor(primaryMeasure) : 'count';
    addCandidate(
      76,
      'relationship',
      `Highlights hotspots across ${primaryCategory.name} × ${secondaryCategory.name}`,
      {
        chartType: 'heatmap',
        title: primaryMeasure
          ? `${primaryMeasure.name} Matrix: ${primaryCategory.name} × ${secondaryCategory.name}`
          : `Activity Matrix: ${primaryCategory.name} × ${secondaryCategory.name}`,
        xColumn: primaryCategory.name,
        yColumn: secondaryCategory.name,
        sizeColumn: primaryMeasure?.name,
        aggregation: agg,
        colorPalette: 'indigo',
      },
    );
  }

  // 9. Frequency Bar Fallback when no numeric measures exist
  if (measures.length === 0) {
    for (const cat of categories.slice(0, 3)) {
      const useHorizontal = cat.distinctCount > 8 || avgLabelLength(cat) > 13;
      addCandidate(
        85,
        'comparison',
        `Shows the most frequent values in ${cat.name}`,
        {
          chartType: useHorizontal ? 'horizontal_bar' : 'bar',
          title: `Records by ${cat.name}`,
          xColumn: cat.name,
          aggregation: 'count',
          sortBy: 'y_desc',
          limit: 15,
          colorPalette: 'indigo',
        },
      );
    }
  }

  // Keep up to 3 KPIs + up to 7 diverse charts:
  // First select the top-scoring chart from each analytical category for diversity,
  // then fill remaining slots up to 7 by highest score.
  const kpis = candidates
    .filter((c) => c.category === 'kpi')
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  const nonKpiSorted = candidates
    .filter((c) => c.category !== 'kpi')
    .sort((a, b) => b.score - a.score);

  const picked = new Set<number>();
  const seenCategories = new Set<SuggestionCategory>();
  const charts: Array<Omit<ChartSuggestion, 'id'>> = [];

  for (let i = 0; i < nonKpiSorted.length && charts.length < 7; i++) {
    const item = nonKpiSorted[i]!;
    if (!seenCategories.has(item.category)) {
      seenCategories.add(item.category);
      picked.add(i);
      charts.push(item);
    }
  }

  for (let i = 0; i < nonKpiSorted.length && charts.length < 7; i++) {
    if (!picked.has(i)) {
      charts.push(nonKpiSorted[i]!);
    }
  }

  charts.sort((a, b) => b.score - a.score);

  return [...kpis, ...charts].map((item, idx) => ({
    ...item,
    id: `sug-${idx + 1}`,
  }));
}
