"""Persistent long-lived DuckDB analytics worker speaking newline-delimited JSON-RPC over stdio.

Eliminates Python cold-start overhead on warm Parquet queries (<15 ms) while supporting:
- Native Parquet dataset profiling (producing Prism ColumnProfile[] + automatic PII flags)
- Full 13-chart ChartQueryRequest execution directly against Parquet files
- Paginated / sorted / searchable table explorer with optional PII masking
- Column value / bounds discovery for global & widget filters
- Zero-LLM-token On-Demand Data Quality Scanner (for both Parquet and SQLite datasets)
"""

from __future__ import annotations

import json
import math
import re
import sqlite3
import sys
import threading
import time
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import duckdb
import polars as pl

from analytics_stats import (
    compute_chart_overlays,
    run_dataset_anomalies,
    run_dataset_correlations,
    run_dataset_drivers,
    run_dataset_forecast,
)
from pii_detector import detect_pii_type, mask_pii_value


def _json_safe(val: Any) -> Any:
    if val is None:
        return None
    if isinstance(val, bool):
        return val
    if isinstance(val, int):
        return val
    if isinstance(val, float):
        if math.isnan(val) or math.isinf(val):
            return None
        return round(val, 6)
    if isinstance(val, Decimal):
        return float(val)
    if isinstance(val, (datetime, date)):
        return val.isoformat()
    if isinstance(val, (bytes, bytearray)):
        return f"<binary {len(val)} bytes>"
    return str(val)


def _round_num(val: Any) -> float:
    if val is None:
        return 0.0
    try:
        n = float(val)
    except (TypeError, ValueError):
        return 0.0
    if math.isnan(n) or math.isinf(n):
        return 0.0
    return round(n, 4)


def _quote_ident(name: str) -> str:
    return '"' + str(name).replace('"', '""') + '"'


def _quote_lit(val: str) -> str:
    return "'" + str(val).replace("'", "''") + "'"


def _is_numeric_dtype(dtype: str) -> bool:
    u = dtype.upper()
    return any(t in u for t in ("INT", "DOUBLE", "FLOAT", "DECIMAL", "NUMERIC", "REAL", "HUGEINT", "BIGINT"))


def _is_date_dtype(dtype: str) -> bool:
    u = dtype.upper()
    return "DATE" in u or "TIMESTAMP" in u


def _is_bool_dtype(dtype: str) -> bool:
    return "BOOL" in dtype.upper()


def _is_string_dtype(dtype: str) -> bool:
    u = dtype.upper()
    return "CHAR" in u or "TEXT" in u or "STRING" in u


def _format_bin_edge(v: float) -> str:
    av = abs(v)
    if av >= 1_000_000:
        return f"{v / 1_000_000:.1f}M"
    if av >= 10_000:
        return f"{v / 1_000:.1f}K"
    if float(v).is_integer():
        return str(int(v))
    return f"{v:.2f}" if av < 10 else f"{v:.1f}"


def _infer_number_format(col_name: str) -> tuple[str, str | None]:
    lower = col_name.lower()
    if re.search(r"(^|[_\s])(pct|percent|percentage|rate|ratio|margin|share|ctr|roi)($|[_\s])", lower):
        return ("percent", None)
    if re.search(r"(^|[_\s])(price|cost|rev|revenue|sales|amount|salary|budget|profit|spend|income|usd|eur|gbp|fee|total|subtotal|balance)($|[_\s])", lower):
        if "eur" in lower:
            return ("currency", "€")
        if "gbp" in lower:
            return ("currency", "£")
        return ("currency", "$")
    return ("plain", None)


def _infer_date_granularity(min_iso: str | None, max_iso: str | None) -> str:
    if not min_iso or not max_iso:
        return "month"
    try:
        d1 = datetime.fromisoformat(min_iso.replace("Z", "+00:00"))
        d2 = datetime.fromisoformat(max_iso.replace("Z", "+00:00"))
        span_days = abs((d2 - d1).days)
        if span_days <= 45:
            return "day"
        if span_days <= 180:
            return "week"
        if span_days <= 1095:
            return "month"
        return "quarter"
    except Exception:
        return "month"


