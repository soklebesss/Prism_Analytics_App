"""Unit tests for the Python DuckDB/Polars/Pandera curation engine."""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

import duckdb
import polars as pl
import pytest

ENGINE_DIR = Path(__file__).resolve().parent.parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

from ast_guard import validate_script_ast
from profiler import detect_candidate_join_keys, extract_unique_values, profile_single_file
from sandbox_runner import run_sandboxed_script
from verifier import verify_curation_outputs


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_profiler_single_file_and_schema_only_privacy_mode(tmp_path: Path) -> None:
    csv_path = tmp_path / "dirty_sales.csv"
    csv_path.write_text(
        "\n".join(
            [
                "order_date,region,amount,status",
                "2025-01-05, North ,\"$1,250.50\",paid",
                "01/15/2025,north,$850.00,PAID",
                "2025-01-05, North ,\"$1,250.50\",paid",
                "2025-02-01,South ,$400.00,pending",
            ]
        ),
        encoding="utf-8",
    )

    con = duckdb.connect(":memory:")
    try:
        full_profile = profile_single_file(con, csv_path, "v_full", schema_only=False)
        assert full_profile["row_count"] == 4
        assert full_profile["estimated_duplicate_rows"] == 1
        assert "sample_rows" in full_profile
        assert len(full_profile["sample_rows"]) == 4
        assert "region" in full_profile["messy_categorical_columns"]
        assert "status" in full_profile["messy_categorical_columns"]

        # Schema-only Privacy Mode MUST omit sample_rows and column sample_values
        private_profile = profile_single_file(con, csv_path, "v_priv", schema_only=True)
        assert "sample_rows" not in private_profile
        for col in private_profile["columns"]:
            assert "sample_values" not in col
    finally:
        con.close()

    uniques = extract_unique_values(csv_path, ["region", "status"], limit=50)
    assert len(uniques["region"]) >= 2
    assert "paid" in uniques["status"]


def test_profiler_detects_multi_file_candidate_join_keys(tmp_path: Path) -> None:
    orders = tmp_path / "orders.csv"
    orders.write_text(
        "order_id,customer_id,revenue\n1,101,500\n2,102,750\n3,103,300\n",
        encoding="utf-8",
    )
    customers = tmp_path / "customers.json"
    customers.write_text(
        json.dumps(
            [
                {"customer_id": "101", "tier": "Enterprise"},
                {"customer_id": "102", "tier": "Pro"},
                {"customer_id": "103", "tier": "Starter"},
            ]
        ),
        encoding="utf-8",
    )

    con = duckdb.connect(":memory:")
    try:
        p1 = profile_single_file(con, orders, "v1", schema_only=False)
        p2 = profile_single_file(con, customers, "v2", schema_only=False)
        joins = detect_candidate_join_keys(con, [p1, p2], ["v1", "v2"])
        assert len(joins) >= 1
        top = joins[0]
        assert top["left_column"] == "customer_id"
        assert top["right_column"] == "customer_id"
        assert top["overlap_ratio"] == 1.0
        assert top["type_mismatch"] is True
    finally:
        con.close()


@pytest.mark.parametrize(
    "bad_code",
    [
        "import os\nos.system('echo hacked')\n",
        "import shutil\nshutil.rmtree('/tmp')\n",
        "import socket\nsocket.create_connection(('example.com', 80))\n",
        "import subprocess\nsubprocess.run(['whoami'])\n",
        "import requests\nrequests.get('https://evil.example')\n",
        "import polars as pl\neval('1+1')\n",
        "import polars as pl\nimport pandera.polars as pa\n().__class__.__bases__[0].__subclasses__()\n",
        # Valid Polars script but missing mandatory Pandera validation:
        "import polars as pl\ndf = pl.DataFrame({'a': [1]})\ndf.write_parquet(OUTPUT_DIR / 'x.parquet')\n",
    ],
)
def test_ast_guard_blocks_unsafe_or_unvalidated_scripts(bad_code: str) -> None:
    res = validate_script_ast(bad_code, require_pandera=True)
    assert res.ok is False
    assert len(res.violations) >= 1


