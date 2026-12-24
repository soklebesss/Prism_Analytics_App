# Dataset Curation Pipeline & AI Settings — Build Progress

## Phase Checklist (ALL COMPLETE)
- [x] **Phase 1:** Repo exploration, file reference resolution (`settings_ui` & `analytics_module`), Python 3.14 wheel verification, and full implementation plan.
- [x] **Phase 2:** Unified AI Provider backend abstraction, SQLite settings persistence (`ai_settings` & `curation_jobs`), AES-256-GCM API key encryption/masking, local model discovery, Test Connection, and unit tests.
- [x] **Phase 3:** Settings UI (`AiSettingsView.tsx` — Cloud vs. Local tabs, Schema-Only Privacy Mode, retry/drop thresholds, Test Connection, Fetch Local Models) wired into `AppShell.tsx` and `App.tsx`.
- [x] **Phase 4:** Core Curation Pipeline (Python 3.14 `.venv` with DuckDB 2.0.1 + Polars 2.2.0 + Pandera 0.37.1, immutable workspace, out-of-core profiler + Privacy Mode + unique-value extractor, LLM Polars/Pandera planner, AST guard + sandboxed subprocess + self-healing loop, hardcoded DuckDB verification gate, Audit Report, `/api/curation/*`).
- [x] **Phase 5:** Frontend Curation UI (`CurationUploadForm.tsx`, `CurationAuditPanel.tsx`), integration with `ConnectDataModal.tsx`, `EmptyWorkspace.tsx` & `DatasetWorkspace.tsx`, full 5-scenario automated test suite (`pytest` + `vitest`), build/typecheck/browser verification.

## All Created & Modified Files

### Shared (`packages/shared`)
- `packages/shared/src/types.ts` — AI provider settings, local model discovery, and Curation Audit Report types.
- `packages/shared/src/validation.ts` — Zod validation schemas for AI settings, Test Connection, and local model discovery.

### Backend (`server`)
- `server/src/utils/crypto.ts` — `encryptString`, `decryptString`, `maskApiKey`, `sanitizeSecretsFromText`.
- `server/src/db/database.ts` — Added `ai_settings` and `curation_jobs` SQLite tables.
- `server/src/db/aiSettingsRepository.ts` — Encrypted singleton AI settings persistence with masked projection.
- `server/src/db/curationRepository.ts` — Curation job & Audit Report persistence.
- `server/src/services/ai/providerRegistry.ts` — Cloud & Local provider presets.
- `server/src/services/ai/llmClient.ts` — Unified vendor-neutral LLM client (`Anthropic`, `Gemini` via header auth, `OpenAI`, `Custom OpenAI-Compatible`, `Ollama`, `LM Studio`, `temperature=0`, local discovery, secret scrubbing).
- `server/src/services/curation/promptBuilder.ts` — Planner, unique-value categorical mapping, and self-healing repair prompts (strips local file paths from profile sent to LLM).
- `server/src/services/curation/pythonBridge.ts` — Isolated Python 3.14 subprocess bridge with stripped env (zero API keys).
- `server/src/services/curation/curationService.ts` — Immutable job workspace, DuckDB profiling, unique-value mapping, self-healing retry loop, independent verification gate, Audit Report generation, and handoff into unchanged `IngestionService`.
- `server/src/routes/aiSettings.ts`, `server/src/routes/curation.ts`, `server/src/app.ts` — Mounted `/api/settings/ai/*` and `/api/curation/*`.

### Python 3.14 Curation Engine (`server/curation_engine`)
- `server/curation_engine/requirements.txt` & `.venv/` — `duckdb 2.0.1`, `polars 2.2.0`, `pandera 0.37.1`, `pyarrow 26.0.1`, `openpyxl 3.1.5`, `pytest 9.2.0`.
- `server/curation_engine/profiler.py` — Out-of-core DuckDB profiler (CSV, Parquet, JSON, Excel), strict `--schema-only` Privacy Mode (omits sample rows, sample values, and string min/max), candidate join key detector, and Polars unique-value extractor.
- `server/curation_engine/ast_guard.py` — Static Python AST security gate + mandatory Pandera `DataFrameSchema.validate(...)` check.
- `server/curation_engine/sandbox_runner.py` — Isolated subprocess runner blocking network sockets and file writes outside `OUTPUT_DIR`.
- `server/curation_engine/verifier.py` — Independent hardcoded DuckDB verification gate (raw SHA-256 immutability proof, row-retention threshold check, nulls fixed, schema diff, control totals, Parquet row export).

### Frontend (`client`)
- `client/src/api/client.ts` — Typed AI settings and curation API client methods.
- `client/src/components/settings/AiSettingsView.tsx` — Cloud AI vs. Local LLM Settings page (`#/settings`).
- `client/src/components/curation/CurationUploadForm.tsx` — Multi-file AI Curation uploader with Privacy Mode & AI provider summary.
- `client/src/components/curation/CurationAuditPanel.tsx` — Curation Audit Report viewer (status, metrics, warnings, schema diff, control totals, and inspectable Polars + Pandera script).
- `client/src/components/connectors/ConnectDataModal.tsx`, `client/src/components/layout/EmptyWorkspace.tsx`, `client/src/components/layout/AppShell.tsx`, `client/src/components/datasets/DatasetWorkspace.tsx`, `client/src/App.tsx`.

### Automated Tests
- `server/curation_engine/tests/test_curation_engine.py` — 11 `pytest` tests.
- `server/src/__tests__/aiSettings.test.ts` — 4 `vitest` suites.
- `server/src/__tests__/curation.integration.test.ts` — 5 end-to-end `vitest` scenarios.

## Final Verification Results
- `pytest server/curation_engine/tests -v`: **11 / 11 passed**
- `npm test`: **22 / 22 passed** (`@prism/shared`: 3, `@prism/server`: 19)
- `npm run typecheck`: **PASS** across all 3 workspaces
- `npm run build`: **PASS** across all 3 workspaces
- Live browser check (`http://localhost:5173`): Verified Home 2×2 connector cards, AI Curate modal tab, and `#/settings` Cloud AI & Local LLM views with zero console or network errors.
