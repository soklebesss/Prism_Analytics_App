import type { ColumnProfile } from '@prism/shared';
import { assertSafeStorageColumn } from '../db/repository.js';

export class FormulaValidationError extends Error {
  public readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'FormulaValidationError';
  }
}

type TokenKind =
  | 'number'
  | 'ident'
  | 'quoted_col'
  | 'param'
  | 'op'
  | 'cmp'
  | 'lparen'
  | 'rparen'
  | 'comma'
  | 'eof';

interface Token {
  kind: TokenKind;
  value: string;
  pos: number;
}

const FORBIDDEN_KEYWORDS = new Set([
  'SELECT',
  'FROM',
  'WHERE',
  'DROP',
  'DELETE',
  'INSERT',
  'UPDATE',
  'UNION',
  'ALTER',
  'CREATE',
  'EXEC',
  'EXECUTE',
  'PRAGMA',
  'ATTACH',
  'COPY',
]);

const AGGREGATE_FUNCTIONS = new Set(['SUM', 'AVG', 'COUNT']);
const SCALAR_OR_AGG_FUNCTIONS = new Set(['MIN', 'MAX']);
const SCALAR_FUNCTIONS = new Set(['NULLIF', 'COALESCE', 'ABS', 'ROUND', 'IF']);

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Reject SQL comment markers or statement terminators immediately
    if (ch === ';' || ch === "'" || ch === '\\') {
      throw new FormulaValidationError(`Disallowed character "${ch}" in formula at position ${i}.`);
    }
    if ((ch === '-' && input[i + 1] === '-') || (ch === '/' && input[i + 1] === '*')) {
      throw new FormulaValidationError('SQL comments are not allowed in formulas.');
    }

    // Parameter reference: $param_name
    if (ch === '$') {
      const start = i;
      i++;
      const nameStart = i;
      while (i < len && /[a-zA-Z0-9_]/.test(input[i]!)) i++;
      const name = input.slice(nameStart, i);
      if (!name || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name)) {
        throw new FormulaValidationError(`Invalid parameter name at position ${start}. Use e.g. $price_lift.`);
      }
      tokens.push({ kind: 'param', value: name, pos: start });
      continue;
    }

    // Quoted or bracketed column reference: [Gross Revenue] or "Gross Revenue"
    if (ch === '[' || ch === '"') {
      const closeCh = ch === '[' ? ']' : '"';
      const start = i;
      i++;
      let colName = '';
      while (i < len && input[i] !== closeCh) {
        colName += input[i]!;
        i++;
      }
      if (i >= len || input[i] !== closeCh) {
        throw new FormulaValidationError(`Unclosed column reference starting at position ${start}.`);
      }
      i++;
      if (!colName.trim()) {
        throw new FormulaValidationError(`Empty column reference at position ${start}.`);
      }
      tokens.push({ kind: 'quoted_col', value: colName.trim(), pos: start });
      continue;
    }

    // Number literal
    if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < len && /[0-9]/.test(input[i + 1]!))) {
      const start = i;
      let dotSeen = ch === '.';
      i++;
      while (i < len) {
        const c = input[i]!;
        if (/[0-9]/.test(c)) {
          i++;
        } else if (c === '.' && !dotSeen) {
          dotSeen = true;
          i++;
        } else {
          break;
        }
      }
      const raw = input.slice(start, i);
      if (!Number.isFinite(Number(raw))) {
        throw new FormulaValidationError(`Invalid number "${raw}" at position ${start}.`);
      }
      tokens.push({ kind: 'number', value: raw, pos: start });
      continue;
    }

    // Bare identifier or function name
    if (/[a-zA-Z_]/.test(ch)) {
      const start = i;
      i++;
      while (i < len && /[a-zA-Z0-9_]/.test(input[i]!)) i++;
      const ident = input.slice(start, i);
      if (FORBIDDEN_KEYWORDS.has(ident.toUpperCase())) {
        throw new FormulaValidationError(`Disallowed SQL keyword "${ident}" in formula.`);
      }
      tokens.push({ kind: 'ident', value: ident, pos: start });
      continue;
    }

    // Two-char comparisons
    const two = input.slice(i, i + 2);
    if (two === '>=' || two === '<=' || two === '!=' || two === '<>') {
      tokens.push({ kind: 'cmp', value: two === '<>' ? '!=' : two, pos: i });
      i += 2;
      continue;
    }
    if (ch === '>' || ch === '<' || ch === '=') {
      tokens.push({ kind: 'cmp', value: ch, pos: i });
      i++;
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      tokens.push({ kind: 'op', value: ch, pos: i });
      i++;
      continue;
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen', value: '(', pos: i });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', value: ')', pos: i });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma', value: ',', pos: i });
      i++;
      continue;
    }

    throw new FormulaValidationError(`Unexpected character "${ch}" at position ${i}.`);
  }

  tokens.push({ kind: 'eof', value: '', pos: len });
  return tokens;
}