def test_sandbox_and_independent_verifier_gate(tmp_path: Path) -> None:
    raw_dir = tmp_path / "raw"
    work_dir = tmp_path / "work"
    curated_dir = tmp_path / "curated"
    raw_dir.mkdir()
    work_dir.mkdir()
    curated_dir.mkdir()

    raw_csv = raw_dir / "metrics.csv"
    rows = ["id,region,amount"] + [f"{i},North,{100 + i}" for i in range(1, 21)]
    raw_csv.write_text("\n".join(rows), encoding="utf-8")
    raw_hash = _sha256(raw_csv)

    con = duckdb.connect(":memory:")
    try:
        prof = {
            "privacy_mode_schema_only": False,
            "file_count": 1,
            "files": [profile_single_file(con, raw_csv, "v_raw", schema_only=False)],
            "candidate_join_keys": [],
        }
    finally:
        con.close()

    manifest = [{"file_name": raw_csv.name, "path": str(raw_csv), "sha256": raw_hash}]

    # 1. Script that silently drops 50% of valid rows (exceeds 20% threshold)
    drop_script = tmp_path / "drop_half.py"
    drop_script.write_text(
        """
import polars as pl
import pandera.polars as pa

df = pl.scan_csv(RAW_FILES["metrics.csv"]).filter(pl.col("id") <= 10).collect()
schema = pa.DataFrameSchema({
    "id": pa.Column(int, nullable=False),
    "region": pa.Column(str, nullable=False),
    "amount": pa.Column(int, nullable=False),
})
validated = schema.validate(df)
validated.write_parquet(OUTPUT_DIR / "metrics_clean.parquet")
""",
        encoding="utf-8",
    )

    run_res = run_sandboxed_script(
        script_path=drop_script,
        raw_dir=raw_dir,
        output_dir=curated_dir,
        work_dir=work_dir,
        raw_files=[str(raw_csv)],
    )
    assert run_res["ok"] is True

    # Independent DuckDB gate MUST reject the silent 50% row drop
    gate_fail = verify_curation_outputs(
        raw_manifest=manifest,
        curated_dir=curated_dir,
        profile=prof,
        max_row_drop_pct=20.0,
    )
    assert gate_fail["passed"] is False
    assert gate_fail["status"] == "failed"
    assert "Row-retention gate failed" in (gate_fail["error"] or "")

    # 2. Script that keeps all rows passes the gate cleanly
    good_script = tmp_path / "keep_all.py"
    good_script.write_text(
        """
import polars as pl
import pandera.polars as pa

df = pl.scan_csv(RAW_FILES["metrics.csv"]).with_columns(
    pl.col("amount").cast(pl.Float64)
).collect()
schema = pa.DataFrameSchema({
    "id": pa.Column(int, nullable=False),
    "region": pa.Column(str, nullable=False),
    "amount": pa.Column(float, nullable=False),
})
validated = schema.validate(df)
validated.write_parquet(OUTPUT_DIR / "metrics_clean.parquet")
""",
        encoding="utf-8",
    )
    for f in curated_dir.glob("*"):
        f.unlink()

    run_ok = run_sandboxed_script(
        script_path=good_script,
        raw_dir=raw_dir,
        output_dir=curated_dir,
        work_dir=work_dir,
        raw_files=[str(raw_csv)],
    )
    assert run_ok["ok"] is True

    gate_ok = verify_curation_outputs(
        raw_manifest=manifest,
        curated_dir=curated_dir,
        profile=prof,
        max_row_drop_pct=20.0,
    )
    assert gate_ok["passed"] is True
    assert gate_ok["status"] == "success"
    assert gate_ok["metrics"]["raw_rows"] == 20
    assert gate_ok["metrics"]["clean_rows"] == 20
    assert gate_ok["metrics"]["type_casts"] >= 1
    assert _sha256(raw_csv) == raw_hash


