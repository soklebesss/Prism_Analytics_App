# Prism Analytics

Connect datasets from local files, remote APIs / Google Sheets, and SQL databases to instantly generate smart auto-suggested charts and interactive multi-chart dashboards.

## Features
- **Local Files**: CSV (auto-delimiter detection), Excel (`.xlsx` with multi-sheet selector), JSON & NDJSON (dot-path extraction + flattening).
- **Remote URLs & Google Sheets**: Direct JSON/CSV URLs with optional custom headers + automatic public Google Sheets CSV export.
- **SQL Databases**: Read-only PostgreSQL, MySQL, and SQLite connectors with table browser, custom `SELECT` queries, and AES-256-GCM local credential encryption.
- **Smart Auto-Suggested Charts**: Automatic column profiling (`number`, `date`, `category`, `boolean`, `text`, currency/percent/ID heuristics) and diversity-ranked visualizations.
- **13 Visualization Types**: Bar, Horizontal Bar, Stacked Bar, Line, Area, Stacked Area, Pie, Donut, Scatter, Histogram, Heatmap, KPI Card (with sparkline), and Paginated Data Table.
- **Interactive Dashboards**: Drag-and-drop resizable 12-column grid, cross-widget Global Filters (multi-select, date range, numeric range, text search), multi-dataset support, PNG export, and Light/Dark themes.

## Getting Started

Requires **Node.js 22.13+ / 24+** (uses built-in `node:sqlite`, zero native C++ build tools needed).

```bash
npm install
npm run dev
```

- Frontend: `http://localhost:5173`
- Backend API: `http://localhost:4000`

## Scripts

```bash
npm run dev        # Start backend + frontend dev servers
npm run typecheck  # Typecheck all workspaces
npm test           # Run unit and API integration tests
npm run build      # Build shared, server, and client for production
```