def _normalize_col_key(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", name.strip().lower()).strip("_")


def _parquet_relation(parquet_path: str) -> str:
    return f"read_parquet({_quote_lit(str(Path(parquet_path).resolve()))})"


def _load_sqlite_table_into_duckdb(
    con: duckdb.DuckDBPyConnection,
    db_path: str,
    table_name: str,
    columns: list[dict[str, Any]],
    view_name: str,
) -> None:
    if not re.match(r"^(ds|tmp)_[a-f0-9]{16,32}$", table_name):
        raise ValueError(f"Invalid SQLite dataset table name: {table_name}")

    scon = sqlite3.connect(f"file:{Path(db_path).resolve()}?mode=ro", uri=True)
    try:
        storage_cols = [c["storageName"] for c in columns]
        display_names = [c["name"] for c in columns]
        for sc in storage_cols:
            if not re.match(r"^c_\d+$", sc):
                raise ValueError(f"Invalid internal column name: {sc}")

        select_sql = ", ".join(f'"{sc}"' for sc in storage_cols)
        cur = scon.execute(f'SELECT {select_sql} FROM "{table_name}"')
        rows = cur.fetchall()
    finally:
        scon.close()

    data_dict: dict[str, list[Any]] = {name: [] for name in display_names}
    for r in rows:
        for idx, name in enumerate(display_names):
            data_dict[name].append(r[idx])

    df = pl.DataFrame(data_dict, strict=False) if display_names else pl.DataFrame()
    try:
        con.abort()
    except Exception:
        pass
    con.register(f"{view_name}_arrow", df.to_arrow())
    con.execute(f"CREATE OR REPLACE TEMP VIEW {view_name} AS SELECT * FROM {view_name}_arrow")


def handle_profile_parquet(con: duckdb.DuckDBPyConnection, params: dict[str, Any]) -> dict[str, Any]:
    parquet_path = str(params["parquetPath"])
    rel = _parquet_relation(parquet_path)

    row_count = int(con.execute(f"SELECT COUNT(*) FROM {rel}").fetchone()[0])
    desc_rows = con.execute(f"DESCRIBE SELECT * FROM {rel}").fetchall()

    columns: list[dict[str, Any]] = []
    for idx, (col_name, raw_dtype, *_rest) in enumerate(desc_rows):
        col_name = str(col_name)
        raw_dtype = str(raw_dtype)
        qcol = _quote_ident(col_name)

        base = con.execute(
            f"""
            SELECT
                COUNT({qcol}) AS non_null_cnt,
                COUNT(*) - COUNT({qcol}) AS null_cnt,
                COUNT(DISTINCT {qcol}) AS distinct_cnt,
                MIN({qcol}) AS min_v,
                MAX({qcol}) AS max_v
            FROM {rel}
            """
        ).fetchone()

        non_null = int(base[0] or 0)
        null_cnt = int(base[1] or 0)
        distinct_cnt = int(base[2] or 0)
        min_v = _json_safe(base[3])
        max_v = _json_safe(base[4])

        sample_rows = con.execute(
            f"SELECT DISTINCT {qcol} FROM {rel} WHERE {qcol} IS NOT NULL LIMIT 8"
        ).fetchall()
        sample_values = [_json_safe(r[0]) for r in sample_rows]

        pii_type = detect_pii_type(col_name, sample_values)

        is_likely_id = bool(
            re.search(r"(^id$|_id$|^uuid$|^guid$|_code$|_key$)", col_name, re.I)
            and non_null > 0
            and distinct_cnt / max(1, non_null) >= 0.85
        )

        col_profile: dict[str, Any] = {
            "name": col_name,
            "storageName": f"c_{idx}",
            "nonNullCount": non_null,
            "nullCount": null_cnt,
            "distinctCount": distinct_cnt,
            "min": min_v,
            "max": max_v,
            "sampleValues": sample_values[:5],
            "isLikelyId": is_likely_id,
        }
        if pii_type:
            col_profile["isPii"] = True
            col_profile["piiType"] = pii_type

        if _is_bool_dtype(raw_dtype):
            col_profile["type"] = "boolean"
        elif _is_date_dtype(raw_dtype):
            col_profile["type"] = "date"
            col_profile["dateGranularity"] = _infer_date_granularity(
                str(min_v) if min_v is not None else None,
                str(max_v) if max_v is not None else None,
            )
        elif _is_numeric_dtype(raw_dtype):
            col_profile["type"] = "number"
            nf, sym = _infer_number_format(col_name)
            col_profile["numberFormat"] = nf
            if sym:
                col_profile["currencySymbol"] = sym
            if non_null > 0:
                nstats = con.execute(
                    f"""
                    SELECT
                        AVG(CAST({qcol} AS DOUBLE)),
                        MEDIAN(CAST({qcol} AS DOUBLE)),
                        SUM(CAST({qcol} AS DOUBLE)),
                        STDDEV_POP(CAST({qcol} AS DOUBLE))
                    FROM {rel}
                    WHERE {qcol} IS NOT NULL
                    """
                ).fetchone()
                col_profile["mean"] = _json_safe(nstats[0])
                col_profile["median"] = _json_safe(nstats[1])
                col_profile["sum"] = _json_safe(nstats[2])
                col_profile["stdDev"] = _json_safe(nstats[3])
        else:
            # Determine category vs text
            is_cat = distinct_cnt <= 50 or (non_null > 0 and distinct_cnt / non_null <= 0.35 and distinct_cnt <= 250)
            col_profile["type"] = "category" if is_cat else "text"
            if is_cat and non_null > 0:
                top_rows = con.execute(
                    f"""
                    SELECT CAST({qcol} AS VARCHAR) AS v, COUNT(*) AS cnt
                    FROM {rel}
                    WHERE {qcol} IS NOT NULL
                    GROUP BY v
                    ORDER BY cnt DESC, v ASC
                    LIMIT 12
                    """
                ).fetchall()
                col_profile["topValues"] = [{"value": str(r[0]), "count": int(r[1])} for r in top_rows]

        columns.append(col_profile)

    return {"rowCount": row_count, "columns": columns}


def _duckdb_date_bucket_expr(col_ident: str, granularity: str) -> str:
    # Cast cleanly to TIMESTAMP/VARCHAR so both DATE, TIMESTAMP, and ISO VARCHAR columns work
    as_ts = f"TRY_CAST({col_ident} AS TIMESTAMP)"
    if granularity == "day":
        return f"COALESCE(strftime({as_ts}, '%Y-%m-%d'), substr(CAST({col_ident} AS VARCHAR), 1, 10))"
    if granularity == "week":
        return f"COALESCE(strftime({as_ts}, '%Y-W%W'), substr(CAST({col_ident} AS VARCHAR), 1, 10))"
    if granularity == "month":
        return f"COALESCE(strftime({as_ts}, '%Y-%m'), substr(CAST({col_ident} AS VARCHAR), 1, 7))"
    if granularity == "quarter":
        return (
            f"CASE WHEN {as_ts} IS NOT NULL THEN "
            f"(strftime({as_ts}, '%Y') || '-Q' || CAST(((EXTRACT(MONTH FROM {as_ts}) + 2) // 3) AS VARCHAR)) "
            f"ELSE substr(CAST({col_ident} AS VARCHAR), 1, 7) END"
        )
    return f"COALESCE(strftime({as_ts}, '%Y'), substr(CAST({col_ident} AS VARCHAR), 1, 4))"


def _duckdb_agg_expr(
    agg: str,
    col_meta: dict[str, Any] | None,
    compiled_metric: dict[str, Any] | None = None,
) -> str:
    if compiled_metric is not None:
        expr = str(compiled_metric["duckdbSql"])
        if compiled_metric.get("isAggregate"):
            return expr
        num_expr = f"({expr})"
        if agg == "count":
            return f"COUNT({num_expr})"
        if agg == "count_distinct":
            return f"COUNT(DISTINCT {num_expr})"
        if agg == "sum":
            return f"SUM({num_expr})"
        if agg == "avg":
            return f"AVG({num_expr})"
        if agg == "min":
            return f"MIN({num_expr})"
        if agg == "max":
            return f"MAX({num_expr})"
        if agg == "median":
            return f"QUANTILE_CONT({num_expr}, 0.5)"
        if agg == "p90":
            return f"QUANTILE_CONT({num_expr}, 0.9)"
        if agg == "p95":
            return f"QUANTILE_CONT({num_expr}, 0.95)"
        if agg == "p99":
            return f"QUANTILE_CONT({num_expr}, 0.99)"
        if agg == "stddev":
            return f"STDDEV_POP({num_expr})"
        return f"SUM({num_expr})"

    if not col_meta:
        return "COUNT(*)"
    q = _quote_ident(col_meta["name"])
    is_num = col_meta.get("type") == "number"
    num_expr = f"TRY_CAST({q} AS DOUBLE)"
    if agg == "count":
        return f"COUNT({q})"
    if agg == "count_distinct":
        return f"COUNT(DISTINCT {q})"
    if agg == "sum":
        return f"SUM({num_expr})" if is_num else f"COUNT({q})"
    if agg == "avg":
        return f"AVG({num_expr})" if is_num else f"COUNT({q})"
    if agg == "min":
        return f"MIN({num_expr})" if is_num else f"MIN({q})"
    if agg == "max":
        return f"MAX({num_expr})" if is_num else f"MAX({q})"
    if agg == "median":
        return f"QUANTILE_CONT({num_expr}, 0.5)" if is_num else f"COUNT({q})"
    if agg == "p90":
        return f"QUANTILE_CONT({num_expr}, 0.9)" if is_num else f"COUNT({q})"
    if agg == "p95":
        return f"QUANTILE_CONT({num_expr}, 0.95)" if is_num else f"COUNT({q})"
    if agg == "p99":
        return f"QUANTILE_CONT({num_expr}, 0.99)" if is_num else f"COUNT({q})"
    if agg == "stddev":
        return f"STDDEV_POP({num_expr})" if is_num else f"COUNT({q})"
    return f"COUNT({q})"


def _build_duckdb_where(
    col_map: dict[str, dict[str, Any]],
    widget_filters: list[dict[str, Any]],
    external_filters: list[dict[str, Any]],
) -> tuple[str, list[Any], int]:
    clauses: list[str] = []
    bind: list[Any] = []
    applied = 0

    def add_filter(f: dict[str, Any], strict: bool) -> None:
        nonlocal applied
        col_name = f.get("column", "")
        col = col_map.get(col_name)
        if not col:
            if strict:
                raise ValueError(f'Filter column "{col_name}" not found in dataset.')
            return

        q = _quote_ident(col["name"])
        op = f.get("operator")
        raw = f.get("value")
        ctype = col.get("type", "text")

        def coerce(v: Any) -> Any:
            if v is None:
                return None
            if ctype == "number":
                try:
                    n = float(v)
                    return n if math.isfinite(n) else None
                except (TypeError, ValueError):
                    return None
            if ctype == "boolean":
                return str(v).lower() == "true"
            return str(v)

        lhs = f"TRY_CAST({q} AS DOUBLE)" if ctype == "number" else (f"CAST({q} AS VARCHAR)" if ctype != "boolean" else f"TRY_CAST({q} AS BOOLEAN)")

        if op in ("in", "not_in"):
            if not isinstance(raw, list) or not raw:
                return
            vals = [coerce(v) for v in raw]
            vals = [v for v in vals if v is not None]
            if not vals:
                return
            ph = ", ".join(["?"] * len(vals))
            clauses.append(f"{lhs} {'IN' if op == 'in' else 'NOT IN'} ({ph})")
            bind.extend(vals)
            applied += 1
            return

        if op == "between":
            if not isinstance(raw, list) or len(raw) != 2:
                return
            s_val, e_val = raw[0], raw[1]
            has_s = s_val is not None and s_val != ""
            has_e = e_val is not None and e_val != ""
            if not has_s and not has_e:
                return
            if has_s:
                cs = coerce(s_val)
                if cs is not None:
                    clauses.append(f"{lhs} >= ?")
                    bind.append(cs)
            if has_e:
                ce = coerce(e_val)
                if ce is not None:
                    if ctype == "date" and isinstance(ce, str) and len(ce) == 10:
                        ce = f"{ce}T23:59:59.999Z"
                    clauses.append(f"{lhs} <= ?")
                    bind.append(ce)
            applied += 1
            return

        if op == "contains":
            term = str(raw or "").strip()
            if not term:
                return
            clauses.append(f"LOWER(CAST({q} AS VARCHAR)) LIKE ?")
            bind.append(f"%{term.lower()}%")
            applied += 1
            return

        if raw is None or raw == "":
            return
        cv = coerce(raw)
        if cv is None:
            return
        op_map = {"eq": "=", "neq": "!=", "gt": ">", "gte": ">=", "lt": "<", "lte": "<="}
        sql_op = op_map.get(str(op))
        if sql_op:
            if op == "lte" and ctype == "date" and isinstance(cv, str) and len(cv) == 10:
                cv = f"{cv}T23:59:59.999Z"
            clauses.append(f"{lhs} {sql_op} ?")
            bind.append(cv)
            applied += 1

    for f in widget_filters or []:
        add_filter(f, True)
    for f in external_filters or []:
        add_filter(f, False)

    where_sql = ("WHERE " + " AND ".join(clauses)) if clauses else ""
    return where_sql, bind, applied


def _append_where(where_sql: str, extra: str) -> str:
    return f"{where_sql} AND ({extra})" if where_sql else f"WHERE {extra}"


def handle_get_rows(con: duckdb.DuckDBPyConnection, params: dict[str, Any]) -> dict[str, Any]:
    rel = _parquet_relation(str(params["parquetPath"]))
    columns: list[dict[str, Any]] = params["columns"]
    col_map = {c["name"]: c for c in columns}

    page = max(1, int(params.get("page") or 1))
    page_size = min(200, max(1, int(params.get("pageSize") or 50)))
    offset = (page - 1) * page_size
    sort_by = params.get("sortBy")
    sort_dir = "DESC" if params.get("sortDir") == "desc" else "ASC"
    search = str(params.get("search") or "").strip()
    mask_pii = bool(params.get("maskPii", True))
    filters = params.get("filters") or []

    where_sql, bind, _ = _build_duckdb_where(col_map, [], filters)
    if search:
        search_conds = [f"LOWER(CAST({_quote_ident(c['name'])} AS VARCHAR)) LIKE ?" for c in columns]
        where_sql = _append_where(where_sql, " OR ".join(search_conds))
        bind.extend([f"%{search.lower()}%"] * len(columns))

    total_rows = int(con.execute(f"SELECT COUNT(*) FROM {rel} {where_sql}", bind).fetchone()[0])

    order_sql = ""
    if sort_by and sort_by in col_map:
        order_sql = f"ORDER BY {_quote_ident(sort_by)} {sort_dir} NULLS LAST"

    select_cols = ", ".join(_quote_ident(c["name"]) for c in columns)
    raw_rows = con.execute(
        f"SELECT {select_cols} FROM {rel} {where_sql} {order_sql} LIMIT ? OFFSET ?",
        [*bind, page_size, offset],
    ).fetchall()

    out_rows: list[dict[str, Any]] = []
    for row in raw_rows:
        obj: dict[str, Any] = {}
        for idx, c in enumerate(columns):
            val = _json_safe(row[idx])
            if mask_pii and c.get("isPii") and val is not None:
                val = mask_pii_value(val, c.get("piiType"))
            obj[c["name"]] = val
        out_rows.append(obj)

    return {
        "columns": columns,
        "rows": out_rows,
        "totalRows": total_rows,
        "page": page,
        "pageSize": page_size,
    }


def handle_get_column_values(con: duckdb.DuckDBPyConnection, params: dict[str, Any]) -> dict[str, Any]:
    rel = _parquet_relation(str(params["parquetPath"]))
    columns: list[dict[str, Any]] = params["columns"]
    col_map = {c["name"]: c for c in columns}
    col_name = str(params["columnName"])
    if col_name not in col_map:
        raise ValueError(f'Column "{col_name}" does not exist in this dataset.')
    col = col_map[col_name]
    q = _quote_ident(col["name"])

    if col["type"] in ("number", "date"):
        row = con.execute(
            f"SELECT MIN({q}), MAX({q}) FROM {rel} WHERE {q} IS NOT NULL"
        ).fetchone()
        return {
            "column": col["name"],
            "type": col["type"],
            "min": _json_safe(row[0]),
            "max": _json_safe(row[1]),
        }

    search = str(params.get("search") or "").strip()
    bind: list[Any] = []
    where_sql = f"WHERE {q} IS NOT NULL"
    if search:
        where_sql += f" AND LOWER(CAST({q} AS VARCHAR)) LIKE ?"
        bind.append(f"%{search.lower()}%")

    rows = con.execute(
        f"""
        SELECT CAST({q} AS VARCHAR) AS v, COUNT(*) AS cnt
        FROM {rel} {where_sql}
        GROUP BY v
        ORDER BY cnt DESC, v ASC
        LIMIT 200
        """,
        bind,
    ).fetchall()
    return {
        "column": col["name"],
        "type": col["type"],
        "values": [{"value": str(r[0]), "count": int(r[1])} for r in rows],
    }


def handle_query_chart(con: duckdb.DuckDBPyConnection, params: dict[str, Any]) -> dict[str, Any]:
    rel = _parquet_relation(str(params["parquetPath"]))
    columns: list[dict[str, Any]] = params["columns"]
    req: dict[str, Any] = params["request"]
    config: dict[str, Any] = req["config"]
    compiled_metrics: dict[str, dict[str, Any]] = params.get("compiledMetrics") or {}
    col_map = {c["name"]: c for c in columns}

    def resolve_col(name: str | None, required: str | None = None) -> dict[str, Any] | None:
        if not name:
            if required:
                raise ValueError(f"Missing required column: {required}.")
            return None
        if name not in col_map:
            if required:
                raise ValueError(f'Column "{name}" does not exist in this dataset.')
            return None
        return col_map[name]

    def resolve_measure(name: str | None) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
        if not name:
            return None, None
        if name in compiled_metrics:
            return None, compiled_metrics[name]
        return resolve_col(name), None

    where_sql, bind, applied = _build_duckdb_where(
        col_map, config.get("filters") or [], req.get("filters") or []
    )
    filtered_count = int(con.execute(f"SELECT COUNT(*) FROM {rel} {where_sql}", bind).fetchone()[0])
    chart_type = str(config["chartType"])
    agg = str(config.get("aggregation") or "sum")

    # 1. Table widget
    if chart_type == "table":
        table = handle_get_rows(
            con,
            {
                "parquetPath": params["parquetPath"],
                "columns": columns,
                "page": req.get("page") or 1,
                "pageSize": req.get("pageSize") or 25,
                "sortBy": req.get("tableSortBy"),
                "sortDir": req.get("tableSortDir"),
                "filters": [*(config.get("filters") or []), *(req.get("filters") or [])],
                "maskPii": True,
            },
        )
        return {
            "chartType": "table",
            "filteredRowCount": filtered_count,
            "appliedFilterCount": applied,
            "table": table,
        }

    # 2. KPI Card
    if chart_type == "kpi":
        y_col, y_metric = resolve_measure(config.get("yColumn"))
        agg_expr = _duckdb_agg_expr(agg, y_col, y_metric)
        row = con.execute(f"SELECT {agg_expr} FROM {rel} {where_sql}", bind).fetchone()
        raw_val = row[0] if row else None
        val = None if raw_val is None else _round_num(raw_val)

        sparkline = None
        comp_mode = config.get("comparisonPeriod") or "none"
        spark_col = resolve_col(config.get("kpiSparklineDateColumn"))
        if not spark_col and comp_mode != "none":
            spark_col = next((c for c in columns if c.get("type") == "date"), None)
        if spark_col and spark_col["type"] == "date":
            gran = config.get("dateGranularity") or spark_col.get("dateGranularity") or "month"
            x_expr = _duckdb_date_bucket_expr(_quote_ident(spark_col["name"]), gran)
            sw = _append_where(where_sql, f"{_quote_ident(spark_col['name'])} IS NOT NULL")
            srows = con.execute(
                f"SELECT {x_expr} AS x, {agg_expr} AS y FROM {rel} {sw} GROUP BY x ORDER BY x ASC LIMIT 60",
                bind,
            ).fetchall()
            sparkline = [{"x": str(r[0]), "y": _round_num(r[1])} for r in srows]

        is_cnt = agg in ("count", "count_distinct") and y_metric is None
        nf = "plain" if is_cnt else (y_metric.get("numberFormat") if y_metric else (y_col.get("numberFormat") if y_col else None))
        csym = None if is_cnt else (y_metric.get("currencySymbol") if y_metric else (y_col.get("currencySymbol") if y_col else None))
        kpi_obj: dict[str, Any] = {
            "value": val,
            "rowCount": filtered_count,
            "aggregation": agg,
            "columnName": (y_metric.get("label") or config.get("yColumn")) if y_metric else (y_col["name"] if y_col else None),
            "numberFormat": nf,
            "currencySymbol": csym,
        }
        if sparkline is not None:
            kpi_obj["sparkline"] = sparkline

        return {
            "chartType": "kpi",
            "filteredRowCount": filtered_count,
            "appliedFilterCount": applied,
            "kpi": kpi_obj,
        }

    # 3. Histogram
    if chart_type == "histogram":
        x_col = resolve_col(config.get("xColumn"), "X-axis numeric column")
        assert x_col is not None
        if x_col["type"] != "number":
            raise ValueError(f'Histogram requires a numeric column (got "{x_col["name"]}").')
        q = f"TRY_CAST({_quote_ident(x_col['name'])} AS DOUBLE)"
        hw = _append_where(where_sql, f"{q} IS NOT NULL")
        stats = con.execute(
            f"SELECT MIN({q}), MAX({q}), COUNT(*) FROM {rel} {hw}", bind
        ).fetchone()
        cnt = int(stats[2] or 0)
        if cnt == 0 or stats[0] is None or stats[1] is None:
            return {
                "chartType": "histogram",
                "filteredRowCount": filtered_count,
                "appliedFilterCount": applied,
                "histogramBins": [],
            }
        min_v, max_v = float(stats[0]), float(stats[1])
        bin_count = max(3, min(50, int(config.get("binCount") or 12)))
        if min_v == max_v:
            return {
                "chartType": "histogram",
                "filteredRowCount": filtered_count,
                "appliedFilterCount": applied,
                "histogramBins": [
                    {"start": min_v, "end": max_v, "label": _format_bin_edge(min_v), "count": cnt}
                ],
            }
        step = (max_v - min_v) / bin_count
        brows = con.execute(
            f"""
            SELECT
                CASE WHEN {q} >= ? THEN ? ELSE CAST(FLOOR(({q} - ?) / ?) AS INTEGER) END AS b,
                COUNT(*) AS cnt
            FROM {rel} {hw}
            GROUP BY b
            """,
            [max_v, bin_count - 1, min_v, step, *bind],
        ).fetchall()
        counts: dict[int, int] = {}
        for b_idx, c_val in brows:
            i = max(0, min(bin_count - 1, int(b_idx or 0)))
            counts[i] = counts.get(i, 0) + int(c_val)
        bins = []
        for i in range(bin_count):
            s = min_v + i * step
            e = max_v if i == bin_count - 1 else min_v + (i + 1) * step
            bins.append(
                {
                    "start": round(s, 4),
                    "end": round(e, 4),
                    "label": f"{_format_bin_edge(s)}–{_format_bin_edge(e)}",
                    "count": counts.get(i, 0),
                }
            )
        return {
            "chartType": "histogram",
            "filteredRowCount": filtered_count,
            "appliedFilterCount": applied,
            "histogramBins": bins,
        }

    # 4. Scatter Plot
    if chart_type == "scatter":
        x_col = resolve_col(config.get("xColumn"), "X-axis numeric column")
        y_col = resolve_col(config.get("yColumn"), "Y-axis numeric column")
        assert x_col is not None and y_col is not None
        if x_col["type"] != "number" or y_col["type"] != "number":
            raise ValueError("Scatter plot requires numeric X and Y columns.")
        series_col = resolve_col(config.get("seriesColumn"))
        size_col = resolve_col(config.get("sizeColumn"))

        qx = f"TRY_CAST({_quote_ident(x_col['name'])} AS DOUBLE)"
        qy = f"TRY_CAST({_quote_ident(y_col['name'])} AS DOUBLE)"
        parts = [f"{qx} AS x", f"{qy} AS y"]
        if series_col:
            parts.append(f"CAST({_quote_ident(series_col['name'])} AS VARCHAR) AS series")
        if size_col and size_col["type"] == "number":
            parts.append(f"TRY_CAST({_quote_ident(size_col['name'])} AS DOUBLE) AS sz")

        sw = _append_where(where_sql, f"{qx} IS NOT NULL AND {qy} IS NOT NULL")
        max_pts = 2000
        raw_pts = con.execute(
            f"SELECT {', '.join(parts)} FROM {rel} {sw} LIMIT ?", [*bind, max_pts + 1]
        ).fetchall()
        truncated = len(raw_pts) > max_pts
        sliced = raw_pts[:max_pts]
        series_names: list[str] = []
        series_seen: set[str] = set()
        pts = []
        for r in sliced:
            s_idx = 2 if series_col else None
            sz_idx = (3 if series_col else 2) if (size_col and size_col["type"] == "number") else None
            s_name = str(r[s_idx] if r[s_idx] is not None else "Other") if s_idx is not None else "Points"
            if s_name not in series_seen:
                series_seen.add(s_name)
                series_names.append(s_name)
            pts.append(
                {
                    "x": _round_num(r[0]),
                    "y": _round_num(r[1]),
                    "series": s_name,
                    "size": _round_num(r[sz_idx]) if sz_idx is not None and r[sz_idx] is not None else None,
                }
            )
        return {
            "chartType": "scatter",
            "filteredRowCount": filtered_count,
            "appliedFilterCount": applied,
            "scatterPoints": pts,
            "scatterSeriesNames": series_names,
            "scatterTruncated": truncated,
            "yNumberFormat": y_col.get("numberFormat"),
            "yCurrencySymbol": y_col.get("currencySymbol"),
        }

    # 5. Heatmap
    if chart_type == "heatmap":
        x_col = resolve_col(config.get("xColumn"), "X-axis column")
        y_col = resolve_col(config.get("yColumn"), "Y-axis column")
        assert x_col is not None and y_col is not None
        val_col, val_metric = resolve_measure(config.get("sizeColumn"))
        x_expr = (
            _duckdb_date_bucket_expr(
                _quote_ident(x_col["name"]),
                config.get("dateGranularity") or x_col.get("dateGranularity") or "month",
            )
            if x_col["type"] == "date"
            else f"CAST({_quote_ident(x_col['name'])} AS VARCHAR)"
        )
        y_expr = (
            _duckdb_date_bucket_expr(
                _quote_ident(y_col["name"]),
                config.get("dateGranularity") or y_col.get("dateGranularity") or "month",
            )
            if y_col["type"] == "date"
            else f"CAST({_quote_ident(y_col['name'])} AS VARCHAR)"
        )
        eff_agg = agg if (val_col or val_metric) else "count"
        val_expr = _duckdb_agg_expr(eff_agg, val_col, val_metric)
        hw = _append_where(
            where_sql,
            f"{_quote_ident(x_col['name'])} IS NOT NULL AND {_quote_ident(y_col['name'])} IS NOT NULL",
        )
        rows = con.execute(
            f"SELECT {x_expr} AS x, {y_expr} AS y, {val_expr} AS val FROM {rel} {hw} GROUP BY x, y ORDER BY val DESC LIMIT 500",
            bind,
        ).fetchall()
        x_tot: dict[str, float] = {}
        y_tot: dict[str, float] = {}
        for rx, ry, rv in rows:
            sx, sy, fv = str(rx), str(ry), float(rv or 0)
            x_tot[sx] = x_tot.get(sx, 0.0) + fv
            y_tot[sy] = y_tot.get(sy, 0.0) + fv
        top_x = [k for k, _ in sorted(x_tot.items(), key=(lambda kv: kv[0]) if x_col["type"] == "date" else (lambda kv: -kv[1]))[:20]]
        top_y = [k for k, _ in sorted(y_tot.items(), key=(lambda kv: kv[0]) if y_col["type"] == "date" else (lambda kv: -kv[1]))[:20]]
        xs, ys = set(top_x), set(top_y)
        cells = [
            {"x": str(rx), "y": str(ry), "value": _round_num(rv)}
            for rx, ry, rv in rows
            if str(rx) in xs and str(ry) in ys
        ]
        is_cnt = eff_agg in ("count", "count_distinct") and val_metric is None
        return {
            "chartType": "heatmap",
            "filteredRowCount": filtered_count,
            "appliedFilterCount": applied,
            "heatmapX": top_x,
            "heatmapY": top_y,
            "heatmapCells": cells,
            "yNumberFormat": "plain" if is_cnt else (val_metric.get("numberFormat") if val_metric else (val_col.get("numberFormat") if val_col else None)),
            "yCurrencySymbol": None if is_cnt else (val_metric.get("currencySymbol") if val_metric else (val_col.get("currencySymbol") if val_col else None)),
        }

    # 5b. Funnel Chart
    if chart_type == "funnel":
        x_col = resolve_col(config.get("xColumn"), "Funnel stage column")
        assert x_col is not None
        y_col, y_metric = resolve_measure(config.get("yColumn"))
        agg_expr = _duckdb_agg_expr(agg, y_col, y_metric)
        x_expr = f"CAST({_quote_ident(x_col['name'])} AS VARCHAR)"
        fw = _append_where(where_sql, f"{_quote_ident(x_col['name'])} IS NOT NULL")
        rows = con.execute(
            f"SELECT {x_expr} AS stage, {agg_expr} AS val FROM {rel} {fw} GROUP BY stage ORDER BY val DESC LIMIT 30",
            bind,
        ).fetchall()
        raw_stages = [{"stage": str(r[0]), "value": _round_num(r[1])} for r in rows]
        is_cnt = agg in ("count", "count_distinct") and y_metric is None
        return {
            "chartType": "funnel",
            "filteredRowCount": filtered_count,
            "appliedFilterCount": applied,
            "rawFunnelStages": raw_stages,
            "yNumberFormat": "plain" if is_cnt else (y_metric.get("numberFormat") if y_metric else (y_col.get("numberFormat") if y_col else None)),
            "yCurrencySymbol": None if is_cnt else (y_metric.get("currencySymbol") if y_metric else (y_col.get("currencySymbol") if y_col else None)),
        }

    # 6. Grouped Categorical / Time-Series / Pie / Donut
    x_col = resolve_col(config.get("xColumn"), "X-axis / Category column")
    assert x_col is not None
    y_col, y_metric = resolve_measure(config.get("yColumn"))
    series_col = resolve_col(config.get("seriesColumn"))

    is_date_x = x_col["type"] == "date"
    x_expr = (
        _duckdb_date_bucket_expr(
            _quote_ident(x_col["name"]),
            config.get("dateGranularity") or x_col.get("dateGranularity") or "month",
        )
        if is_date_x
        else f"CAST({_quote_ident(x_col['name'])} AS VARCHAR)"
    )
    gw = _append_where(where_sql, f"{_quote_ident(x_col['name'])} IS NOT NULL")
    default_limit = 200 if is_date_x else (10 if chart_type in ("pie", "donut") else 25)
    limit = min(500, max(1, int(config.get("limit") or default_limit)))
    sort_by = config.get("sortBy") or ("x_asc" if is_date_x else "y_desc")

    order_map = {
        "x_asc": "ORDER BY x ASC",
        "x_desc": "ORDER BY x DESC",
        "y_asc": "ORDER BY y ASC",
        "y_desc": "ORDER BY y DESC",
    }

    if chart_type in ("pie", "donut"):
        agg_expr = _duckdb_agg_expr(agg, y_col, y_metric)
        rows = con.execute(
            f"SELECT {x_expr} AS x, {agg_expr} AS y FROM {rel} {gw} GROUP BY x {order_map.get(sort_by, 'ORDER BY y DESC')} LIMIT ?",
            [*bind, limit],
        ).fetchall()
        pie_data = [{"name": str(rx), "value": _round_num(ry)} for rx, ry in rows if _round_num(ry) > 0]
        is_cnt = agg in ("count", "count_distinct") and y_metric is None
        return {
            "chartType": chart_type,
            "filteredRowCount": filtered_count,
            "appliedFilterCount": applied,
            "pieData": pie_data,
            "yNumberFormat": "plain" if is_cnt else (y_metric.get("numberFormat") if y_metric else (y_col.get("numberFormat") if y_col else None)),
            "yCurrencySymbol": None if is_cnt else (y_metric.get("currencySymbol") if y_metric else (y_col.get("currencySymbol") if y_col else None)),
        }

    if series_col and series_col["name"] != x_col["name"]:
        agg_expr = _duckdb_agg_expr(agg, y_col, y_metric)
        s_ident = f"CAST({_quote_ident(series_col['name'])} AS VARCHAR)"
        sw = _append_where(
            where_sql,
            f"{_quote_ident(x_col['name'])} IS NOT NULL AND {_quote_ident(series_col['name'])} IS NOT NULL",
        )
        rows = con.execute(
            f"SELECT {x_expr} AS x, {s_ident} AS s, {agg_expr} AS y FROM {rel} {sw} GROUP BY x, s",
            bind,
        ).fetchall()
        x_tot: dict[str, float] = {}
        s_tot: dict[str, float] = {}
        cells_map: dict[tuple[str, str], float] = {}
        for rx, rs, ry in rows:
            xk, sk, fv = str(rx), str(rs), _round_num(ry)
            x_tot[xk] = x_tot.get(xk, 0.0) + fv
            s_tot[sk] = s_tot.get(sk, 0.0) + fv
            cells_map[(xk, sk)] = fv

        if sort_by == "x_asc":
            cats = [k for k, _ in sorted(x_tot.items(), key=lambda kv: kv[0])[:limit]]
        elif sort_by == "x_desc":
            cats = [k for k, _ in sorted(x_tot.items(), key=lambda kv: kv[0], reverse=True)[:limit]]
        elif sort_by == "y_asc":
            cats = [k for k, _ in sorted(x_tot.items(), key=lambda kv: kv[1])[:limit]]
        else:
            cats = [k for k, _ in sorted(x_tot.items(), key=lambda kv: -kv[1])[:limit]]

        top_series = [k for k, _ in sorted(s_tot.items(), key=lambda kv: -kv[1])[:12]]
        series_out = [
            {"name": sn, "values": [cells_map.get((c, sn), 0.0) for c in cats]}
            for sn in top_series
        ]
        is_cnt = agg in ("count", "count_distinct") and y_metric is None
        return {
            "chartType": chart_type,
            "filteredRowCount": filtered_count,
            "appliedFilterCount": applied,
            "categories": cats,
            "series": series_out,
            "yNumberFormat": "plain" if is_cnt else (y_metric.get("numberFormat") if y_metric else (y_col.get("numberFormat") if y_col else None)),
            "yCurrencySymbol": None if is_cnt else (y_metric.get("currencySymbol") if y_metric else (y_col.get("currencySymbol") if y_col else None)),
        }

    # Multi-Y or Single Series
    y_col_names = config.get("yColumns") or []
    resolved_measures = (
        [resolve_measure(n) for n in y_col_names]
        if len(y_col_names) > 0
        else [(y_col, y_metric)]
    )
    select_y = ", ".join(
        f"{_duckdb_agg_expr(agg, c, m)} AS y_{i}" for i, (c, m) in enumerate(resolved_measures)
    )
    order_multi = {
        "x_asc": "ORDER BY x ASC",
        "x_desc": "ORDER BY x DESC",
        "y_asc": "ORDER BY y_0 ASC",
        "y_desc": "ORDER BY y_0 DESC",
    }.get(sort_by, "ORDER BY y_0 DESC")

    rows = con.execute(
        f"SELECT {x_expr} AS x, {select_y} FROM {rel} {gw} GROUP BY x {order_multi} LIMIT ?",
        [*bind, limit],
    ).fetchall()
    cats = [str(r[0]) for r in rows]
    series_out = [
        {
            "name": (m.get("label") or (y_col_names[idx] if idx < len(y_col_names) else config.get("yColumn")) or "Metric")
            if m
            else (c["name"] if c else "Count"),
            "values": [None if r[idx + 1] is None else _round_num(r[idx + 1]) for r in rows],
        }
        for idx, (c, m) in enumerate(resolved_measures)
    ]
    first_col, first_met = resolved_measures[0]
    is_cnt = agg in ("count", "count_distinct") and first_met is None
    return {
        "chartType": chart_type,
        "filteredRowCount": filtered_count,
        "appliedFilterCount": applied,
        "categories": cats,
        "series": series_out,
        "yNumberFormat": "plain" if is_cnt else (first_met.get("numberFormat") if first_met else (first_col.get("numberFormat") if first_col else None)),
        "yCurrencySymbol": None if is_cnt else (first_met.get("currencySymbol") if first_met else (first_col.get("currencySymbol") if first_col else None)),
    }


def handle_cohort_pairs(con: duckdb.DuckDBPyConnection, params: dict[str, Any]) -> dict[str, Any]:
    rel = _parquet_relation(str(params["parquetPath"]))
    columns: list[dict[str, Any]] = params["columns"]
    col_map = {c["name"]: c for c in columns}
    date_col = str(params["dateColumn"])
    entity_col = str(params["entityColumn"])
    gran = str(params.get("granularity") or "month")
    if date_col not in col_map:
        raise ValueError(f'Column "{date_col}" does not exist in this dataset.')
    if entity_col not in col_map:
        raise ValueError(f'Column "{entity_col}" does not exist in this dataset.')

    where_sql, bind, applied = _build_duckdb_where(
        col_map, params.get("widgetFilters") or [], params.get("externalFilters") or []
    )
    filtered_count = int(con.execute(f"SELECT COUNT(*) FROM {rel} {where_sql}", bind).fetchone()[0])

    d_expr = _duckdb_date_bucket_expr(_quote_ident(date_col), gran)
    e_expr = f"CAST({_quote_ident(entity_col)} AS VARCHAR)"
    cw = _append_where(
        where_sql,
        f"{_quote_ident(date_col)} IS NOT NULL AND {_quote_ident(entity_col)} IS NOT NULL",
    )
    rows = con.execute(
        f"SELECT DISTINCT {e_expr} AS entity, {d_expr} AS period FROM {rel} {cw} LIMIT 250000",
        bind,
    ).fetchall()
    return {
        "filteredRowCount": filtered_count,
        "appliedFilterCount": applied,
        "pairs": [{"entity": str(r[0]), "period": str(r[1])} for r in rows],
    }


def handle_quality_scan(con: duckdb.DuckDBPyConnection, params: dict[str, Any]) -> dict[str, Any]:
    dataset_id = str(params["datasetId"])
    dataset_name = str(params["datasetName"])
    storage_format = str(params["storageFormat"])
    columns: list[dict[str, Any]] = params["columns"]
    view_name = "v_qscan_main"

    if storage_format == "parquet":
        rel = _parquet_relation(str(params["parquetPath"]))
        con.execute(f"CREATE OR REPLACE TEMP VIEW {view_name} AS SELECT * FROM {rel}")
    else:
        _load_sqlite_table_into_duckdb(
            con,
            str(params["sqliteDbPath"]),
            str(params["tableName"]),
            columns,
            view_name,
        )

    row_count = int(con.execute(f"SELECT COUNT(*) FROM {view_name}").fetchone()[0])
    desc = con.execute(f"DESCRIBE SELECT * FROM {view_name}").fetchall()
    col_defs = [(str(r[0]), str(r[1])) for r in desc]
    col_meta_map = {c["name"]: c for c in columns}

    if row_count > 0 and col_defs:
        distinct_rows = int(
            con.execute(f"SELECT COUNT(*) FROM (SELECT DISTINCT * FROM {view_name})").fetchone()[0]
        )
        exact_dups = max(0, row_count - distinct_rows)
        all_null_cond = " AND ".join(f"{_quote_ident(n)} IS NULL" for n, _ in col_defs)
        all_null_rows = int(
            con.execute(f"SELECT COUNT(*) FROM {view_name} WHERE {all_null_cond}").fetchone()[0]
        )
    else:
        exact_dups = 0
        all_null_rows = 0

    dup_pct = round((exact_dups / row_count) * 100.0, 2) if row_count > 0 else 0.0

    col_reports: list[dict[str, Any]] = []
    pii_columns: list[dict[str, str]] = []
    penalty = 0.0
    penalty += min(25.0, dup_pct * 0.8)

    for col_name, dtype in col_defs:
        q = _quote_ident(col_name)
        meta = col_meta_map.get(col_name, {})
        stats = con.execute(
            f"SELECT COUNT(*) - COUNT({q}), COUNT(DISTINCT {q}) FROM {view_name}"
        ).fetchone()
        null_cnt = int(stats[0] or 0)
        distinct_cnt = int(stats[1] or 0)
        null_pct = round((null_cnt / row_count) * 100.0, 2) if row_count > 0 else 0.0

        outlier_cnt = 0
        casing_variants = 0
        ws_issues = 0
        issues: list[str] = []

        if null_pct >= 20.0:
            issues.append(f"High missingness ({null_pct}% null)")
            penalty += min(8.0, null_pct * 0.15)
        elif null_pct > 0:
            penalty += min(2.0, null_pct * 0.05)

        if _is_numeric_dtype(dtype) and row_count - null_cnt >= 8:
            iqr_row = con.execute(
                f"""
                SELECT quantile_cont(CAST({q} AS DOUBLE), 0.25), quantile_cont(CAST({q} AS DOUBLE), 0.75)
                FROM {view_name} WHERE {q} IS NOT NULL
                """
            ).fetchone()
            if iqr_row[0] is not None and iqr_row[1] is not None:
                q1, q3 = float(iqr_row[0]), float(iqr_row[1])
                iqr = q3 - q1
                if iqr > 0:
                    lo, hi = q1 - 1.5 * iqr, q3 + 1.5 * iqr
                    outlier_cnt = int(
                        con.execute(
                            f"SELECT COUNT(*) FROM {view_name} WHERE CAST({q} AS DOUBLE) < ? OR CAST({q} AS DOUBLE) > ?",
                            [lo, hi],
                        ).fetchone()[0]
                    )
                    if outlier_cnt > 0:
                        issues.append(f"{outlier_cnt} IQR numeric outlier(s)")
                        penalty += min(4.0, (outlier_cnt / max(1, row_count)) * 40.0)

        if _is_string_dtype(dtype) and row_count > null_cnt:
            str_check = con.execute(
                f"""
                SELECT
                    COUNT(DISTINCT LOWER(TRIM({q}))) AS norm_cnt,
                    SUM(CASE WHEN {q} != TRIM({q}) THEN 1 ELSE 0 END) AS ws_cnt
                FROM {view_name}
                WHERE {q} IS NOT NULL
                """
            ).fetchone()
            norm_cnt = int(str_check[0] or 0)
            ws_issues = int(str_check[1] or 0)
            if 2 <= distinct_cnt <= 500 and norm_cnt < distinct_cnt:
                casing_variants = distinct_cnt - norm_cnt
                issues.append(f"{casing_variants} inconsistent casing/spacing variant(s)")
                penalty += min(5.0, casing_variants * 1.2)
            if ws_issues > 0:
                issues.append(f"{ws_issues} value(s) with leading/trailing whitespace")
                penalty += min(4.0, (ws_issues / max(1, row_count)) * 20.0)

        # PII detection (honors manual metadata flag too!)
        sample_vals = [
            _json_safe(r[0])
            for r in con.execute(
                f"SELECT DISTINCT {q} FROM {view_name} WHERE {q} IS NOT NULL LIMIT 10"
            ).fetchall()
        ]
        auto_pii = detect_pii_type(col_name, sample_vals)
        is_pii = bool(meta.get("isPii")) or bool(auto_pii)
        pii_type = meta.get("piiType") or auto_pii or ("custom" if meta.get("isPii") else None)
        if is_pii and pii_type:
            pii_columns.append({"column": col_name, "piiType": str(pii_type)})
            issues.append(f"Detected PII ({pii_type})")

        col_reports.append(
            {
                "column": col_name,
                "type": meta.get("type") or dtype,
                "nullCount": null_cnt,
                "nullPct": null_pct,
                "distinctCount": distinct_cnt,
                "outlierCount": outlier_cnt,
                "casingVariantCount": casing_variants,
                "whitespaceIssueCount": ws_issues,
                "isPii": is_pii,
                "piiType": pii_type,
                "issues": issues,
            }
        )

    # Candidate join keys against other workspace datasets
    join_candidates: list[dict[str, Any]] = []
    other_datasets: list[dict[str, Any]] = params.get("otherDatasets") or []
    src_norm_cols = [(_normalize_col_key(n), n) for n, _ in col_defs]

    for other_idx, other in enumerate(other_datasets[:10]):
        other_cols = other.get("columns") or []
        matching_pairs: list[tuple[str, str]] = []
        for snorm, sname in src_norm_cols:
            for oc in other_cols:
                oname = str(oc["name"])
                onorm = _normalize_col_key(oname)
                if (
                    snorm == onorm
                    or (snorm.endswith("_id") and onorm == "id")
                    or (onorm.endswith("_id") and snorm == "id")
                ):
                    matching_pairs.append((sname, oname))
        if not matching_pairs:
            continue

        oview = f"v_qscan_other_{other_idx}"
        try:
            if other.get("storageFormat") == "parquet" and other.get("parquetPath"):
                orel = _parquet_relation(str(other["parquetPath"]))
                con.execute(f"CREATE OR REPLACE TEMP VIEW {oview} AS SELECT * FROM {orel}")
            elif other.get("sqliteDbPath") and other.get("tableName"):
                _load_sqlite_table_into_duckdb(
                    con,
                    str(other["sqliteDbPath"]),
                    str(other["tableName"]),
                    other_cols,
                    oview,
                )
            else:
                continue

            for sname, oname in matching_pairs[:5]:
                qs = _quote_ident(sname)
                qo = _quote_ident(oname)
                ov = con.execute(
                    f"""
                    WITH l AS (
                        SELECT DISTINCT LOWER(TRIM(CAST({qs} AS VARCHAR))) AS k
                        FROM {view_name} WHERE {qs} IS NOT NULL
                    ),
                    r AS (
                        SELECT DISTINCT LOWER(TRIM(CAST({qo} AS VARCHAR))) AS k
                        FROM {oview} WHERE {qo} IS NOT NULL
                    )
                    SELECT
                        (SELECT COUNT(*) FROM l INNER JOIN r ON l.k = r.k),
                        (SELECT COUNT(*) FROM l),
                        (SELECT COUNT(*) FROM r)
                    """
                ).fetchone()
                overlap_cnt = int(ov[0] or 0)
                denom = max(1, min(int(ov[1] or 0), int(ov[2] or 0)))
                ratio = round(overlap_cnt / denom, 3)
                if ratio >= 0.2:
                    join_candidates.append(
                        {
                            "targetDatasetId": str(other["datasetId"]),
                            "targetDatasetName": str(other["datasetName"]),
                            "sourceColumn": sname,
                            "targetColumn": oname,
                            "overlapRatio": ratio,
                        }
                    )
        except Exception:
            continue

    join_candidates.sort(key=lambda c: c["overlapRatio"], reverse=True)
    overall_score = max(0, min(100, int(round(100.0 - penalty))))

    return {
        "datasetId": dataset_id,
        "datasetName": dataset_name,
        "storageFormat": storage_format,
        "scannedAt": datetime.utcnow().isoformat() + "Z",
        "rowCount": row_count,
        "columnCount": len(col_defs),
        "overallScore": overall_score,
        "exactDuplicateRows": exact_dups,
        "duplicatePct": dup_pct,
        "allNullRows": all_null_rows,
        "piiColumns": pii_columns,
        "columns": col_reports,
        "candidateJoinKeys": join_candidates[:10],
    }


def handle_export_parquet_rows(con: duckdb.DuckDBPyConnection, params: dict[str, Any]) -> dict[str, Any]:
    rel = _parquet_relation(str(params["parquetPath"]))
    columns: list[dict[str, Any]] = params["columns"]
    col_map = {c["name"]: c for c in columns}
    search = str(params.get("search") or "").strip()
    sort_by = params.get("sortBy")
    sort_dir = "DESC" if params.get("sortDir") == "desc" else "ASC"
    out_path = str(params["outputPath"])
    fmt = str(params["format"]).lower()

    bind: list[Any] = []
    where_sql = ""
    if search:
        search_conds = [f"LOWER(CAST({_quote_ident(c['name'])} AS VARCHAR)) LIKE ?" for c in columns]
        where_sql = f"WHERE ({' OR '.join(search_conds)})"
        bind.extend([f"%{search.lower()}%"] * len(columns))

    order_sql = ""
    if sort_by and sort_by in col_map:
        order_sql = f"ORDER BY {_quote_ident(sort_by)} {sort_dir} NULLS LAST"

    select_cols = ", ".join(_quote_ident(c["name"]) for c in columns)
    sql = f"SELECT {select_cols} FROM {rel} {where_sql} {order_sql}"

    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    lit_out = _quote_lit(str(Path(out_path).resolve()))
    if fmt == "parquet":
        con.execute(f"COPY ({sql}) TO {lit_out} (FORMAT PARQUET, COMPRESSION ZSTD)", bind)
    elif fmt == "csv":
        con.execute(f"COPY ({sql}) TO {lit_out} (FORMAT CSV, HEADER true)", bind)
    elif fmt == "json":
        con.execute(f"COPY ({sql}) TO {lit_out} (FORMAT JSON, ARRAY true)", bind)
    else:
        raise ValueError(f"Unsupported DuckDB export format: {fmt}")

    return {"ok": True, "outputPath": out_path}


def _create_sandboxed_lab_connection(
    datasets: list[dict[str, Any]],
) -> duckdb.DuckDBPyConnection:
    lab_con = duckdb.connect(":memory:")
    lab_con.execute("SET threads TO 4")
    lab_con.execute("SET allow_community_extensions = false")
    lab_con.execute("SET autoinstall_known_extensions = false")
    lab_con.execute("SET autoload_known_extensions = false")

    allowed_paths: list[str] = []
    for idx, ds in enumerate(datasets):
        sql_name = str(ds.get("sqlName") or "")
        if not re.match(r"^[a-zA-Z_][a-zA-Z0-9_]*$", sql_name):
            continue
        q_name = _quote_ident(sql_name)
        if ds.get("storageFormat") == "parquet" and ds.get("parquetPath"):
            abs_pq = str(Path(str(ds["parquetPath"])).resolve())
            allowed_paths.append(abs_pq)
            lab_con.execute(
                f"CREATE OR REPLACE TEMP VIEW {q_name} AS SELECT * FROM read_parquet({_quote_lit(abs_pq)})"
            )
        elif ds.get("sqliteDbPath") and ds.get("tableName"):
            internal_view = f"_lab_sqlite_{idx}"
            _load_sqlite_table_into_duckdb(
                lab_con,
                str(ds["sqliteDbPath"]),
                str(ds["tableName"]),
                ds.get("columns") or [],
                internal_view,
            )
            lab_con.execute(
                f"CREATE OR REPLACE TEMP VIEW {q_name} AS SELECT * FROM {internal_view}"
            )

    if allowed_paths:
        lab_con.execute("SET allowed_paths = ?", [allowed_paths])
    lab_con.execute("SET enable_external_access = false")
    lab_con.execute("SET lock_configuration = true")
    return lab_con


def _dedupe_column_names(raw_names: list[str]) -> list[str]:
    seen: dict[str, int] = {}
    out: list[str] = []
    for raw in raw_names:
        base = re.sub(r":(\d+)$", r"_\1", str(raw or "col")).strip() or "col"
        if base not in seen:
            seen[base] = 1
            out.append(base)
        else:
            seen[base] += 1
            candidate = f"{base}_{seen[base]}"
            while candidate in seen:
                seen[base] += 1
                candidate = f"{base}_{seen[base]}"
            seen[candidate] = 1
            out.append(candidate)
    return out


def handle_query_lab(_con: duckdb.DuckDBPyConnection, params: dict[str, Any]) -> dict[str, Any]:
    sql = str(params.get("sql") or "").strip().rstrip(";").strip()
    if not sql:
        raise ValueError("SQL query cannot be empty.")
    datasets: list[dict[str, Any]] = params.get("datasets") or []
    limit = max(1, min(5000, int(params.get("limit") or 500)))
    timeout_ms = max(1000, min(60_000, int(params.get("timeoutMs") or 15_000)))

    lab_con = _create_sandboxed_lab_connection(datasets)
    timed_out = False

    def _on_timeout() -> None:
        nonlocal timed_out
        timed_out = True
        try:
            lab_con.interrupt()
        except Exception:
            pass

    timer = threading.Timer(timeout_ms / 1000.0, _on_timeout)
    timer.daemon = True
    timer.start()
    t0 = time.perf_counter()
    try:
        wrapped = f"SELECT * FROM ({sql}) AS _prism_lab LIMIT {limit + 1}"
        cur = lab_con.execute(wrapped)
        desc = cur.description or []
        col_names = _dedupe_column_names([str(d[0]) for d in desc])
        col_types = [str(d[1]) for d in desc]
        raw_rows = cur.fetchall()
        duration_ms = int(round((time.perf_counter() - t0) * 1000))
    except Exception as exc:
        if timed_out:
            raise ValueError(f"Query timed out after {timeout_ms} ms.") from exc
        raise
    finally:
        timer.cancel()
        lab_con.close()

    truncated = len(raw_rows) > limit
    sliced = raw_rows[:limit]
    rows_out: list[dict[str, Any]] = []
    for row in sliced:
        obj: dict[str, Any] = {}
        for idx, cname in enumerate(col_names):
            obj[cname] = _json_safe(row[idx])
        rows_out.append(obj)

    return {
        "columns": [{"name": n, "type": t} for n, t in zip(col_names, col_types)],
        "rows": rows_out,
        "rowCount": len(rows_out),
        "truncated": truncated,
        "durationMs": duration_ms,
        "executedSql": sql,
    }


def handle_materialize_query(_con: duckdb.DuckDBPyConnection, params: dict[str, Any]) -> dict[str, Any]:
    sql = str(params.get("sql") or "").strip().rstrip(";").strip()
    if not sql:
        raise ValueError("SQL query cannot be empty.")
    datasets: list[dict[str, Any]] = params.get("datasets") or []
    output_path = str(params["outputPath"])
    max_rows = max(1, min(500_000, int(params.get("maxRows") or 200_000)))
    timeout_ms = max(1000, min(60_000, int(params.get("timeoutMs") or 30_000)))

    lab_con = _create_sandboxed_lab_connection(datasets)
    timed_out = False

    def _on_timeout() -> None:
        nonlocal timed_out
        timed_out = True
        try:
            lab_con.interrupt()
        except Exception:
            pass

    timer = threading.Timer(timeout_ms / 1000.0, _on_timeout)
    timer.daemon = True
    timer.start()
    t0 = time.perf_counter()
    try:
        wrapped = f"SELECT * FROM ({sql}) AS _prism_mat LIMIT {max_rows}"
        cur = lab_con.execute(wrapped)
        desc = cur.description or []
        col_names = _dedupe_column_names([str(d[0]) for d in desc])
        arrow_tbl = cur.to_arrow_table()
        duration_ms = int(round((time.perf_counter() - t0) * 1000))
    except Exception as exc:
        if timed_out:
            raise ValueError(f"Query materialization timed out after {timeout_ms} ms.") from exc
        raise
    finally:
        timer.cancel()
        lab_con.close()

    if arrow_tbl.num_rows == 0:
        raise ValueError("Query returned 0 rows; cannot materialize an empty dataset.")

    if len(col_names) == arrow_tbl.num_columns:
        arrow_tbl = arrow_tbl.rename_columns(col_names)

    df = pl.from_arrow(arrow_tbl)
    null_cols = [c for c, dt in df.schema.items() if dt == pl.Null]
    if null_cols:
        df = df.with_columns([pl.col(c).cast(pl.String) for c in null_cols])
    out = Path(output_path).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    df.write_parquet(str(out), compression="zstd")

    return {
        "ok": True,
        "outputPath": str(out),
        "rowCount": int(df.height),
        "durationMs": duration_ms,
    }


def handle_suggest_relationships(
    _con: duckdb.DuckDBPyConnection, params: dict[str, Any]
) -> dict[str, Any]:
    datasets: list[dict[str, Any]] = (params.get("datasets") or [])[:20]
    if len(datasets) < 2:
        return {"suggestions": []}

    lab_con = _create_sandboxed_lab_connection(datasets)
    suggestions: list[dict[str, Any]] = []
    try:
        for i in range(len(datasets)):
            left = datasets[i]
            l_sql = str(left.get("sqlName") or "")
            l_cols = left.get("columns") or []
            if not l_sql or not l_cols:
                continue
            for j in range(i + 1, len(datasets)):
                right = datasets[j]
                r_sql = str(right.get("sqlName") or "")
                r_cols = right.get("columns") or []
                if not r_sql or not r_cols:
                    continue

                pairs: list[tuple[str, str]] = []
                for lc in l_cols:
                    lname = str(lc["name"])
                    lnorm = _normalize_col_key(lname)
                    for rc in r_cols:
                        rname = str(rc["name"])
                        rnorm = _normalize_col_key(rname)
                        if (
                            lnorm == rnorm
                            or (lnorm.endswith("_id") and rnorm == "id")
                            or (rnorm.endswith("_id") and lnorm == "id")
                        ):
                            pairs.append((lname, rname))

                for lname, rname in pairs[:5]:
                    try:
                        ql = _quote_ident(lname)
                        qr = _quote_ident(rname)
                        ql_tbl = _quote_ident(l_sql)
                        qr_tbl = _quote_ident(r_sql)
                        ov = lab_con.execute(
                            f"""
                            WITH l AS (
                                SELECT DISTINCT LOWER(TRIM(CAST({ql} AS VARCHAR))) AS k
                                FROM {ql_tbl} WHERE {ql} IS NOT NULL
                            ),
                            r AS (
                                SELECT DISTINCT LOWER(TRIM(CAST({qr} AS VARCHAR))) AS k
                                FROM {qr_tbl} WHERE {qr} IS NOT NULL
                            )
                            SELECT
                                (SELECT COUNT(*) FROM l INNER JOIN r ON l.k = r.k),
                                (SELECT COUNT(*) FROM l),
                                (SELECT COUNT(*) FROM r)
                            """
                        ).fetchone()
                        overlap_cnt = int(ov[0] or 0)
                        denom = max(1, min(int(ov[1] or 0), int(ov[2] or 0)))
                        ratio = round(overlap_cnt / denom, 3)
                        if overlap_cnt > 0 and ratio >= 0.2:
                            suggestions.append(
                                {
                                    "leftDatasetId": str(left["datasetId"]),
                                    "leftDatasetName": str(left["datasetName"]),
                                    "leftSqlName": l_sql,
                                    "leftColumn": lname,
                                    "rightDatasetId": str(right["datasetId"]),
                                    "rightDatasetName": str(right["datasetName"]),
                                    "rightSqlName": r_sql,
                                    "rightColumn": rname,
                                    "overlapRatio": ratio,
                                }
                            )
                    except Exception:
                        continue
    finally:
        lab_con.close()

    suggestions.sort(key=lambda s: s["overlapRatio"], reverse=True)
    return {"suggestions": suggestions[:25]}


def handle_snapshot_sqlite_to_parquet(
    con: duckdb.DuckDBPyConnection, params: dict[str, Any]
) -> dict[str, Any]:
    db_path = str(params["sqliteDbPath"])
    table_name = str(params["tableName"])
    columns: list[dict[str, Any]] = params["columns"]
    out_path = str(Path(str(params["outputPath"])).resolve())
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)

    view_name = "v_snap_sqlite"
    _load_sqlite_table_into_duckdb(con, db_path, table_name, columns, view_name)
    con.execute(f"COPY (SELECT * FROM {view_name}) TO {_quote_lit(out_path)} (FORMAT PARQUET, COMPRESSION ZSTD)")
    size_bytes = Path(out_path).stat().st_size if Path(out_path).exists() else 0
    return {"ok": True, "outputPath": out_path, "sizeBytes": int(size_bytes)}


