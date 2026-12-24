"""Sandboxed subprocess executor for LLM-generated Polars + Pandera curation scripts.

Enforces two independent defense layers:
1. Static AST gate (ast_guard.py) before starting execution.
2. Isolated child subprocess with stripped environment (zero API keys),
   disabled network sockets, write-path enforcement restricted strictly to OUTPUT_DIR,
   and strict wall-clock timeout.
"""

from __future__ import annotations

import argparse
import builtins
import ctypes
import json
import os
import socket
import subprocess
import sys
import threading
import time
import traceback
from pathlib import Path
from typing import Any

from ast_guard import validate_script_ast


def _get_process_rss_bytes(pid: int) -> int | None:
    """Cross-platform child process RSS/committed memory inspection (Windows ctypes + Linux /proc)."""
    if pid <= 0:
        return None
    if os.name == "nt":
        try:
            PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
            PROCESS_VM_READ = 0x0010

            class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
                _fields_ = [
                    ("cb", ctypes.c_ulong),
                    ("PageFaultCount", ctypes.c_ulong),
                    ("PeakWorkingSetSize", ctypes.c_size_t),
                    ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t),
                    ("PeakPagefileUsage", ctypes.c_size_t),
                ]

            k32 = ctypes.WinDLL("kernel32", use_last_error=True)
            psapi = ctypes.WinDLL("psapi", use_last_error=True)

            open_proc = k32.OpenProcess
            open_proc.argtypes = [ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]
            open_proc.restype = ctypes.c_void_p

            close_handle = k32.CloseHandle
            close_handle.argtypes = [ctypes.c_void_p]
            close_handle.restype = ctypes.c_int

            get_mem = psapi.GetProcessMemoryInfo
            get_mem.argtypes = [
                ctypes.c_void_p,
                ctypes.POINTER(PROCESS_MEMORY_COUNTERS),
                ctypes.c_ulong,
            ]
            get_mem.restype = ctypes.c_int

            handle = open_proc(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, 0, pid)
            if not handle:
                return None
            try:
                counters = PROCESS_MEMORY_COUNTERS()
                counters.cb = ctypes.sizeof(counters)
                if get_mem(handle, ctypes.byref(counters), counters.cb):
                    return int(max(counters.WorkingSetSize, counters.PagefileUsage))
            finally:
                close_handle(handle)
        except Exception:
            return None
        return None

    status_path = Path(f"/proc/{pid}/status")
    if status_path.exists():
        try:
            for line in status_path.read_text(encoding="utf-8", errors="ignore").splitlines():
                if line.startswith("VmRSS:"):
                    parts = line.split()
                    if len(parts) >= 2:
                        return int(parts[1]) * 1024
        except Exception:
            return None
    return None


def _apply_posix_memory_limit(max_memory_mb: int) -> None:
    if os.name == "nt" or max_memory_mb <= 0:
        return
    try:
        import resource  # type: ignore[import-not-found]

        limit_bytes = max_memory_mb * 1024 * 1024
        if hasattr(resource, "RLIMIT_DATA"):
            resource.setrlimit(resource.RLIMIT_DATA, (limit_bytes, limit_bytes))
    except Exception:
        pass


def _is_within(child: Path, parent: Path) -> bool:
    try:
        child.resolve().relative_to(parent.resolve())
        return True
    except ValueError:
        return False


def _kill_pid(pid: int) -> None:
    if pid <= 0:
        return
    if os.name == "nt":
        try:
            PROCESS_TERMINATE = 0x0001
            k32 = ctypes.WinDLL("kernel32", use_last_error=True)
            open_proc = k32.OpenProcess
            open_proc.argtypes = [ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]
            open_proc.restype = ctypes.c_void_p
            term_proc = k32.TerminateProcess
            term_proc.argtypes = [ctypes.c_void_p, ctypes.c_uint]
            term_proc.restype = ctypes.c_int
            close_handle = k32.CloseHandle
            close_handle.argtypes = [ctypes.c_void_p]
            close_handle.restype = ctypes.c_int

            h = open_proc(PROCESS_TERMINATE, 0, pid)
            if h:
                try:
                    term_proc(h, 137)
                finally:
                    close_handle(h)
        except Exception:
            pass
    else:
        try:
            os.kill(pid, 9)
        except Exception:
            pass


