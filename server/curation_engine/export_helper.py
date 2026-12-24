"""Lightweight Parquet conversion helper for Prism Analytics universal export."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import polars as pl


def json_to_parquet(input_json: Path, output_parquet: Path) -> None:
    raw = json.loads(input_json.read_text(encoding="utf-8"))
    rows = raw.get("rows", []) if isinstance(raw, dict) else raw
    columns = raw.get("columns", None) if isinstance(raw, dict) else None

    if not rows:
        schema = {str(c): pl.String for c in (columns or [])}
        df = pl.DataFrame(schema=schema)
    else:
        df = pl.DataFrame(rows, strict=False)

    output_parquet.parent.mkdir(parents=True, exist_ok=True)
    df.write_parquet(output_parquet, compression="zstd")


def parquet_to_csv(input_parquet: Path, output_csv: Path) -> None:
    df = pl.read_parquet(input_parquet)
    output_csv.parent.mkdir(parents=True, exist_ok=True)
    df.write_csv(output_csv)


def main() -> int:
    parser = argparse.ArgumentParser(description="Prism Parquet export/conversion helper")
    parser.add_argument("--mode", required=True, choices=["json-to-parquet", "parquet-to-csv"])
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()

    inp = Path(args.input).resolve()
    out = Path(args.output).resolve()

    if args.mode == "json-to-parquet":
        json_to_parquet(inp, out)
    else:
        parquet_to_csv(inp, out)

    print(json.dumps({"ok": True, "output": str(out)}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