def handle_diff_parquets(
    con: duckdb.DuckDBPyConnection, params: dict[str, Any]
) -> dict[str, Any]:
    from_path = str(Path(str(params["fromParquetPath"])).resolve())
    to_path = str(Path(str(params["toParquetPath"])).resolve())
    rel_from = _parquet_relation(from_path)
    rel_to = _parquet_relation(to_path)

    from_rows = int(con.execute(f"SELECT COUNT(*) FROM {rel_from}").fetchone()[0])
    to_rows = int(con.execute(f"SELECT COUNT(*) FROM {rel_to}").fetchone()[0])
    row_delta = to_rows - from_rows
    row_delta_pct = round((row_delta / from_rows) * 100.0, 2) if from_rows > 0 else None

    from_desc = [(str(r[0]), str(r[1])) for r in con.execute(f"DESCRIBE SELECT * FROM {rel_from}").fetchall()]
    to_desc = [(str(r[0]), str(r[1])) for r in con.execute(f"DESCRIBE SELECT * FROM {rel_to}").fetchall()]
    from_map = dict(from_desc)
    to_map = dict(to_desc)

    all_col_names: list[str] = []
    seen_cols: set[str] = set()
    for n, _ in from_desc + to_desc:
        if n not in seen_cols:
            seen_cols.add(n)
            all_col_names.append(n)

    column_diffs: list[dict[str, Any]] = []
    added_cols: list[str] = []
    removed_cols: list[str] = []
    type_changed: list[dict[str, Any]] = []
    control_shifts: list[dict[str, Any]] = []

    for col in all_col_names:
        ft = from_map.get(col)
        tt = to_map.get(col)
        if ft is None and tt is not None:
            status = "added"
            added_cols.append(col)
        elif ft is not None and tt is None:
            status = "removed"
            removed_cols.append(col)
        elif ft != tt:
            status = "type_changed"
        else:
            status = "unchanged"

        entry = {"column": col, "status": status, "fromType": ft, "toType": tt}
        column_diffs.append(entry)
        if status == "type_changed":
            type_changed.append(entry)

        # Compute numeric control totals whenever column is numeric in either version
        is_from_num = ft is not None and _is_numeric_dtype(ft)
        is_to_num = tt is not None and _is_numeric_dtype(tt)
        if is_from_num or is_to_num:
            q = _quote_ident(col)
            f_sum = f_mean = t_sum = t_mean = None
            if is_from_num:
                r = con.execute(
                    f"SELECT SUM(TRY_CAST({q} AS DOUBLE)), AVG(TRY_CAST({q} AS DOUBLE)) FROM {rel_from}"
                ).fetchone()
                f_sum = _json_safe(r[0])
                f_mean = _json_safe(r[1])
            if is_to_num:
                r = con.execute(
                    f"SELECT SUM(TRY_CAST({q} AS DOUBLE)), AVG(TRY_CAST({q} AS DOUBLE)) FROM {rel_to}"
                ).fetchone()
                t_sum = _json_safe(r[0])
                t_mean = _json_safe(r[1])

            delta = None
            delta_pct = None
            if isinstance(f_sum, (int, float)) and isinstance(t_sum, (int, float)):
                delta = round(float(t_sum) - float(f_sum), 4)
                if f_sum != 0:
                    delta_pct = round(((float(t_sum) - float(f_sum)) / abs(float(f_sum))) * 100.0, 2)

            control_shifts.append(
                {
                    "column": col,
                    "fromSum": round(float(f_sum), 4) if isinstance(f_sum, (int, float)) else None,
                    "toSum": round(float(t_sum), 4) if isinstance(t_sum, (int, float)) else None,
                    "delta": delta,
                    "deltaPct": delta_pct,
                    "fromMean": round(float(f_mean), 4) if isinstance(f_mean, (int, float)) else None,
                    "toMean": round(float(t_mean), 4) if isinstance(t_mean, (int, float)) else None,
                }
            )

    return {
        "fromRows": from_rows,
        "toRows": to_rows,
        "rowDelta": row_delta,
        "rowDeltaPct": row_delta_pct,
        "addedColumns": added_cols,
        "removedColumns": removed_cols,
        "typeChangedColumns": type_changed,
        "columnDiffs": column_diffs,
        "controlTotalShifts": control_shifts,
    }