def _run_inner_sandbox() -> int:
    pid_file_str = os.environ.get("PRISM_PID_FILE", "").strip()
    if pid_file_str:
        try:
            Path(pid_file_str).write_text(str(os.getpid()), encoding="utf-8")
        except Exception:
            pass

    script_path = Path(os.environ["PRISM_SCRIPT_PATH"]).resolve()
    raw_dir = Path(os.environ["PRISM_RAW_DIR"]).resolve()
    output_dir = Path(os.environ["PRISM_OUTPUT_DIR"]).resolve()
    warnings_out = Path(os.environ["PRISM_WARNINGS_PATH"]).resolve()
    raw_files_list: list[str] = json.loads(os.environ["PRISM_RAW_FILES_JSON"])
    mappings_path_str = os.environ.get("PRISM_MAPPINGS_PATH", "").strip()

    value_mappings: dict[str, dict[str, str]] = {}
    if mappings_path_str:
        mp = Path(mappings_path_str)
        if mp.exists():
            value_mappings = json.loads(mp.read_text(encoding="utf-8"))

    code = script_path.read_text(encoding="utf-8")
    output_dir.mkdir(parents=True, exist_ok=True)
    recorded_warnings: list[str] = []

    def record_warning(msg: str) -> None:
        text = str(msg).strip()
        if text and text not in recorded_warnings:
            recorded_warnings.append(text)

    # Layer 2A: Disable all network sockets inside sandbox
    def _blocked_network(*_args: Any, **_kwargs: Any) -> None:
        raise PermissionError("Network access is strictly disabled inside the curation sandbox.")

    socket.socket = _blocked_network  # type: ignore[assignment]
    socket.create_connection = _blocked_network  # type: ignore[assignment]
    if hasattr(socket, "create_server"):
        socket.create_server = _blocked_network  # type: ignore[assignment]

    def _assert_output_write_allowed(file_arg: Any) -> None:
        if isinstance(file_arg, (str, bytes, os.PathLike)):
            target = Path(os.fsdecode(file_arg)).resolve()
            if _is_within(target, raw_dir):
                raise PermissionError(f"Write to immutable raw input directory blocked: {target}")
            if not _is_within(target, output_dir):
                raise PermissionError(f"Write outside job OUTPUT_DIR blocked: {target}")

    # Layer 2B: Restrict Python open() writes strictly to OUTPUT_DIR (never RAW_DIR or outside)
    real_open = builtins.open

    def _guarded_open(file: Any, mode: str = "r", *args: Any, **kwargs: Any) -> Any:
        is_write = any(flag in mode for flag in ("w", "a", "x", "+"))
        if is_write:
            _assert_output_write_allowed(file)
        return real_open(file, mode, *args, **kwargs)

    builtins.open = _guarded_open  # type: ignore[assignment]

    # Layer 2C: Default polars.read_excel to engine="openpyxl" AND guard Polars native Rust writers
    # (Polars Rust writers bypass Python builtins.open, so guard their target paths strictly to OUTPUT_DIR)
    try:
        import polars as _pl

        _orig_read_excel = _pl.read_excel

        def _safe_read_excel(*args: Any, **kwargs: Any) -> Any:
            kwargs.setdefault("engine", "openpyxl")
            return _orig_read_excel(*args, **kwargs)

        _pl.read_excel = _safe_read_excel  # type: ignore[assignment]

        def _wrap_polars_writer(cls: Any, method_name: str, kw_names: tuple[str, ...]) -> None:
            orig = getattr(cls, method_name, None)
            if not callable(orig):
                return

            def _guarded_writer(self: Any, *args: Any, **kwargs: Any) -> Any:
                dest = args[0] if len(args) > 0 else None
                if dest is None:
                    for kw in kw_names:
                        if kw in kwargs:
                            dest = kwargs[kw]
                            break
                if dest is not None:
                    _assert_output_write_allowed(dest)
                return orig(self, *args, **kwargs)

            setattr(cls, method_name, _guarded_writer)

        for _m in ("write_parquet", "write_csv", "write_json", "write_ndjson", "write_ipc"):
            _wrap_polars_writer(_pl.DataFrame, _m, ("file", "path"))
        for _m in ("sink_parquet", "sink_csv", "sink_ndjson", "sink_ipc"):
            _wrap_polars_writer(_pl.LazyFrame, _m, ("path", "file"))
    except Exception:
        pass

    # Prepare clean execution namespace
    class _RawFilesMapping(dict):
        """Supports exact filename lookup, integer index lookup, and single-file recipe replay fallback."""
        def __getitem__(self, key: Any) -> Path:
            if isinstance(key, int):
                return list(self.values())[key]
            if super().__contains__(key):
                return super().__getitem__(key)
            if len(self) == 1:
                return next(iter(self.values()))
            raise KeyError(key)

    raw_files_map = _RawFilesMapping({Path(p).name: Path(p).resolve() for p in raw_files_list})
    raw_file_paths: list[Path] = [Path(p).resolve() for p in raw_files_list]

    exec_globals: dict[str, Any] = {
        "__name__": "__main__",
        "__builtins__": builtins.__dict__,
        "RAW_INPUT_DIR": raw_dir,
        "RAW_FILES": raw_files_map,
        "RAW_FILE_LIST": raw_file_paths,
        "OUTPUT_DIR": output_dir,
        "VALUE_MAPPINGS": value_mappings,
        "record_warning": record_warning,
    }

    try:
        compiled = compile(code, str(script_path), "exec")
        exec(compiled, exec_globals, exec_globals)
    except Exception:
        tb = traceback.format_exc(limit=8)
        sys.stderr.write(tb[-3500:])
        return 1
    finally:
        # Persist any script warnings using real_open into work/script_warnings.json
        with real_open(warnings_out, "w", encoding="utf-8") as fh:
            json.dump(recorded_warnings, fh, indent=2, ensure_ascii=False)

    return 0