def test_excel_xlsx_profiling_and_dataframe_model_and_empty_output_guard(tmp_path: Path) -> None:
    import openpyxl

    raw_dir = tmp_path / "raw"
    work_dir = tmp_path / "work"
    curated_dir = tmp_path / "curated"
    raw_dir.mkdir()
    work_dir.mkdir()
    curated_dir.mkdir()

    xlsx_path = raw_dir / "budget.xlsx"
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(["dept", "spend"])
    ws.append(["Engineering", 12000])
    ws.append(["Marketing", 8500])
    wb.save(xlsx_path)

    # 1. Profiler reads .xlsx cleanly via openpyxl without fastexcel
    con = duckdb.connect(":memory:")
    try:
        prof = profile_single_file(con, xlsx_path, "v_xlsx", schema_only=False)
        assert prof["row_count"] == 2
        assert prof["format"] == "xlsx"
    finally:
        con.close()

    # 2. Pandera DataFrameModel class syntax passes ast_guard AND sandbox read_excel defaults engine="openpyxl"
    model_script = tmp_path / "excel_clean.py"
    model_script.write_text(
        """
import polars as pl
import pandera.polars as pa

class BudgetSchema(pa.DataFrameModel):
    dept: str
    spend: int

df = pl.read_excel(RAW_FILES["budget.xlsx"])
validated = BudgetSchema.validate(df)
validated.write_parquet(OUTPUT_DIR / "budget_clean.parquet")
""",
        encoding="utf-8",
    )
    ast_res = validate_script_ast(model_script.read_text(encoding="utf-8"), require_pandera=True)
    assert ast_res.ok is True

    run_res = run_sandboxed_script(
        script_path=model_script,
        raw_dir=raw_dir,
        output_dir=curated_dir,
        work_dir=work_dir,
        raw_files=[str(xlsx_path)],
    )
    assert run_res["ok"] is True

    # 3. Script exiting 0 without writing to OUTPUT_DIR fails sandbox with stage='no_output'
    for f in curated_dir.glob("*"):
        f.unlink()
    no_out_script = tmp_path / "no_out.py"
    no_out_script.write_text(
        """
import polars as pl
import pandera.polars as pa

df = pl.read_excel(RAW_FILES["budget.xlsx"])
schema = pa.DataFrameSchema({"dept": pa.Column(str), "spend": pa.Column(int)})
_ = schema.validate(df)
""",
        encoding="utf-8",
    )
    no_out_res = run_sandboxed_script(
        script_path=no_out_script,
        raw_dir=raw_dir,
        output_dir=curated_dir,
        work_dir=work_dir,
        raw_files=[str(xlsx_path)],
    )
    assert no_out_res["ok"] is False
    assert no_out_res["stage"] == "no_output"

    # 4. Polars native Rust write_parquet outside OUTPUT_DIR (e.g. into work_dir or raw_dir) is blocked
    escape_script = tmp_path / "escape_polars_write.py"
    escape_script.write_text(
        """
import polars as pl
import pandera.polars as pa

df = pl.read_excel(RAW_FILES["budget.xlsx"])
schema = pa.DataFrameSchema({"dept": pa.Column(str), "spend": pa.Column(int)})
validated = schema.validate(df)
validated.write_parquet("escaped_relative.parquet")
""",
        encoding="utf-8",
    )
    escape_res = run_sandboxed_script(
        script_path=escape_script,
        raw_dir=raw_dir,
        output_dir=curated_dir,
        work_dir=work_dir,
        raw_files=[str(xlsx_path)],
    )
    assert escape_res["ok"] is False
    assert "Write outside job OUTPUT_DIR blocked" in escape_res["stderr"]
    assert not (work_dir / "escaped_relative.parquet").exists()

    # 5. Non-UTF-8 (Latin-1 / Windows-1252) CSV profiles cleanly and extracts unique values safely
    latin_csv = raw_dir / "eu_sales.csv"
    latin_csv.write_bytes(
        "city,currency,amount\nMünchen,€100,100\nCafé,£250,250\n".encode("cp1252")
    )
    con2 = duckdb.connect(":memory:")
    try:
        prof_latin = profile_single_file(con2, latin_csv, "v_latin", schema_only=False)
        assert prof_latin["row_count"] == 2
    finally:
        con2.close()
    uniques_latin = extract_unique_values(latin_csv, ["city"], limit=50)
    assert "city" in uniques_latin and len(uniques_latin["city"]) == 2