def _bind_analysis_view(
    con: duckdb.DuckDBPyConnection, params: dict[str, Any], view_name: str = "v_analyze_ds"
) -> tuple[str, list[Any]]:
    storage_format = str(params.get("storageFormat") or "sqlite")
    columns: list[dict[str, Any]] = params.get("columns") or []
    col_map = {str(c["name"]): c for c in columns}

    if storage_format == "parquet" and params.get("parquetPath"):
        rel = _parquet_relation(str(params["parquetPath"]))
        con.execute(f"CREATE OR REPLACE TEMP VIEW {view_name} AS SELECT * FROM {rel}")
    elif params.get("sqliteDbPath") and params.get("tableName") and str(params.get("sqliteDbPath")) != ":memory:":
        _load_sqlite_table_into_duckdb(
            con,
            str(params["sqliteDbPath"]),
            str(params["tableName"]),
            columns,
            view_name,
        )
    elif params.get("inlineRows") is not None:
        inline_rows: list[dict[str, Any]] = params.get("inlineRows") or []
        col_names = [str(c["name"]) for c in columns]
        data_dict = {n: [r.get(n) for r in inline_rows] for n in col_names}
        df = pl.DataFrame(data_dict, strict=False) if col_names else pl.DataFrame()
        try:
            con.abort()
        except Exception:
            pass
        con.register(f"{view_name}_arrow", df.to_arrow())
        con.execute(f"CREATE OR REPLACE TEMP VIEW {view_name} AS SELECT * FROM {view_name}_arrow")
    else:
        raise ValueError("Dataset storage location is unavailable for statistical analysis.")

    where_sql, bind, _applied = _build_duckdb_where(col_map, params.get("filters") or [], [])
    return where_sql, bind


