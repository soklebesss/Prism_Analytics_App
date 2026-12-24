import type { RecipeStep } from '@prism/shared';

function pyStr(value: string): string {
  return JSON.stringify(value);
}

function pyVal(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'None';
  return pyStr(value);
}

/**
 * Safe recursive-descent arithmetic parser compiling simple calculated column formulas
 * (e.g. `revenue - cost`, `[Unit Price] * quantity * 1.1`) into Polars expressions with zero eval().
 */
function compileCalcExprToPolars(expr: string): string {
  type Tok = { kind: 'num' | 'col' | 'op' | 'lp' | 'rp' | 'eof'; val: string };
  const tokens: Tok[] = [];
  let i = 0;
  const s = expr.trim();
  while (i < s.length) {
    const ch = s[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '[' || ch === '"') {
      const close = ch === '[' ? ']' : '"';
      i++;
      let name = '';
      while (i < s.length && s[i] !== close) {
        name += s[i]!;
        i++;
      }
      if (i >= s.length) throw new Error(`Unclosed column reference in expression "${expr}".`);
      i++;
      tokens.push({ kind: 'col', val: name.trim() });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(s[i + 1] ?? ''))) {
      let raw = '';
      while (i < s.length && /[0-9.]/.test(s[i]!)) {
        raw += s[i]!;
        i++;
      }
      if (!Number.isFinite(Number(raw))) {
        throw new Error(`Invalid numeric literal "${raw}" in expression "${expr}".`);
      }
      tokens.push({ kind: 'num', val: raw });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let ident = '';
      while (i < s.length && /[a-zA-Z0-9_]/.test(s[i]!)) {
        ident += s[i]!;
        i++;
      }
      tokens.push({ kind: 'col', val: ident });
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ kind: 'op', val: ch });
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ kind: 'lp', val: '(' });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rp', val: ')' });
      i++;
      continue;
    }
    throw new Error(`Disallowed character "${ch}" in calculated column expression "${expr}".`);
  }
  tokens.push({ kind: 'eof', val: '' });

  let idx = 0;
  const peek = () => tokens[idx]!;
  const next = () => tokens[idx++]!;

  function parseAddSub(): string {
    let left = parseMulDiv();
    while (peek().kind === 'op' && (peek().val === '+' || peek().val === '-')) {
      const op = next().val;
      const right = parseMulDiv();
      left = `(${left} ${op} ${right})`;
    }
    return left;
  }

  function parseMulDiv(): string {
    let left = parseUnary();
    while (peek().kind === 'op' && (peek().val === '*' || peek().val === '/')) {
      const op = next().val;
      const right = parseUnary();
      left = `(${left} ${op} ${right})`;
    }
    return left;
  }

  function parseUnary(): string {
    if (peek().kind === 'op' && peek().val === '-') {
      next();
      return `(-(${parseUnary()}))`;
    }
    return parsePrimary();
  }

  function parsePrimary(): string {
    const t = peek();
    if (t.kind === 'num') {
      next();
      return `pl.lit(${t.val})`;
    }
    if (t.kind === 'col') {
      next();
      return `pl.col(${pyStr(t.val)}).cast(pl.Float64, strict=False)`;
    }
    if (t.kind === 'lp') {
      next();
      const inner = parseAddSub();
      if (peek().kind !== 'rp') throw new Error(`Missing closing ")" in expression "${expr}".`);
      next();
      return `(${inner})`;
    }
    throw new Error(`Unexpected token "${t.val}" in calculated column expression "${expr}".`);
  }

  const out = parseAddSub();
  if (peek().kind !== 'eof') {
    throw new Error(`Unexpected trailing token "${peek().val}" in expression "${expr}".`);
  }
  return out;
}

/**
 * Compiles structured deterministic RecipeSteps into a standalone Polars + Pandera Python script
 * that passes ast_guard.py, sandbox_runner.py, and verifier.py with 0 LLM tokens.
 */
