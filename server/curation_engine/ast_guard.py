"""Static Python AST security gate for LLM-generated curation scripts.

Strictly allowlists safe data-processing imports and rejects unsafe system,
filesystem, network, dynamic-execution, and dunder-escape patterns BEFORE any
script is executed. Also verifies that a Pandera DataFrameSchema validation is present.
"""

from __future__ import annotations

import ast
import json
import sys
from pathlib import Path

ALLOWED_ROOT_IMPORTS = {
    "polars",
    "pandera",
    "re",
    "json",
    "math",
    "datetime",
    "decimal",
    "pathlib",
    "typing",
    "collections",
    "functools",
    "itertools",
    "unicodedata",
    "statistics",
    "numbers",
    "string",
    "dataclasses",
    "enum",
    "warnings",
}

FORBIDDEN_CALL_NAMES = {
    "eval",
    "exec",
    "compile",
    "__import__",
    "open",
    "input",
    "breakpoint",
    "getattr",
    "setattr",
    "delattr",
    "globals",
    "locals",
    "vars",
    "memoryview",
}

FORBIDDEN_ATTRIBUTES = {
    "__subclasses__",
    "__globals__",
    "__builtins__",
    "__class__",
    "__bases__",
    "__mro__",
    "__code__",
    "__import__",
    "__loader__",
    "__spec__",
    "__dict__",
    "__reduce__",
    "__reduce_ex__",
    "system",
    "popen",
    "rmtree",
    "unlink",
    "rmdir",
    "remove",
    "chmod",
    "chown",
    "symlink_to",
    "hardlink_to",
    "write_text",
    "write_bytes",
    "spawn",
    "fork",
    "kill",
}


class AstValidationResult:
    def __init__(self, ok: bool, violations: list[str], has_pandera: bool) -> None:
        self.ok = ok
        self.violations = violations
        self.has_pandera = has_pandera

    def to_dict(self) -> dict[str, object]:
        return {
            "ok": self.ok,
            "violations": self.violations,
            "has_pandera": self.has_pandera,
        }


def validate_script_ast(source_code: str, require_pandera: bool = True) -> AstValidationResult:
    violations: list[str] = []
    if not source_code or not source_code.strip():
        return AstValidationResult(False, ["Generated script is empty."], False)

    try:
        tree = ast.parse(source_code)
    except SyntaxError as exc:
        return AstValidationResult(
            False,
            [f"Python SyntaxError at line {exc.lineno}: {exc.msg}"],
            False,
        )

    imported_pandera = False
    has_pandera_schema = False
    has_validate_call = False

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.split(".")[0]
                if root not in ALLOWED_ROOT_IMPORTS:
                    violations.append(
                        f"Forbidden import '{alias.name}' at line {node.lineno}. "
                        f"Only safe data modules ({', '.join(sorted(ALLOWED_ROOT_IMPORTS))}) are allowed."
                    )
                if root == "pandera":
                    imported_pandera = True

        elif isinstance(node, ast.ImportFrom):
            module = node.module or ""
            root = module.split(".")[0]
            if node.level > 0 or root not in ALLOWED_ROOT_IMPORTS:
                violations.append(
                    f"Forbidden 'from {module} import ...' at line {node.lineno}."
                )
            if root == "pandera":
                imported_pandera = True

        elif isinstance(node, ast.ClassDef):
            for base in node.bases:
                if isinstance(base, ast.Name) and base.id in ("DataFrameModel", "DataFrameSchema"):
                    has_pandera_schema = True
                elif isinstance(base, ast.Attribute) and base.attr in ("DataFrameModel", "DataFrameSchema"):
                    has_pandera_schema = True

        elif isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name):
                if node.func.id in FORBIDDEN_CALL_NAMES:
                    violations.append(
                        f"Forbidden builtin call '{node.func.id}()' at line {node.lineno}."
                    )
                if node.func.id in ("DataFrameSchema", "DataFrameModel"):
                    has_pandera_schema = True
            elif isinstance(node.func, ast.Attribute):
                if node.func.attr in FORBIDDEN_ATTRIBUTES:
                    violations.append(
                        f"Forbidden method/attribute call '.{node.func.attr}()' at line {node.lineno}."
                    )
                if node.func.attr in ("DataFrameSchema", "DataFrameModel"):
                    has_pandera_schema = True
                if node.func.attr == "validate":
                    has_validate_call = True

        elif isinstance(node, ast.Attribute):
            if node.attr in FORBIDDEN_ATTRIBUTES:
                violations.append(
                    f"Forbidden attribute access '.{node.attr}' at line {node.lineno}."
                )

    has_pandera = imported_pandera and has_pandera_schema and has_validate_call
    if require_pandera and not has_pandera:
        violations.append(
            "Script must import pandera.polars, define a DataFrameSchema (or DataFrameModel), "
            "and call .validate(...) on the curated DataFrame before writing output."
        )

    # Deduplicate preserving order
    deduped = list(dict.fromkeys(violations))
    return AstValidationResult(len(deduped) == 0, deduped, has_pandera)


def main() -> int:
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "violations": ["Usage: ast_guard.py <script_path>"]}))
        return 2
    script_path = Path(sys.argv[1])
    code = script_path.read_text(encoding="utf-8")
    res = validate_script_ast(code)
    print(json.dumps(res.to_dict(), indent=2))
    return 0 if res.ok else 1


if __name__ == "__main__":
    sys.exit(main())