def handle_analyze_forecast(con: duckdb.DuckDBPyConnection, params: dict[str, Any]) -> dict[str, Any]:
    view_name = "v_analyze_forecast"
    where_sql, bind = _bind_analysis_view(con, params, view_name)
    date_col = str(params["dateColumn"])
    gran = str(params.get("dateGranularity") or "month")
    date_bucket_sql = _duckdb_date_bucket_expr(_quote_ident(date_col), gran)
    return run_dataset_forecast(con, view_name, where_sql, bind, date_bucket_sql, params)


def handle_analyze_anomalies(con: duckdb.DuckDBPyConnection, params: dict[str, Any]) -> dict[str, Any]:
    view_name = "v_analyze_anomalies"
    where_sql, bind = _bind_analysis_view(con, params, view_name)
    date_col = str(params["dateColumn"])
    gran = str(params.get("dateGranularity") or "day")
    date_bucket_sql = _duckdb_date_bucket_expr(_quote_ident(date_col), gran)
    return run_dataset_anomalies(con, view_name, where_sql, bind, date_bucket_sql, params)


def handle_analyze_correlations(con: duckdb.DuckDBPyConnection, params: dict[str, Any]) -> dict[str, Any]:
    view_name = "v_analyze_corr"
    where_sql, bind = _bind_analysis_view(con, params, view_name)
    return run_dataset_correlations(con, view_name, where_sql, bind, params)