def test_export_helper_roundtrip_and_sandbox_memory_limit(tmp_path: Path) -> None:
    from export_helper import json_to_parquet, parquet_to_csv

    in_json = tmp_path / "data.json"
    out_pq = tmp_path / "data.parquet"
    out_csv = tmp_path / "data.csv"

    in_json.write_text(
        json.dumps(
            {
                "columns": ["region", "revenue"],
                "rows": [
                    {"region": "North", "revenue": 120.5},
                    {"region": "South", "revenue": 340.0},
                ],
            }
        ),
        encoding="utf-8",
    )

    json_to_parquet(in_json, out_pq)
    assert out_pq.exists()
    assert out_pq.read_bytes()[:4] == b"PAR1"

    parquet_to_csv(out_pq, out_csv)
    csv_text = out_csv.read_text(encoding="utf-8")
    assert "region,revenue" in csv_text
    assert "South,340.0" in csv_text

    # Sandbox memory watchdog kills a script allocating way beyond a low ceiling (64 MB)
    raw_dir = tmp_path / "raw"
    work_dir = tmp_path / "work"
    curated_dir = tmp_path / "curated"
    raw_dir.mkdir()
    work_dir.mkdir()
    curated_dir.mkdir()
    dummy_csv = raw_dir / "d.csv"
    dummy_csv.write_text("a\n1\n", encoding="utf-8")

    hog_script = tmp_path / "mem_hog.py"
    hog_script.write_text(
        """
import polars as pl
import pandera.polars as pa

# Commit > 260 MB of real RAM pages in steps to trigger the 160 MB watchdog ceiling
chunks = []
for _ in range(28):
    chunks.append(b"x" * (10 * 1024 * 1024))
    _ = sum(c[0] for c in chunks)
df = pl.DataFrame({"a": [len(chunks)]})
schema = pa.DataFrameSchema({"a": pa.Column(int)})
validated = schema.validate(df)
validated.write_parquet(OUTPUT_DIR / "out.parquet")
""",
        encoding="utf-8",
    )
    res = run_sandboxed_script(
        script_path=hog_script,
        raw_dir=raw_dir,
        output_dir=curated_dir,
        work_dir=work_dir,
        raw_files=[str(dummy_csv)],
        timeout_sec=15,
        max_memory_mb=160,
    )
    assert res["ok"] is False
    assert res["stage"] == "memory_limit"


def test_pii_detector_and_profiler_redaction_when_schema_only_false(tmp_path: Path) -> None:
    from pii_detector import detect_pii_type, mask_pii_value

    assert detect_pii_type("contact", ["alice@example.com", "bob@test.org"]) == "email"
    assert detect_pii_type("id_num", ["123-45-6789", "987-65-4321"]) == "ssn"
    assert detect_pii_type("client_ip", ["192.168.1.10"]) == "ip_address"
    assert mask_pii_value("alice@example.com", "email") == "a***@example.com"
    assert mask_pii_value("123-45-6789", "ssn") == "***-**-6789"

    # Even with schema_only=False, profiler.py MUST redact PII sample rows/values so Cloud LLMs never see raw PII
    csv_path = tmp_path / "pii_customers.csv"
    csv_path.write_text(
        "customer_email,ssn,region,revenue\n"
        "alice@secret.io,123-45-6789,North,500\n"
        "bob@secret.io,987-65-4321,South,750\n",
        encoding="utf-8",
    )
    con = duckdb.connect(":memory:")
    try:
        prof = profile_single_file(con, csv_path, "v_pii", schema_only=False)
    finally:
        con.close()

    assert "customer_email" in prof["pii_columns"]
    assert "ssn" in prof["pii_columns"]
    dumped = json.dumps(prof)
    assert "alice@secret.io" not in dumped
    assert "123-45-6789" not in dumped
    assert prof["sample_rows"][0]["customer_email"] == "[REDACTED_PII]"
    assert prof["sample_rows"][0]["region"] == "North"


