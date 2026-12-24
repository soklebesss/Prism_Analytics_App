import type {
  ChartType,
  ColorPaletteId,
  NumberFormatHint,
  WorkspaceSettings,
} from '@prism/shared';

let activeWorkspaceSettings: WorkspaceSettings | null = null;

export function setWorkspaceFormatting(settings: WorkspaceSettings | null): void {
  activeWorkspaceSettings = settings;
}

export function getWorkspaceFormatting(): WorkspaceSettings | null {
  return activeWorkspaceSettings;
}

export const COLOR_PALETTES: Record<ColorPaletteId, string[]> = {
  indigo: ['#1449d6', '#d81e73', '#0d9445', '#d97214', '#0284c7', '#7c3aed', '#0f766e', '#e11d48'],
  ocean: ['#1140c7', '#1f6bff', '#0284c7', '#0d9445', '#0891b2', '#3b82f6', '#1e3a8a', '#0ea5e9'],
  sunset: ['#d81e73', '#d97214', '#1449d6', '#e11d48', '#ea580c', '#9333ea', '#0284c7', '#ca8a04'],
  forest: ['#0d9445', '#0f766e', '#1449d6', '#16a34a', '#0284c7', '#d81e73', '#059669', '#d97214'],
  vivid: ['#1449d6', '#0d9445', '#d81e73', '#d97214', '#0284c7', '#9333ea', '#0f766e', '#e11d48'],
  colorblind_safe: ['#648fff', '#785ef0', '#dc267f', '#fe6100', '#ffb000', '#0072b2', '#009e73', '#56b4e9'],
  okabe_ito: ['#0072b2', '#e69f00', '#009e73', '#cc79a7', '#56b4e9', '#d55e00', '#f0e442', '#333333'],
};

export const DARK_COLOR_PALETTES: Record<ColorPaletteId, string[]> = {
  indigo: ['#4b8bff', '#ff4f9e', '#26d973', '#ff9f43', '#38bdf8', '#a78bfa', '#2dd4bf', '#fb7185'],
  ocean: ['#4b8bff', '#38bdf8', '#60a5fa', '#26d973', '#22d3ee', '#818cf8', '#3b82f6', '#2dd4bf'],
  sunset: ['#ff4f9e', '#ff9f43', '#4b8bff', '#fb7185', '#fb923c', '#c084fc', '#38bdf8', '#facc15'],
  forest: ['#26d973', '#2dd4bf', '#4b8bff', '#4ade80', '#38bdf8', '#ff4f9e', '#34d399', '#ff9f43'],
  vivid: ['#4b8bff', '#26d973', '#ff4f9e', '#ff9f43', '#38bdf8', '#c084fc', '#2dd4bf', '#fb7185'],
  colorblind_safe: ['#7da5ff', '#9c85ff', '#ff549e', '#ff8533', '#ffc940', '#38a3e0', '#26cc99', '#7accff'],
  okabe_ito: ['#4da6e6', '#f2b830', '#26c997', '#e09cc2', '#7ac7f2', '#f07d38', '#f5ec69', '#cbd5e1'],
};

export function getPaletteColors(
  paletteId: ColorPaletteId | undefined,
  theme: 'light' | 'dark',
): string[] {
  const id = paletteId ?? activeWorkspaceSettings?.defaultPalette ?? 'indigo';
  return theme === 'dark'
    ? (DARK_COLOR_PALETTES[id] ?? DARK_COLOR_PALETTES.indigo)
    : (COLOR_PALETTES[id] ?? COLOR_PALETTES.indigo);
}

export const PALETTE_LABELS: Record<ColorPaletteId, string> = {
  indigo: 'Cobalt Pulse',
  ocean: 'Cobalt Mist',
  sunset: 'Magenta & Peach',
  forest: 'Signal Emerald',
  vivid: 'Overview Mix',
  colorblind_safe: 'IBM Colorblind Safe',
  okabe_ito: 'Okabe-Ito Accessible',
};

export interface ChartTypeMeta {
  type: ChartType;
  label: string;
  shortDesc: string;
}

export const CHART_TYPE_META: ChartTypeMeta[] = [
  { type: 'bar', label: 'Bar Chart', shortDesc: 'Compare values across categories' },
  { type: 'horizontal_bar', label: 'Horizontal Bar', shortDesc: 'Rank many or long categories' },
  { type: 'stacked_bar', label: 'Stacked Bar', shortDesc: 'Compare part-to-whole across groups' },
  { type: 'line', label: 'Line Chart', shortDesc: 'Track trends over time' },
  { type: 'area', label: 'Area Chart', shortDesc: 'Emphasize trend magnitude' },
  { type: 'stacked_area', label: 'Stacked Area', shortDesc: 'Cumulative multi-series trend' },
  { type: 'donut', label: 'Donut Chart', shortDesc: 'Proportional breakdown' },
  { type: 'pie', label: 'Pie Chart', shortDesc: 'Share of total' },
  { type: 'scatter', label: 'Scatter Plot', shortDesc: 'Correlation between 2 metrics' },
  { type: 'histogram', label: 'Histogram', shortDesc: 'Numeric value distribution' },
  { type: 'heatmap', label: 'Heatmap', shortDesc: '2D matrix intensity' },
  { type: 'funnel', label: 'Funnel Chart', shortDesc: 'Stage conversion & drop-off' },
  { type: 'cohort', label: 'Cohort Matrix', shortDesc: 'Retention heatmap over periods' },
  { type: 'kpi', label: 'KPI Card', shortDesc: 'Headline metric + sparkline' },
  { type: 'table', label: 'Data Table', shortDesc: 'Sortable tabular records' },
];

export function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const num = Number.parseInt(full, 16);
  if (Number.isNaN(num)) return hex;
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function formatMetricValue(
  value: number | null | undefined,
  format?: NumberFormatHint,
  currencySymbol?: string,
  compact?: boolean,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—';
  }

  const ws = activeWorkspaceSettings;
  const locale = ws?.locale || undefined;
  const maxFrac = ws?.decimalPrecision ?? 2;
  const useCompact = compact ?? false;
  const allowCompact = ws ? (compact === true && ws.compactNumbers) : useCompact;

  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  const sym = format === 'currency' ? (currencySymbol ?? ws?.defaultCurrency ?? '$') : '';

  if (format === 'percent') {
    return `${value.toLocaleString(locale, { maximumFractionDigits: maxFrac })}%`;
  }

  if (allowCompact && abs >= 1_000_000_000) {
    return `${sign}${sym}${(abs / 1_000_000_000).toFixed(Math.min(maxFrac, 2))}B`;
  }
  if (allowCompact && abs >= 1_000_000) {
    return `${sign}${sym}${(abs / 1_000_000).toFixed(Math.min(maxFrac, 2))}M`;
  }
  if (allowCompact && abs >= 10_000) {
    return `${sign}${sym}${(abs / 1_000).toFixed(Math.min(maxFrac, 1))}K`;
  }

  const formatted = abs.toLocaleString(locale, {
    maximumFractionDigits: abs >= 100 ? Math.min(maxFrac, 1) : maxFrac,
  });
  return `${sign}${sym}${formatted}`;
}

export function formatAxisTick(
  value: number,
  format?: NumberFormatHint,
  currencySymbol?: string,
): string {
  return formatMetricValue(value, format, currencySymbol, true);
}