def handle_analyze_drivers(con: duckdb.DuckDBPyConnection, params: dict[str, Any]) -> dict[str, Any]:
    view_name = "v_analyze_drivers"
    where_sql, bind = _bind_analysis_view(con, params, view_name)
    mode = str(params.get("comparisonMode") or "period")
    split_col = str(params["splitColumn"])
    gran = str(params.get("dateGranularity") or "month")
    date_bucket_sql = _duckdb_date_bucket_expr(_quote_ident(split_col), gran) if mode == "period" else None
    return run_dataset_drivers(con, view_name, where_sql, bind, date_bucket_sql, params)


def handle_compute_chart_overlays(_con: duckdb.DuckDBPyConnection, params: dict[str, Any]) -> dict[str, Any]:
    return compute_chart_overlays(params)


def handle_inspect_duckdb_file(_con: duckdb.DuckDBPyConnection, params: dict[str, Any]) -> dict[str, Any]:
    db_path = str(Path(str(params["duckdbPath"])).resolve())
    requested_table = str(params.get("tableName") or "").strip()
    max_rows = max(1, min(100, int(params.get("maxRows") or 25)))

    dcon = duckdb.connect(db_path, read_only=True)
    try:
        tbl_rows = dcon.execute(
            "SELECT table_name FROM information_schema.tables "
            "WHERE table_schema = 'main' AND table_type IN ('BASE TABLE', 'VIEW') "
            "ORDER BY table_name ASC"
        ).fetchall()
        tables = [str(r[0]) for r in tbl_rows]
        if not tables:
            raise ValueError("DuckDB database file contains no tables or views in the main schema.")

        selected = requested_table if requested_table in tables else tables[0]
        q_tbl = _quote_ident(selected)
        cur = dcon.execute(f"SELECT * FROM {q_tbl} LIMIT ?", [max_rows])
        col_names = [str(d[0]) for d in (cur.description or [])]
        raw_rows = cur.fetchall()
        rows = [{col_names[i]: _json_safe(r[i]) for i in range(len(col_names))} for r in raw_rows]
        return {
            "tables": tables,
            "selectedTable": selected,
            "columns": col_names,
            "rows": rows,
            "totalPreviewRows": len(rows),
        }
    finally:
        dcon.close()


