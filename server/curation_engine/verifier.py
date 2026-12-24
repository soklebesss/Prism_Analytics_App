"""Independent hardcoded post-execution verification gate & Parquet row exporter.

Runs strictly OUTSIDE the LLM and outside the generated Polars script, comparing
immutable raw inputs against curated outputs via DuckDB.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import duckdb
import polars as pl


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
    return str(val)


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _quote_ident(name: str) -> str:
    return '"' + name.replace('"', '""') + '"'


def _quote_lit(val: str) -> str:
    return "'" + val.replace("'", "''") + "'"


def _is_numeric_type(dtype: str) -> bool:
    upper = dtype.upper()
    return any(
        tok in upper
        for tok in ("INT", "DOUBLE", "FLOAT", "DECIMAL", "NUMERIC", "REAL", "HUGEINT", "BIGINT")
    )


def _register_output(con: duckdb.DuckDBPyConnection, path: Path, view_name: str) -> None:
    p_str = _quote_lit(str(path.resolve()))
    ext = path.suffix.lower()
    if ext == ".parquet":
        con.execute(f"CREATE OR REPLACE VIEW {view_name} AS SELECT * FROM read_parquet({p_str})")
    elif ext == ".csv":
        con.execute(f"CREATE OR REPLACE VIEW {view_name} AS SELECT * FROM read_csv_auto({p_str})")
    else:
        raise ValueError(f"Unsupported curated output format: {path.name}")


def _register_raw(con: duckdb.DuckDBPyConnection, path: Path, view_name: str) -> None:
    p_str = _quote_lit(str(path.resolve()))
    ext = path.suffix.lower()
    if ext == ".parquet":
        con.execute(f"CREATE OR REPLACE VIEW {view_name} AS SELECT * FROM read_parquet({p_str})")
    elif ext in (".json", ".ndjson", ".jsonl"):
        con.execute(f"CREATE OR REPLACE VIEW {view_name} AS SELECT * FROM read_json_auto({p_str})")
    elif ext == ".xlsx":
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


def verify_curation_outputs(
    raw_manifest: list[dict[str, str]],
    curated_dir: Path,
    profile: dict[str, Any],
    max_row_drop_pct: float,
    script_warnings: list[str] | None = None,
) -> dict[str, Any]:
    warnings: list[str] = list(script_warnings or [])

    # 1. Verify raw file immutability via SHA-256
    for entry in raw_manifest:
        raw_path = Path(entry["path"])
        expected_hash = entry["sha256"]
        if not raw_path.exists():
            return {
                "passed": False,
                "status": "failed",
                "error": f"Immutability violation: raw input missing ({raw_path.name}).",
                "warnings": warnings,
            }
        actual_hash = _sha256_file(raw_path)
        if actual_hash != expected_hash:
            return {
                "passed": False,
                "status": "failed",
                "error": f"Immutability violation: raw input '{raw_path.name}' was modified!",
                "warnings": warnings,
            }

    # 2. Verify curated output files exist and are non-zero bytes
    curated_files = sorted(
        [
            p
            for p in curated_dir.rglob("*")
            if p.is_file() and p.suffix.lower() in (".parquet", ".csv")
        ],
        key=lambda p: (0 if p.suffix.lower() == ".parquet" else 1, p.name),
    )

    if not curated_files:
        return {
            "passed": False,
            "status": "failed",
            "error": "Verification failed: no curated .parquet or .csv output file was produced.",
            "warnings": warnings,
        }

    for out_file in curated_files:
        if out_file.stat().st_size == 0:
            return {
                "passed": False,
                "status": "failed",
                "error": f"Verification failed: curated output '{out_file.name}' is 0 bytes.",
                "warnings": warnings,
            }

    # Select primary curated output (largest curated output file, preferring .parquet)
    primary_output = max(curated_files, key=lambda p: p.stat().st_size)

    raw_files_profiles: list[dict[str, Any]] = profile.get("files", [])
    if not raw_files_profiles:
        return {
            "passed": False,
            "status": "failed",
            "error": "Missing raw profile metadata for verification.",
            "warnings": warnings,
        }

    # Primary raw baseline: for single-file use that file; for multi-file use the largest (fact) file
    primary_raw_profile = max(raw_files_profiles, key=lambda f: int(f.get("row_count", 0)))
    raw_rows = int(primary_raw_profile.get("row_count", 0))
    justified_drops = int(primary_raw_profile.get("estimated_duplicate_rows", 0)) + int(
        primary_raw_profile.get("all_null_rows", 0)
    )

    con = duckdb.connect(":memory:")
    try:
        _register_output(con, primary_output, "curated_main")
        clean_rows = int(con.execute("SELECT COUNT(*) FROM curated_main").fetchone()[0])

        curated_desc = con.execute("DESCRIBE SELECT * FROM curated_main").fetchall()
        curated_cols: dict[str, str] = {str(r[0]): str(r[1]) for r in curated_desc}

        # Total nulls in curated output
        clean_nulls = 0
        for cname in curated_cols:
            qc = _quote_ident(cname)
            n = int(con.execute(f"SELECT COUNT(*) - COUNT({qc}) FROM curated_main").fetchone()[0] or 0)
            clean_nulls += n

        # Raw column map across all input files (primary takes precedence)
        raw_col_types: dict[str, str] = {}
        for rf in raw_files_profiles:
            for c in rf.get("columns", []):
                raw_col_types.setdefault(c["name"].strip().lower(), c["inferred_type"])
        for c in primary_raw_profile.get("columns", []):
            raw_col_types[c["name"].strip().lower()] = c["inferred_type"]

        # Schema diff & type casts count
        schema_diff: list[dict[str, Any]] = []
        type_casts = 0
        seen_clean_keys: set[str] = set()
        for clean_name, clean_type in curated_cols.items():
            key = clean_name.strip().lower()
            seen_clean_keys.add(key)
            raw_type = raw_col_types.get(key)
            if raw_type and raw_type.upper() != clean_type.upper():
                type_casts += 1
            schema_diff.append(
                {
                    "column": clean_name,
                    "raw_type": raw_type,
                    "clean_type": clean_type,
                }
            )

        # Numeric control totals on shared numeric columns between primary raw and curated
        control_totals: list[dict[str, Any]] = []
        primary_raw_path = Path(primary_raw_profile["file_path"])
        if primary_raw_path.exists():
            _register_raw(con, primary_raw_path, "raw_primary")
            raw_desc = con.execute("DESCRIBE SELECT * FROM raw_primary").fetchall()
            raw_name_map = {str(r[0]).strip().lower(): (str(r[0]), str(r[1])) for r in raw_desc}

            for clean_name, clean_type in curated_cols.items():
                if not _is_numeric_type(clean_type):
                    continue
                clean_sum_row = con.execute(
                    f"SELECT SUM({_quote_ident(clean_name)}) FROM curated_main"
                ).fetchone()
                clean_sum = _json_safe(clean_sum_row[0])

                raw_match = raw_name_map.get(clean_name.strip().lower())
                raw_sum: Any = None
                delta_pct: float | None = None
                if raw_match and _is_numeric_type(raw_match[1]):
                    raw_sum_row = con.execute(
                        f"SELECT SUM({_quote_ident(raw_match[0])}) FROM raw_primary"
                    ).fetchone()
                    raw_sum = _json_safe(raw_sum_row[0])
                    if isinstance(raw_sum, (int, float)) and isinstance(clean_sum, (int, float)):
                        if raw_sum != 0:
                            delta_pct = round(((clean_sum - raw_sum) / abs(raw_sum)) * 100.0, 2)
                        else:
                            delta_pct = 0.0 if clean_sum == 0 else None

                control_totals.append(
                    {
                        "column": clean_name,
                        "raw_sum": raw_sum,
                        "clean_sum": clean_sum,
                        "delta_pct": delta_pct,
                    }
                )
    finally:
        con.close()

    # 3. Hardcoded Row-Retention Verification Gate
    rows_removed = max(0, raw_rows - clean_rows)
    row_drop_pct = round((rows_removed / raw_rows) * 100.0, 2) if raw_rows > 0 else 0.0
    unexplained_drops = max(0, rows_removed - justified_drops)
    unexplained_drop_pct = (
        round((unexplained_drops / raw_rows) * 100.0, 2) if raw_rows > 0 else 0.0
    )

    raw_total_nulls = sum(int(f.get("total_nulls", 0)) for f in raw_files_profiles)
    nulls_fixed = max(0, raw_total_nulls - clean_nulls)

    passed = True
    status = "success"
    error_msg: str | None = None

    if clean_rows == 0:
        passed = False
        status = "failed"
        error_msg = "Row-retention gate failed: curated output contains 0 rows."
        warnings.append(error_msg)
    elif unexplained_drop_pct > max_row_drop_pct:
        passed = False
        status = "failed"
        error_msg = (
            f"Row-retention gate failed: {rows_removed} of {raw_rows} rows dropped "
            f"({row_drop_pct:.1f}% total, {unexplained_drop_pct:.1f}% unexplained), "
            f"exceeding max allowed silent drop threshold of {max_row_drop_pct:.1f}%."
        )
        warnings.append(error_msg)
    elif row_drop_pct > max_row_drop_pct:
        status = "warning"
        warnings.append(
            f"{rows_removed} rows removed ({row_drop_pct:.1f}%), justified by "
            f"{justified_drops} duplicate/all-null raw rows detected during profiling."
        )
    elif warnings:
        status = "warning"

    return {
        "passed": passed,
        "status": status,
        "error": error_msg,
        "primary_output_path": str(primary_output.resolve()),
        "output_files": [
            f"curated/{p.relative_to(curated_dir).as_posix()}" for p in curated_files
        ],
        "metrics": {
            "raw_rows": raw_rows,
            "clean_rows": clean_rows,
            "rows_removed": rows_removed,
            "nulls_fixed": nulls_fixed,
            "type_casts": type_casts,
        },
        "warnings": warnings,
        "schema_diff": schema_diff,
        "control_totals": control_totals,
    }


def export_curated_rows(file_path: Path, limit: int) -> dict[str, Any]:
    ext = file_path.suffix.lower()
    if ext == ".parquet":
        df = pl.scan_parquet(str(file_path.resolve())).head(limit).collect()
    elif ext == ".csv":
        df = pl.scan_csv(str(file_path.resolve())).head(limit).collect()
    else:
        raise ValueError(f"Cannot export rows from unsupported format: {file_path.name}")

    rows = [
        {k: _json_safe(v) for k, v in rec.items()}
        for rec in df.to_dicts()
    ]
    return {"row_count": len(rows), "columns": df.columns, "rows": rows}


def main() -> int:
    parser = argparse.ArgumentParser(description="Prism independent DuckDB verification gate")
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--raw-manifest", help="Path to raw_manifest.json")
    parser.add_argument("--curated-dir", help="Path to curated output directory")
    parser.add_argument("--profile", help="Path to profile.json")
    parser.add_argument("--max-row-drop-pct", type=float, default=20.0)
    parser.add_argument("--warnings-path", help="Optional script_warnings.json path")

    parser.add_argument("--export-rows", action="store_true")
    parser.add_argument("--file", help="Curated output file to export")
    parser.add_argument("--limit", type=int, default=200000)
    args = parser.parse_args()

    if args.export_rows:
        if not args.file:
            print(json.dumps({"error": "--file is required for --export-rows"}))
            return 2
        exported = export_curated_rows(Path(args.file), args.limit)
        print(json.dumps(exported, ensure_ascii=False))
        return 0

    if args.verify:
        manifest = json.loads(Path(args.raw_manifest).read_text(encoding="utf-8"))
        profile = json.loads(Path(args.profile).read_text(encoding="utf-8"))
        script_warnings: list[str] = []
        if args.warnings_path and Path(args.warnings_path).exists():
            script_warnings = json.loads(Path(args.warnings_path).read_text(encoding="utf-8"))

        res = verify_curation_outputs(
            raw_manifest=manifest,
            curated_dir=Path(args.curated_dir),
            profile=profile,
            max_row_drop_pct=args.max_row_drop_pct,
            script_warnings=script_warnings,
        )
        print(json.dumps(res, indent=2, ensure_ascii=False))
        return 0 if res["passed"] else 1

    print(json.dumps({"error": "Specify --verify or --export-rows"}))
    return 2


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(json.dumps({"passed": False, "status": "failed", "error": str(exc)}), file=sys.stderr)
        sys.exit(1)