type AstNode =
  | { kind: 'number'; value: number }
  | { kind: 'param'; name: string }
  | { kind: 'column'; col: ColumnProfile }
  | { kind: 'unary'; op: '-'; expr: AstNode }
  | { kind: 'binary'; op: '+' | '-' | '*' | '/'; left: AstNode; right: AstNode }
  | { kind: 'compare'; op: '>' | '>=' | '<' | '<=' | '=' | '!='; left: AstNode; right: AstNode }
  | { kind: 'call'; fn: string; args: AstNode[]; isAggregate: boolean };

class FormulaParser {
  private idx = 0;
  public readonly referencedColumns = new Set<string>();
  public readonly referencedParameters = new Set<string>();
  public hasAggregate = false;

  private readonly colByName: Map<string, ColumnProfile>;
  private readonly colByLower: Map<string, ColumnProfile>;

  constructor(
    private readonly tokens: Token[],
    columns: ColumnProfile[],
  ) {
    this.colByName = new Map(columns.map((c) => [c.name, c]));
    this.colByLower = new Map(columns.map((c) => [c.name.toLowerCase(), c]));
  }

  private peek(): Token {
    return this.tokens[this.idx]!;
  }

  private consume(): Token {
    return this.tokens[this.idx++]!;
  }

  private expect(kind: TokenKind, label: string): Token {
    const t = this.peek();
    if (t.kind !== kind) {
      throw new FormulaValidationError(`Expected ${label} at position ${t.pos}.`);
    }
    return this.consume();
  }

  private resolveColumn(name: string, pos: number): ColumnProfile {
    const exact = this.colByName.get(name) ?? this.colByLower.get(name.toLowerCase());
    if (!exact) {
      throw new FormulaValidationError(
        `Unknown column "${name}" at position ${pos}. Wrap column names with spaces in [brackets].`,
      );
    }
    this.referencedColumns.add(exact.name);
    return exact;
  }

  public parse(): AstNode {
    const node = this.parseAddSub(false);
    if (this.peek().kind !== 'eof') {
      throw new FormulaValidationError(
        `Unexpected token "${this.peek().value}" at position ${this.peek().pos}.`,
      );
    }
    return node;
  }

  private parseComparison(insideAgg: boolean): AstNode {
    const left = this.parseAddSub(insideAgg);
    if (this.peek().kind === 'cmp') {
      const op = this.consume().value as '>' | '>=' | '<' | '<=' | '=' | '!=';
      const right = this.parseAddSub(insideAgg);
      return { kind: 'compare', op, left, right };
    }
    return left;
  }