def run_sandboxed_script(
    script_path: Path,
    raw_dir: Path,
    output_dir: Path,
    work_dir: Path,
    raw_files: list[str],
    mappings_path: Path | None = None,
    timeout_sec: int = 60,
    require_pandera: bool = True,
    max_memory_mb: int = 1024,
) -> dict[str, Any]:
    code = script_path.read_text(encoding="utf-8")
    ast_res = validate_script_ast(code, require_pandera=require_pandera)
    if not ast_res.ok:
        return {
            "ok": False,
            "stage": "ast_guard",
            "exit_code": 2,
            "violations": ast_res.violations,
            "stderr": "AST Security Gate rejected script:\n- " + "\n- ".join(ast_res.violations),
            "stdout": "",
            "warnings": [],
        }

    work_dir.mkdir(parents=True, exist_ok=True)
    output_dir.mkdir(parents=True, exist_ok=True)
    warnings_path = work_dir / "script_warnings.json"
    pid_file = work_dir / "sandbox_inner.pid"
    if warnings_path.exists():
        warnings_path.unlink()
    if pid_file.exists():
        pid_file.unlink()

    # Build minimal stripped environment (NEVER pass parent secrets or API keys!)
    clean_env: dict[str, str] = {
        "PYTHONIOENCODING": "utf-8",
        "PYTHONUNBUFFERED": "1",
        "PRISM_SANDBOX_INNER": "1",
        "PRISM_SCRIPT_PATH": str(script_path.resolve()),
        "PRISM_RAW_DIR": str(raw_dir.resolve()),
        "PRISM_OUTPUT_DIR": str(output_dir.resolve()),
        "PRISM_WARNINGS_PATH": str(warnings_path.resolve()),
        "PRISM_PID_FILE": str(pid_file.resolve()),
        "PRISM_RAW_FILES_JSON": json.dumps([str(Path(f).resolve()) for f in raw_files]),
    }
    if mappings_path and mappings_path.exists():
        clean_env["PRISM_MAPPINGS_PATH"] = str(mappings_path.resolve())

    # Preserve minimal OS variables needed by Python & Polars runtime on Windows/Linux
    for keep_var in ("PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE"):
        if keep_var in os.environ:
            clean_env[keep_var] = os.environ[keep_var]

    # Limit Polars thread oversubscription inside sandbox
    clean_env["POLARS_MAX_THREADS"] = os.environ.get("PRISM_SANDBOX_MAX_THREADS", "4")

    max_mem_bytes = max(64, max_memory_mb) * 1024 * 1024 if max_memory_mb > 0 else 0
    memory_exceeded = False
    peak_rss_mb = 0.0

    popen_kwargs: dict[str, Any] = {
        "cwd": str(work_dir.resolve()),
        "env": clean_env,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.PIPE,
        "text": True,
        "encoding": "utf-8",
        "errors": "replace",
    }
    if os.name != "nt" and max_memory_mb > 0:
        popen_kwargs["preexec_fn"] = lambda: _apply_posix_memory_limit(max_memory_mb)

    child = subprocess.Popen(
        [sys.executable, str(Path(__file__).resolve()), "--exec-inner"],
        **popen_kwargs,
    )

    stop_monitor = threading.Event()

    def _read_inner_pid() -> int | None:
        if not pid_file.exists():
            return None
        try:
            return int(pid_file.read_text(encoding="utf-8").strip())
        except Exception:
            return None

    def _terminate_tree() -> None:
        inner_pid = _read_inner_pid()
        if inner_pid and inner_pid != child.pid:
            _kill_pid(inner_pid)
        try:
            child.kill()
        except Exception:
            pass

    def _memory_watchdog() -> None:
        nonlocal memory_exceeded, peak_rss_mb
        while not stop_monitor.is_set() and child.poll() is None:
            pids = {child.pid}
            inner_pid = _read_inner_pid()
            if inner_pid:
                pids.add(inner_pid)

            total_rss = 0
            for p in pids:
                rss = _get_process_rss_bytes(p)
                if rss is not None:
                    total_rss += rss

            if total_rss > 0:
                rss_mb = total_rss / (1024 * 1024)
                if rss_mb > peak_rss_mb:
                    peak_rss_mb = rss_mb
                if max_mem_bytes > 0 and total_rss > max_mem_bytes:
                    memory_exceeded = True
                    _terminate_tree()
                    return
            stop_monitor.wait(0.025)

    watchdog = threading.Thread(target=_memory_watchdog, daemon=True)
    if max_mem_bytes > 0:
        watchdog.start()

    try:
        stdout_text, stderr_text = child.communicate(timeout=timeout_sec)
    except subprocess.TimeoutExpired:
        stop_monitor.set()
        _terminate_tree()
        child.communicate()
        return {
            "ok": False,
            "stage": "timeout",
            "exit_code": 124,
            "violations": [],
            "stderr": f"Script execution timed out after {timeout_sec}s.",
            "stdout": "",
            "warnings": [],
        }
    finally:
        stop_monitor.set()
        if watchdog.is_alive():
            watchdog.join(timeout=0.5)

    if memory_exceeded:
        return {
            "ok": False,
            "stage": "memory_limit",
            "exit_code": 137,
            "violations": [],
            "stderr": (
                f"Script exceeded sandbox memory limit ({max_memory_mb} MB; observed ~{peak_rss_mb:.0f} MB). "
                "Use Polars lazy APIs (scan_csv/scan_parquet) and avoid Cartesian joins."
            ),
            "stdout": (stdout_text or "")[-2000:],
            "warnings": [],
        }

    returncode = child.returncode if child.returncode is not None else 1

    warnings_list: list[str] = []
    if warnings_path.exists():
        try:
            warnings_list = json.loads(warnings_path.read_text(encoding="utf-8"))
        except Exception:
            warnings_list = []

    if returncode == 0:
        produced = [
            p
            for p in output_dir.rglob("*")
            if p.is_file() and p.suffix.lower() in (".parquet", ".csv") and p.stat().st_size > 0
        ]
        if not produced:
            return {
                "ok": False,
                "stage": "no_output",
                "exit_code": 1,
                "violations": [],
                "stderr": (
                    "Script exited with code 0 but did not write any non-empty .parquet or .csv "
                    "file into OUTPUT_DIR. Write curated output strictly to OUTPUT_DIR / '<name>_clean.parquet'."
                ),
                "stdout": (stdout_text or "")[-2000:],
                "warnings": warnings_list,
            }

    return {
        "ok": returncode == 0,
        "stage": "execution" if returncode == 0 else "runtime_error",
        "exit_code": returncode,
        "violations": [],
        "stderr": (stderr_text or "")[-3500:],
        "stdout": (stdout_text or "")[-2000:],
        "warnings": warnings_list,
    }


def main() -> int:
    if "--exec-inner" in sys.argv:
        return _run_inner_sandbox()

    parser = argparse.ArgumentParser(description="Prism sandboxed curation script runner")
    parser.add_argument("--script", required=True)
    parser.add_argument("--raw-dir", required=True)
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--work-dir", required=True)
    parser.add_argument("--raw-files-json", required=True)
    parser.add_argument("--mappings-path")
    parser.add_argument("--timeout", type=int, default=60)
    parser.add_argument("--max-memory-mb", type=int, default=1024)
    args = parser.parse_args()

    raw_files = json.loads(args.raw_files_json)
    result = run_sandboxed_script(
        script_path=Path(args.script),
        raw_dir=Path(args.raw_dir),
        output_dir=Path(args.output_dir),
        work_dir=Path(args.work_dir),
        raw_files=raw_files,
        mappings_path=Path(args.mappings_path) if args.mappings_path else None,
        timeout_sec=args.timeout,
        max_memory_mb=args.max_memory_mb,
    )
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