def handle_export_duckdb_table_to_parquet(
    _con: duckdb.DuckDBPyConnection, params: dict[str, Any]
) -> dict[str, Any]:
    db_path = str(Path(str(params["duckdbPath"])).resolve())
    requested_table = str(params.get("tableName") or "").strip()
    out_path = str(Path(str(params["outputPath"])).resolve())
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)

    dcon = duckdb.connect(db_path, read_only=True)
    try:
        tbl_rows = dcon.execute(
            "SELECT table_name FROM information_schema.tables "
            "WHERE table_schema = 'main' AND table_type IN ('BASE TABLE', 'VIEW') "
            "ORDER BY table_name ASC"
        ).fetchall()
        tables = [str(r[0]) for r in tbl_rows]
        if not tables:
            raise ValueError("DuckDB database file contains no tables or views in the main schema.")
        selected = requested_table if requested_table in tables else tables[0]
        q_tbl = _quote_ident(selected)
        cnt_row = dcon.execute(f"SELECT COUNT(*) FROM {q_tbl}").fetchone()
        row_count = int(cnt_row[0] or 0) if cnt_row else 0
        dcon.execute(
            f"COPY (SELECT * FROM {q_tbl}) TO {_quote_lit(out_path)} (FORMAT PARQUET, COMPRESSION ZSTD)"
        )
        return {"ok": True, "selectedTable": selected, "tables": tables, "outputPath": out_path, "rowCount": row_count}
    finally:
        dcon.close()


