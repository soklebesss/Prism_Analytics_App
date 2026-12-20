import { describe, expect, it } from 'vitest';
import { profileAndNormalizeRows } from '../services/profiler.js';

describe('profileAndNormalizeRows', () => {
  it('infers currency, percent, dates, booleans, categories, zip-code text, and ID heuristics', () => {
    const rows = Array.from({ length: 12 }, (_, idx) => ({
      order_id: idx + 1,
      'Order Date': `2025-${String((idx % 12) + 1).padStart(2, '0')}-15`,
      Revenue: idx === 0 ? '($100.50)' : `$${(idx + 1) * 1000}.25`,
      'Margin %': `${10 + idx * 2.5}%`,
      Region: idx % 3 === 0 ? 'North' : idx % 3 === 1 ? 'South' : 'West',
      'Zip Code': idx % 2 === 0 ? '02138' : '01002',
      Active: idx % 2 === 0 ? 'yes' : 'no',
    }));

    const { columns, normalizedRows } = profileAndNormalizeRows(rows);
    const byName = new Map(columns.map((c) => [c.name, c]));

    expect(byName.get('order_id')?.type).toBe('number');
    expect(byName.get('order_id')?.isLikelyId).toBe(true);

    expect(byName.get('Order Date')?.type).toBe('date');
    expect(byName.get('Order Date')?.dateGranularity).toBe('month');

    const rev = byName.get('Revenue')!;
    expect(rev.type).toBe('number');
    expect(rev.numberFormat).toBe('currency');
    expect(rev.currencySymbol).toBe('$');
    expect(rev.min).toBe(-100.5);
    expect(normalizedRows[0]![rev.storageName]).toBe(-100.5);

    const margin = byName.get('Margin %')!;
    expect(margin.type).toBe('number');
    expect(margin.numberFormat).toBe('percent');
    expect(normalizedRows[0]![margin.storageName]).toBe(10);

    expect(byName.get('Region')?.type).toBe('category');
    expect(byName.get('Region')?.distinctCount).toBe(3);

    // Leading-zero postal codes must NOT become numbers
    expect(byName.get('Zip Code')?.type).toBe('category');
    expect(normalizedRows[0]![byName.get('Zip Code')!.storageName]).toBe('02138');

    expect(byName.get('Active')?.type).toBe('boolean');
    expect(normalizedRows[0]![byName.get('Active')!.storageName]).toBe('true');
    expect(normalizedRows[1]![byName.get('Active')!.storageName]).toBe('false');
  });

  it('deduplicates blank or duplicate column headers safely', () => {
    const { columns } = profileAndNormalizeRows([
      { '  ': 'A', Metric: 10 },
      { '  ': 'B', Metric: 20 },
    ]);
    expect(columns[0]?.name).toBe('Column 1');
    expect(columns[0]?.storageName).toBe('c_0');
    expect(columns[1]?.name).toBe('Metric');
    expect(columns[1]?.storageName).toBe('c_1');
  });
});
