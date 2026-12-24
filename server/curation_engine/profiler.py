"""Fast out-of-core dataset profiler powered by DuckDB & Polars.

Supports CSV, Parquet, JSON/NDJSON, and Excel (.xlsx) without mutating raw inputs.
Honors --schema-only privacy mode by omitting all sample rows and sample values.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import duckdb
import polars as pl

from pii_detector import detect_pii_type


def _json_safe(val: Any) -> Any:
    if val is None:
        return None
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, str)):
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


def _quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def _quote_lit(val: str) -> str:
    return "'" + val.replace("'", "''") + "'"


def _detect_format(path: Path) -> str:
    ext = path.suffix.lower()
    if ext == ".parquet":
        return "parquet"
    if ext in (".json", ".ndjson", ".jsonl"):
        return "json"
    if ext == ".xlsx":
        return "xlsx"
    if ext in (".csv", ".tsv", ".txt"):
        return "csv"
    raise ValueError(f"Unsupported file format: {path.name}")


def _register_file_view(con: duckdb.DuckDBPyConnection, path: Path, view_name: str) -> str:
    fmt = _detect_format(path)
    p_str = _quote_lit(str(path.resolve()))

    if fmt == "parquet":
        con.execute(f"CREATE OR REPLACE VIEW {view_name} AS SELECT * FROM read_parquet({p_str})")
    elif fmt == "json":
        con.execute(f"CREATE OR REPLACE VIEW {view_name} AS SELECT * FROM read_json_auto({p_str})")
    elif fmt == "xlsx":
        df = pl.read_excel(str(path.resolve()), engine="openpyxl")
        con.register(f"{view_name}_arrow", df.to_arrow())
        con.execute(f"CREATE OR REPLACE VIEW {view_name} AS SELECT * FROM {view_name}_arrow")
    else:
        csv_attempts = [
            f"read_csv_auto({p_str})",
            f"read_csv_auto({p_str}, all_varchar=true, strict_mode=false, null_padding=true)",
            f"read_csv_auto({p_str}, encoding='cp1252', all_varchar=true, strict_mode=false, null_padding=true)",
            f"read_csv_auto({p_str}, encoding='latin-1', all_varchar=true, strict_mode=false, null_padding=true)",
            f"read_csv_auto({p_str}, encoding='utf-16', all_varchar=true, strict_mode=false, null_padding=true)",
            f"read_csv_auto({p_str}, all_varchar=true, strict_mode=false, null_padding=true, ignore_errors=true)",
        ]
        last_err: Exception | None = None
        for expr in csv_attempts:
            try:
                con.execute(f"CREATE OR REPLACE VIEW {view_name} AS SELECT * FROM {expr}")
                last_err = None
                break
            except duckdb.Error as err:
                last_err = err
        if last_err is not None:
            raise last_err
    return fmt


def _is_numeric_duckdb_type(dtype: str) -> bool:
    upper = dtype.upper()
    return any(
        tok in upper
        for tok in ("INT", "DOUBLE", "FLOAT", "DECIMAL", "NUMERIC", "REAL", "HUGEINT", "BIGINT")
    )


def _is_string_duckdb_type(dtype: str) -> bool:
    upper = dtype.upper()
    return "CHAR" in upper or "TEXT" in upper or "STRING" in upper


def _normalize_col_key(name: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "_", name.strip().lower()).strip("_")
    return cleaned


def profile_single_file(
    con: duckdb.DuckDBPyConnection,
    path: Path,
    view_name: str,
    schema_only: bool,
) -> dict[str, Any]:
    fmt = _register_file_view(con, path, view_name)
    row_count = int(con.execute(f"SELECT COUNT(*) FROM {view_name}").fetchone()[0])

    desc_rows = con.execute(f"DESCRIBE SELECT * FROM {view_name}").fetchall()
    col_defs: list[tuple[str, str]] = [(str(r[0]), str(r[1])) for r in desc_rows]

    # Exact duplicate row estimate & all-null row count via DuckDB
    if row_count > 0 and col_defs:
        distinct_rows = int(
            con.execute(f"SELECT COUNT(*) FROM (SELECT DISTINCT * FROM {view_name})").fetchone()[0]
        )
        estimated_duplicate_rows = max(0, row_count - distinct_rows)

        all_null_cond = " AND ".join(f"{_quote_ident(name)} IS NULL" for name, _ in col_defs)
        all_null_rows = int(
            con.execute(f"SELECT COUNT(*) FROM {view_name} WHERE {all_null_cond}").fetchone()[0]
        )
    else:
        estimated_duplicate_rows = 0
        all_null_rows = 0

    columns_profile: list[dict[str, Any]] = []
    messy_categorical_columns: list[str] = []
    pii_columns: list[str] = []
    total_nulls = 0

    for col_name, col_type in col_defs:
        qcol = _quote_ident(col_name)
        base_stats = con.execute(
            f"""
            SELECT
                COUNT(*) - COUNT({qcol}) AS null_cnt,
                COUNT(DISTINCT {qcol}) AS distinct_cnt,
                MIN({qcol}) AS min_v,
                MAX({qcol}) AS max_v
            FROM {view_name}
            """
        ).fetchone()
        null_cnt = int(base_stats[0] or 0)
        distinct_cnt = int(base_stats[1] or 0)
        is_str = _is_string_duckdb_type(col_type)
        min_v = None if (schema_only and is_str) else _json_safe(base_stats[2])
        max_v = None if (schema_only and is_str) else _json_safe(base_stats[3])
        total_nulls += null_cnt
        null_pct = round((null_cnt / row_count) * 100.0, 2) if row_count > 0 else 0.0

        quantiles: dict[str, Any] | None = None
        if _is_numeric_duckdb_type(col_type) and row_count > null_cnt:
            q_row = con.execute(
                f"""
                SELECT
                    quantile_cont({qcol}, 0.25),
                    quantile_cont({qcol}, 0.50),
                    quantile_cont({qcol}, 0.75)
                FROM {view_name}
                WHERE {qcol} IS NOT NULL
                """
            ).fetchone()
            quantiles = {
                "p25": _json_safe(q_row[0]),
                "p50": _json_safe(q_row[1]),
                "p75": _json_safe(q_row[2]),
            }

        sample_vals = con.execute(
            f"SELECT DISTINCT {qcol} FROM {view_name} WHERE {qcol} IS NOT NULL LIMIT 8"
        ).fetchall()
        raw_samples_list = [_json_safe(r[0]) for r in sample_vals]
        pii_type = detect_pii_type(col_name, raw_samples_list)
        if pii_type:
            pii_columns.append(col_name)

        # Redact string min/max if schema-only OR if column contains PII!
        if pii_type:
            min_v = None if is_str else min_v
            max_v = None if is_str else max_v

        looks_messy_categorical = False
        if (
            not pii_type
            and _is_string_duckdb_type(col_type)
            and 2 <= distinct_cnt <= 200
            and row_count > 0
        ):
            messy_row = con.execute(
                f"""
                SELECT
                    COUNT(DISTINCT LOWER(REGEXP_REPLACE(TRIM({qcol}), '[^a-zA-Z0-9]+', '', 'g'))) AS norm_cnt,
                    SUM(CASE WHEN {qcol} != TRIM({qcol}) THEN 1 ELSE 0 END) AS ws_cnt
                FROM {view_name}
                WHERE {qcol} IS NOT NULL
                """
            ).fetchone()
            norm_cnt = int(messy_row[0] or 0)
            ws_cnt = int(messy_row[1] or 0)
            # Flag if casing/punctuation/whitespace collapses distinct variants or short categorical strings vary
            if norm_cnt < distinct_cnt or ws_cnt > 0:
                looks_messy_categorical = True
                messy_categorical_columns.append(col_name)

        col_entry: dict[str, Any] = {
            "name": col_name,
            "inferred_type": col_type,
            "null_count": null_cnt,
            "null_pct": null_pct,
            "distinct_count": distinct_cnt,
            "min": min_v,
            "max": max_v,
            "quantiles": quantiles,
            "looks_messy_categorical": looks_messy_categorical,
            "is_pii": bool(pii_type),
            "pii_type": pii_type,
        }

        if not schema_only:
            col_entry["sample_values"] = (
                ["[REDACTED_PII]"] if pii_type else raw_samples_list[:5]
            )

        columns_profile.append(col_entry)

    pii_col_set = set(pii_columns)
    result: dict[str, Any] = {
        "file_path": str(path.resolve()),
        "file_name": path.name,
        "format": fmt,
        "size_bytes": path.stat().st_size,
        "row_count": row_count,
        "total_nulls": total_nulls,
        "estimated_duplicate_rows": estimated_duplicate_rows,
        "all_null_rows": all_null_rows,
        "columns": columns_profile,
        "messy_categorical_columns": messy_categorical_columns,
        "pii_columns": pii_columns,
    }

    if not schema_only:
        raw_samples = con.execute(f"SELECT * FROM {view_name} LIMIT 5").fetchall()
        col_names = [c[0] for c in col_defs]
        result["sample_rows"] = [
            {
                col_names[idx]: (
                    "[REDACTED_PII]"
                    if col_names[idx] in pii_col_set and row[idx] is not None
                    else _json_safe(row[idx])
                )
                for idx in range(len(col_names))
            }
            for row in raw_samples
        ]

    return result


def detect_candidate_join_keys(
    con: duckdb.DuckDBPyConnection,
    profiles: list[dict[str, Any]],
    view_names: list[str],
) -> list[dict[str, Any]]:
    candidates: list[dict[str, Any]] = []
    if len(profiles) < 2:
        return candidates

    for i in range(len(profiles)):
        for j in range(i + 1, len(profiles)):
            p_left = profiles[i]
            p_right = profiles[j]
            v_left = view_names[i]
            v_right = view_names[j]

            for c_left in p_left["columns"]:
                n_left = _normalize_col_key(c_left["name"])
                for c_right in p_right["columns"]:
                    n_right = _normalize_col_key(c_right["name"])
                    name_match = (
                        n_left == n_right
                        or (n_left.endswith("_id") and n_right == "id")
                        or (n_right.endswith("_id") and n_left == "id")
                        or (n_left.endswith("id") and n_right.endswith("id") and (n_left in n_right or n_right in n_left))
                    )
                    if not name_match:
                        continue
                    if c_left["distinct_count"] == 0 or c_right["distinct_count"] == 0:
                        continue

                    ql = _quote_ident(c_left["name"])
                    qr = _quote_ident(c_right["name"])
                    overlap_row = con.execute(
                        f"""
                        WITH l AS (
                            SELECT DISTINCT LOWER(TRIM(CAST({ql} AS VARCHAR))) AS k
                            FROM {v_left} WHERE {ql} IS NOT NULL
                        ),
                        r AS (
                            SELECT DISTINCT LOWER(TRIM(CAST({qr} AS VARCHAR))) AS k
                            FROM {v_right} WHERE {qr} IS NOT NULL
                        )
                        SELECT
                            (SELECT COUNT(*) FROM l INNER JOIN r ON l.k = r.k) AS overlap_cnt,
                            (SELECT COUNT(*) FROM l) AS l_cnt,
                            (SELECT COUNT(*) FROM r) AS r_cnt
                        """
                    ).fetchone()
                    overlap_cnt = int(overlap_row[0] or 0)
                    denom = max(1, min(int(overlap_row[1] or 0), int(overlap_row[2] or 0)))
                    ratio = round(overlap_cnt / denom, 3)

                    if ratio >= 0.25 or n_left == n_right:
                        candidates.append(
                            {
                                "left_file": p_left["file_name"],
                                "left_column": c_left["name"],
                                "left_type": c_left["inferred_type"],
                                "right_file": p_right["file_name"],
                                "right_column": c_right["name"],
                                "right_type": c_right["inferred_type"],
                                "overlap_ratio": ratio,
                                "type_mismatch": c_left["inferred_type"] != c_right["inferred_type"],
                            }
                        )

    candidates.sort(key=lambda c: c["overlap_ratio"], reverse=True)
    return candidates[:15]


def extract_unique_values(file_path: Path, columns: list[str], limit: int) -> dict[str, list[str]]:
    fmt = _detect_format(file_path)
    p = str(file_path.resolve())
    if fmt == "parquet":
        lf = pl.scan_parquet(p)
    elif fmt == "json":
        try:
            lf = pl.read_json(p).lazy()
        except Exception:
            lf = pl.scan_ndjson(p)
    elif fmt == "xlsx":
        lf = pl.read_excel(p, engine="openpyxl").lazy()
    else:
        lf = pl.scan_csv(p, infer_schema_length=0, ignore_errors=True, encoding="utf8-lossy")

    available = set(lf.collect_schema().names())
    output: dict[str, list[str]] = {}
    for col in columns:
        if col not in available:
            continue
        uniq_df = (
            lf.select(pl.col(col).cast(pl.String))
            .drop_nulls()
            .unique()
            .sort(col)
            .head(limit)
            .collect()
        )
        output[col] = [str(v) for v in uniq_df[col].to_list()]
    return output


def main() -> int:
    parser = argparse.ArgumentParser(description="Prism DuckDB out-of-core dataset profiler")
    parser.add_argument("--files", nargs="*", help="Read-only raw file paths to profile")
    parser.add_argument("--schema-only", action="store_true", help="Omit sample rows/values for privacy")
    parser.add_argument("--out", help="Optional path to write JSON profile")
    parser.add_argument("--extract-uniques", action="store_true", help="Extract unique values via Polars")
    parser.add_argument("--file", help="File path for --extract-uniques")
    parser.add_argument("--columns", help="Comma-separated columns for --extract-uniques")
    parser.add_argument("--limit", type=int, default=200, help="Max unique values per column")
    args = parser.parse_args()

    if args.extract_uniques:
        if not args.file or not args.columns:
            print(json.dumps({"error": "--file and --columns are required for --extract-uniques"}))
            return 2
        cols = [c.strip() for c in args.columns.split(",") if c.strip()]
        uniques = extract_unique_values(Path(args.file), cols, args.limit)
        print(json.dumps(uniques, ensure_ascii=False))
        return 0

    if not args.files:
        print(json.dumps({"error": "No input files supplied"}))
        return 2

    con = duckdb.connect(":memory:")
    try:
        profiles: list[dict[str, Any]] = []
        view_names: list[str] = []
        for idx, raw_file in enumerate(args.files):
            path = Path(raw_file)
            if not path.exists():
                raise FileNotFoundError(f"Raw input file not found: {path}")
            vname = f"raw_file_{idx}"
            view_names.append(vname)
            profiles.append(profile_single_file(con, path, vname, args.schema_only))

        join_keys = detect_candidate_join_keys(con, profiles, view_names)
        payload = {
            "privacy_mode_schema_only": bool(args.schema_only),
            "file_count": len(profiles),
            "files": profiles,
            "candidate_join_keys": join_keys,
        }
    finally:
        con.close()

    serialized = json.dumps(payload, indent=2, ensure_ascii=False)
    if args.out:
        Path(args.out).write_text(serialized, encoding="utf-8")
    print(serialized)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(json.dumps({"error": str(exc)}), file=sys.stderr)
        sys.exit(1)