  private parseAddSub(insideAgg: boolean): AstNode {
    let left = this.parseMulDiv(insideAgg);
    while (this.peek().kind === 'op' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.consume().value as '+' | '-';
      const right = this.parseMulDiv(insideAgg);
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseMulDiv(insideAgg: boolean): AstNode {
    let left = this.parseUnary(insideAgg);
    while (this.peek().kind === 'op' && (this.peek().value === '*' || this.peek().value === '/')) {
      const op = this.consume().value as '*' | '/';
      const right = this.parseUnary(insideAgg);
      left = { kind: 'binary', op, left, right };
    }
    return left;
  }

  private parseUnary(insideAgg: boolean): AstNode {
    if (this.peek().kind === 'op' && this.peek().value === '-') {
      this.consume();
      return { kind: 'unary', op: '-', expr: this.parseUnary(insideAgg) };
    }
    if (this.peek().kind === 'op' && this.peek().value === '+') {
      this.consume();
      return this.parseUnary(insideAgg);
    }
    return this.parsePrimary(insideAgg);
  }

  private parsePrimary(insideAgg: boolean): AstNode {
    const t = this.peek();

    if (t.kind === 'number') {
      this.consume();
      return { kind: 'number', value: Number(t.value) };
    }

    if (t.kind === 'param') {
      this.consume();
      this.referencedParameters.add(t.value);
      return { kind: 'param', name: t.value };
    }

    if (t.kind === 'quoted_col') {
      this.consume();
      return { kind: 'column', col: this.resolveColumn(t.value, t.pos) };
    }

    if (t.kind === 'lparen') {
      this.consume();
      const inner = this.parseAddSub(insideAgg);
      this.expect('rparen', 'closing ")"');
      return inner;
    }

    if (t.kind === 'ident') {
      const ident = this.consume();
      // Function call?
      if (this.peek().kind === 'lparen') {
        const fn = ident.value.toUpperCase();
        const isKnownAgg = AGGREGATE_FUNCTIONS.has(fn);
        const isDual = SCALAR_OR_AGG_FUNCTIONS.has(fn);
        const isScalar = SCALAR_FUNCTIONS.has(fn);
        if (!isKnownAgg && !isDual && !isScalar) {
          throw new FormulaValidationError(
            `Function "${ident.value}" is not allowed. Supported functions: SUM, AVG, COUNT, MIN, MAX, NULLIF, COALESCE, ABS, ROUND, IF.`,
          );
        }

        this.consume(); // '('
        const args: AstNode[] = [];
        if (this.peek().kind !== 'rparen') {
          while (true) {
            if (fn === 'IF' && args.length === 0) {
              args.push(this.parseComparison(insideAgg));
            } else {
              args.push(this.parseAddSub(insideAgg || isKnownAgg));
            }
            if (this.peek().kind === 'comma') {
              this.consume();
              continue;
            }
            break;
          }
        }
        this.expect('rparen', 'closing ")"');

        const isAggregateCall = isKnownAgg || (isDual && args.length === 1);
        if (isAggregateCall && insideAgg) {
          throw new FormulaValidationError(`Nested aggregate function "${fn}(...)" is not allowed.`);
        }
        if (isAggregateCall) {
          this.hasAggregate = true;
        }

        // Validate arity
        if (isKnownAgg && args.length !== 1) {
          throw new FormulaValidationError(`${fn}() expects exactly 1 argument.`);
        }
        if (isDual && (args.length < 1 || args.length > 2)) {
          throw new FormulaValidationError(`${fn}() expects 1 argument (aggregate) or 2 arguments (scalar).`);
        }
        if (fn === 'NULLIF' && args.length !== 2) {
          throw new FormulaValidationError('NULLIF(a, b) expects exactly 2 arguments.');
        }
        if (fn === 'ABS' && args.length !== 1) {
          throw new FormulaValidationError('ABS(x) expects exactly 1 argument.');
        }
        if (fn === 'ROUND' && (args.length < 1 || args.length > 2)) {
          throw new FormulaValidationError('ROUND(x[, digits]) expects 1 or 2 arguments.');
        }
        if (fn === 'COALESCE' && args.length < 2) {
          throw new FormulaValidationError('COALESCE(a, b, ...) expects at least 2 arguments.');
        }
        if (fn === 'IF') {
          if (args.length !== 3 || args[0]!.kind !== 'compare') {
            throw new FormulaValidationError(
              'IF(condition, thenValue, elseValue) requires a comparison (e.g. IF(revenue > 0, profit / revenue, 0)).',
            );
          }
        }

        return { kind: 'call', fn, args, isAggregate: isAggregateCall };
      }

      return { kind: 'column', col: this.resolveColumn(ident.value, ident.pos) };
    }

    throw new FormulaValidationError(
      `Unexpected token "${t.value || t.kind}" at position ${t.pos}.`,
    );
  }
}

function quoteDuckDbIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function emitSql(
  node: AstNode,
  dialect: 'sqlite' | 'duckdb',
  parameters: Record<string, number>,
): string {
  switch (node.kind) {
    case 'number':
      return String(node.value);
    case 'param': {
      const raw = parameters[node.name];
      const val = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
      return `(${val})`;
    }
    case 'column': {
      if (dialect === 'sqlite') {
        const safeCol = assertSafeStorageColumn(node.col.storageName);
        return `CAST("${safeCol}" AS REAL)`;
      }
      return `TRY_CAST(${quoteDuckDbIdent(node.col.name)} AS DOUBLE)`;
    }
    case 'unary':
      return `(-(${emitSql(node.expr, dialect, parameters)}))`;
    case 'binary': {
      const l = emitSql(node.left, dialect, parameters);
      const r = emitSql(node.right, dialect, parameters);
      if (node.op === '/') {
        // Guard division by zero safely as NULL instead of SQLite/DuckDB NaN or crash
        return `((${l}) * 1.0 / NULLIF((${r}), 0))`;
      }
      return `((${l}) ${node.op} (${r}))`;
    }
    case 'compare': {
      const l = emitSql(node.left, dialect, parameters);
      const r = emitSql(node.right, dialect, parameters);
      return `((${l}) ${node.op} (${r}))`;
    }
    case 'call': {
      const argsSql = node.args.map((a) => emitSql(a, dialect, parameters));
      if (node.fn === 'IF') {
        return `(CASE WHEN ${argsSql[0]} THEN (${argsSql[1]}) ELSE (${argsSql[2]}) END)`;
      }
      if (!node.isAggregate && node.fn === 'MIN' && argsSql.length === 2) {
        return `(CASE WHEN (${argsSql[0]}) < (${argsSql[1]}) THEN (${argsSql[0]}) ELSE (${argsSql[1]}) END)`;
      }
      if (!node.isAggregate && node.fn === 'MAX' && argsSql.length === 2) {
        return `(CASE WHEN (${argsSql[0]}) > (${argsSql[1]}) THEN (${argsSql[0]}) ELSE (${argsSql[1]}) END)`;
      }
      return `${node.fn}(${argsSql.join(', ')})`;
    }
  }
}

export interface CompiledFormula {
  sqliteSql: string;
  duckdbSql: string;
  isAggregate: boolean;
  referencedColumns: string[];
  referencedParameters: string[];
}

export function compileFormula(
  expression: string,
  columns: ColumnProfile[],
  parameters: Record<string, number> = {},
): CompiledFormula {
  const trimmed = expression.trim();
  if (!trimmed) {
    throw new FormulaValidationError('Formula expression cannot be empty.');
  }
  const tokens = tokenize(trimmed);
  const parser = new FormulaParser(tokens, columns);
  const ast = parser.parse();

  return {
    sqliteSql: emitSql(ast, 'sqlite', parameters),
    duckdbSql: emitSql(ast, 'duckdb', parameters),
    isAggregate: parser.hasAggregate,
    referencedColumns: Array.from(parser.referencedColumns),
    referencedParameters: Array.from(parser.referencedParameters),
  };
}
