const CRON_ALIASES: Record<string, string> = {
  '@hourly': '0 * * * *',
  '@daily': '0 0 * * *',
  '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *',
};

export interface ParsedCron {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

function parseCronField(field: string, min: number, max: number, label: string): Set<number> {
  const result = new Set<number>();
  const parts = field.split(',');
  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) throw new Error(`Empty segment in cron ${label} field.`);

    const stepSplit = part.split('/');
    if (stepSplit.length > 2) {
      throw new Error(`Invalid step syntax "${part}" in cron ${label} field.`);
    }
    const base = stepSplit[0]!;
    const step = stepSplit[1] !== undefined ? Number(stepSplit[1]) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid step value "${stepSplit[1]}" in cron ${label} field.`);
    }

    let rangeStart = min;
    let rangeEnd = max;
    if (base === '*') {
      rangeStart = min;
      rangeEnd = max;
    } else if (base.includes('-')) {
      const [sStr, eStr] = base.split('-');
      const s = Number(sStr);
      const e = Number(eStr);
      if (!Number.isInteger(s) || !Number.isInteger(e) || s < min || e > max || s > e) {
        throw new Error(`Invalid range "${base}" in cron ${label} field (${min}-${max}).`);
      }
      rangeStart = s;
      rangeEnd = e;
    } else {
      const val = Number(base);
      if (!Number.isInteger(val) || val < min || val > max) {
        throw new Error(`Value "${base}" out of range in cron ${label} field (${min}-${max}).`);
      }
      rangeStart = val;
      rangeEnd = stepSplit[1] !== undefined ? max : val;
    }

    for (let v = rangeStart; v <= rangeEnd; v += step) {
      result.add(v);
    }
  }

  if (result.size === 0) {
    throw new Error(`Cron ${label} field matched no values.`);
  }
  return result;
}

export function parseCronExpression(rawExpr: string): ParsedCron {
  const trimmed = rawExpr.trim();
  const expanded = CRON_ALIASES[trimmed.toLowerCase()] ?? trimmed;
  const fields = expanded.split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(
      `Invalid cron expression "${rawExpr}". Expected 5 fields (minute hour day-of-month month day-of-week) or @hourly/@daily/@weekly/@monthly.`,
    );
  }

  const [minF, hourF, domF, monF, dowF] = fields as [string, string, string, string, string];
  const minutes = parseCronField(minF, 0, 59, 'minute');
  const hours = parseCronField(hourF, 0, 23, 'hour');
  const daysOfMonth = parseCronField(domF, 1, 31, 'day-of-month');
  const months = parseCronField(monF, 1, 12, 'month');
  const rawDow = parseCronField(dowF, 0, 7, 'day-of-week');
  const daysOfWeek = new Set<number>();
  for (const d of rawDow) {
    daysOfWeek.add(d === 7 ? 0 : d);
  }

  return {
    minutes,
    hours,
    daysOfMonth,
    months,
    daysOfWeek,
    domWildcard: domF.trim() === '*',
    dowWildcard: dowF.trim() === '*',
  };
}

/**
 * Computes the next UTC execution timestamp strictly after `fromDate` for a 5-field cron expression.
 */
export function getNextCronRun(rawExpr: string, fromDate: Date = new Date()): Date {
  const cron = parseCronExpression(rawExpr);

  // Start at the next whole minute (UTC)
  const cursor = new Date(fromDate.getTime());
  cursor.setUTCSeconds(0, 0);
  cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);

  const maxYear = cursor.getUTCFullYear() + 4;
  while (cursor.getUTCFullYear() <= maxYear) {
    const month = cursor.getUTCMonth() + 1;
    if (!cron.months.has(month)) {
      cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }

    const dom = cursor.getUTCDate();
    const dow = cursor.getUTCDay();
    const dayMatch =
      cron.domWildcard && cron.dowWildcard
        ? true
        : cron.domWildcard
          ? cron.daysOfWeek.has(dow)
          : cron.dowWildcard
            ? cron.daysOfMonth.has(dom)
            : cron.daysOfMonth.has(dom) || cron.daysOfWeek.has(dow);

    if (!dayMatch) {
      cursor.setUTCDate(dom + 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }

    const hour = cursor.getUTCHours();
    if (!cron.hours.has(hour)) {
      cursor.setUTCHours(hour + 1, 0, 0, 0);
      continue;
    }

    const minute = cursor.getUTCMinutes();
    if (!cron.minutes.has(minute)) {
      cursor.setUTCMinutes(minute + 1, 0, 0);
      continue;
    }

    return cursor;
  }

  throw new Error(`Cron expression "${rawExpr}" does not produce a run date within 4 years.`);
}