export function compileRecipeStepsToScript(steps: RecipeStep[]): string {
  const lines: string[] = [
    'from pathlib import Path',
    'import polars as pl',
    'import pandera.polars as pa',
    '',
    'def _load_frame(file_path: Path) -> pl.DataFrame:',
    '    ext = file_path.suffix.lower()',
    '    if ext in (".parquet", ".pq"):',
    '        return pl.read_parquet(file_path)',
    '    if ext in (".csv", ".tsv"):',
    '        sep = "\\t" if ext == ".tsv" else ","',
    '        return pl.read_csv(file_path, separator=sep, infer_schema_length=10000, ignore_errors=True)',
    '    if ext in (".ndjson", ".jsonl"):',
    '        return pl.read_ndjson(file_path)',
    '    if ext == ".json":',
    '        return pl.read_json(file_path)',
    '    if ext == ".xlsx":',
    '        return pl.read_excel(file_path)',
    '    return pl.read_csv(file_path, infer_schema_length=10000, ignore_errors=True)',
    '',
    'df = _load_frame(Path(list(RAW_FILES.values())[0]))',
  ];

  const panderaColumns: string[] = [];

  for (const step of steps) {
    switch (step.type) {
      case 'rename': {
        const entries = Object.entries(step.mapping);
        if (entries.length > 0) {
          const dictStr = entries.map(([k, v]) => `${pyStr(k)}: ${pyStr(v)}`).join(', ');
          lines.push(`df = df.rename({${dictStr}})`);
        }
        break;
      }
      case 'trim_whitespace': {
        if (step.columns && step.columns.length > 0) {
          const colList = step.columns.map(pyStr).join(', ');
          lines.push(
            `df = df.with_columns([pl.col(c).cast(pl.String).str.strip_chars() for c in [${colList}] if c in df.columns])`,
          );
        } else {
          lines.push(
            'df = df.with_columns([pl.col(c).str.strip_chars() for c, dt in df.schema.items() if dt == pl.String])',
          );
        }
        break;
      }
      case 'regex_replace': {
        lines.push(
          `df = df.with_columns(pl.col(${pyStr(step.column)}).cast(pl.String).str.replace_all(${pyStr(step.pattern)}, ${pyStr(step.replacement)}).alias(${pyStr(step.column)}))`,
        );
        break;
      }
      case 'cast': {
        const col = pyStr(step.column);
        if (step.dtype === 'int') {
          lines.push(
            `df = df.with_columns(pl.col(${col}).cast(pl.String).str.replace_all(r"[,$\\s]", "").cast(pl.Float64, strict=False).cast(pl.Int64, strict=False).alias(${col}))`,
          );
        } else if (step.dtype === 'float') {
          lines.push(
            `df = df.with_columns(pl.col(${col}).cast(pl.String).str.replace_all(r"[,$\\s]", "").cast(pl.Float64, strict=False).alias(${col}))`,
          );
        } else if (step.dtype === 'string') {
          lines.push(`df = df.with_columns(pl.col(${col}).cast(pl.String).alias(${col}))`);
        } else if (step.dtype === 'boolean') {
          lines.push(`df = df.with_columns(pl.col(${col}).cast(pl.Boolean, strict=False).alias(${col}))`);
        } else if (step.dtype === 'date') {
          lines.push(
            `df = df.with_columns(pl.col(${col}).cast(pl.String).str.to_date(strict=False).alias(${col}))`,
          );
        }
        break;
      }
      case 'filter': {
        const col = `pl.col(${pyStr(step.column)})`;
        const val = pyVal(step.value);
        switch (step.operator) {
          case 'not_null':
            lines.push(`df = df.filter(${col}.is_not_null())`);
            break;
          case 'eq':
            lines.push(`df = df.filter(${col} == ${val})`);
            break;
          case 'neq':
            lines.push(`df = df.filter(${col} != ${val})`);
            break;
          case 'gt':
            lines.push(`df = df.filter(${col} > ${val})`);
            break;
          case 'gte':
            lines.push(`df = df.filter(${col} >= ${val})`);
            break;
          case 'lt':
            lines.push(`df = df.filter(${col} < ${val})`);
            break;
          case 'lte':
            lines.push(`df = df.filter(${col} <= ${val})`);
            break;
          case 'contains':
            lines.push(
              `df = df.filter(${col}.cast(pl.String).str.to_lowercase().str.contains(${pyStr(String(step.value ?? '').toLowerCase())}, literal=True))`,
            );
            break;
        }
        break;
      }
      case 'deduplicate': {
        const keep = pyStr(step.keep ?? 'first');
        if (step.subset && step.subset.length > 0) {
          const subset = `[${step.subset.map(pyStr).join(', ')}]`;
          lines.push(`df = df.unique(subset=${subset}, keep=${keep}, maintain_order=True)`);
        } else {
          lines.push(`df = df.unique(keep=${keep}, maintain_order=True)`);
        }
        break;
      }
      case 'calculated_col': {
        const plExpr = compileCalcExprToPolars(step.expression);
        lines.push(`df = df.with_columns((${plExpr}).alias(${pyStr(step.name)}))`);
        break;
      }
      case 'join': {
        const how = pyStr(step.how ?? 'left');
        lines.push(`_right_df = _load_frame(Path(list(RAW_FILES.values())[${step.rightFileIndex}]))`);
        lines.push(
          `df = df.with_columns(pl.col(${pyStr(step.leftOn)}).cast(pl.String).str.strip_chars().alias(${pyStr(step.leftOn)}))`,
        );
        lines.push(
          `_right_df = _right_df.with_columns(pl.col(${pyStr(step.rightOn)}).cast(pl.String).str.strip_chars().alias(${pyStr(step.rightOn)}))`,
        );
        lines.push(
          `df = df.join(_right_df, left_on=${pyStr(step.leftOn)}, right_on=${pyStr(step.rightOn)}, how=${how})`,
        );
        break;
      }
      case 'pandera_rules': {
        for (const r of step.rules) {
          const args: string[] = [];
          if (typeof r.nullable === 'boolean') {
            args.push(`nullable=${r.nullable ? 'True' : 'False'}`);
          }
          if (typeof r.unique === 'boolean') {
            args.push(`unique=${r.unique ? 'True' : 'False'}`);
          }
          const checks: string[] = [];
          if (typeof r.min === 'number' && Number.isFinite(r.min)) {
            checks.push(`pa.Check.ge(${r.min})`);
          }
          if (typeof r.max === 'number' && Number.isFinite(r.max)) {
            checks.push(`pa.Check.le(${r.max})`);
          }
          if (checks.length > 0) {
            args.push(`checks=[${checks.join(', ')}]`);
          }
          panderaColumns.push(`    ${pyStr(r.column)}: pa.Column(${args.join(', ')}),`);
        }
        break;
      }
    }
  }

  lines.push('');
  lines.push('schema = pa.DataFrameSchema(');
  if (panderaColumns.length > 0) {
    lines.push('    columns={');
    lines.push(...panderaColumns);
    lines.push('    },');
  } else {
    lines.push('    columns={},');
  }
  lines.push('    strict=False,');
  lines.push(')');
  lines.push('df = schema.validate(df, lazy=True)');
  lines.push('if df.height == 0:');
  lines.push('    raise ValueError("Curated output is empty after recipe steps.")');
  lines.push('df.write_parquet(OUTPUT_DIR / "curated_output.parquet")');
  lines.push('');

  return lines.join('\n');
}