def handle_concat_parquets(con: duckdb.DuckDBPyConnection, params: dict[str, Any]) -> dict[str, Any]:
    base_path = str(Path(str(params["baseParquetPath"])).resolve())
    out_path = str(Path(str(params["outputPath"])).resolve())
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    rel_base = _parquet_relation(base_path)

    append_pq = params.get("appendParquetPath")
    append_rows = params.get("appendRows")

    if append_pq:
        rel_add = _parquet_relation(str(Path(str(append_pq)).resolve()))
        con.execute(
            f"COPY (SELECT * FROM {rel_base} UNION ALL BY NAME SELECT * FROM {rel_add}) "
            f"TO {_quote_lit(out_path)} (FORMAT PARQUET, COMPRESSION ZSTD)"
        )
    elif isinstance(append_rows, list) and len(append_rows) > 0:
        df_add = pl.DataFrame(append_rows, strict=False)
        try:
            con.abort()
        except Exception:
            pass
        con.register("v_concat_add_arrow", df_add.to_arrow())
        con.execute(
            f"COPY (SELECT * FROM {rel_base} UNION ALL BY NAME SELECT * FROM v_concat_add_arrow) "
            f"TO {_quote_lit(out_path)} (FORMAT PARQUET, COMPRESSION ZSTD)"
        )
    else:
        raise ValueError("concat_parquets requires appendParquetPath or non-empty appendRows.")

    cnt = int(con.execute(f"SELECT COUNT(*) FROM {_parquet_relation(out_path)}").fetchone()[0])
    return {"ok": True, "outputPath": out_path, "rowCount": cnt}


def main() -> int:
    con = duckdb.connect(":memory:")
    con.execute("SET threads TO 4")

    handlers = {
        "ping": lambda _con, _p: {"ok": True, "duckdb_version": duckdb.__version__},
        "profile_parquet": handle_profile_parquet,
        "query_chart": handle_query_chart,
        "cohort_pairs": handle_cohort_pairs,
        "get_rows": handle_get_rows,
        "get_column_values": handle_get_column_values,
        "quality_scan": handle_quality_scan,
        "export_parquet_rows": handle_export_parquet_rows,
        "query_lab": handle_query_lab,
        "materialize_query": handle_materialize_query,
        "suggest_relationships": handle_suggest_relationships,
        "snapshot_sqlite_to_parquet": handle_snapshot_sqlite_to_parquet,
        "diff_parquets": handle_diff_parquets,
        "analyze_forecast": handle_analyze_forecast,
        "analyze_anomalies": handle_analyze_anomalies,
        "analyze_correlations": handle_analyze_correlations,
        "analyze_drivers": handle_analyze_drivers,
        "compute_chart_overlays": handle_compute_chart_overlays,
        "inspect_duckdb_file": handle_inspect_duckdb_file,
        "export_duckdb_table_to_parquet": handle_export_duckdb_table_to_parquet,
        "concat_parquets": handle_concat_parquets,
    }

    try:
        for raw_line in sys.stdin:
            line = raw_line.strip()
            if not line:
                continue
            req_id = None
            try:
                msg = json.loads(line)
                req_id = msg.get("id")
                action = msg.get("action")
                params = msg.get("params") or {}
                if action not in handlers:
                    raise ValueError(f"Unknown analytics_worker action: {action}")
                req_con = con.cursor()
                try:
                    result = handlers[action](req_con, params)
                finally:
                    try:
                        req_con.close()
                    except Exception:
                        pass
                sys.stdout.write(json.dumps({"id": req_id, "ok": True, "result": result}, ensure_ascii=False) + "\n")
                sys.stdout.flush()
            except Exception as exc:
                sys.stdout.write(
                    json.dumps({"id": req_id, "ok": False, "error": str(exc)}, ensure_ascii=False) + "\n"
                )
                sys.stdout.flush()
    finally:
        con.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
