# Multi-stage production Dockerfile for Prism Analytics
# Bundles Node 24 + Python 3 venv (DuckDB / Polars / Pandera) + built client UI + prism-cli

# ---- Stage 1: Build Node/TypeScript Workspaces ----
FROM node:24-bookworm-slim AS node-builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/cli/package.json ./packages/cli/
COPY server/package.json ./server/
COPY client/package.json ./client/

RUN npm ci

COPY packages ./packages
COPY server ./server
COPY client ./client

RUN npm run build

# ---- Stage 2: Production Runtime (Node 24 + Python 3 venv) ----
FROM node:24-bookworm-slim AS runtime
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-venv \
    python3-pip \
    ca-certificates \
    curl \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/cli/package.json ./packages/cli/
COPY server/package.json ./server/
COPY client/package.json ./client/

RUN npm ci --omit=dev --workspace=@prism/shared --workspace=@prism/server --workspace=@prism/cli

# Install isolated Python curation & DuckDB analytics engine venv
COPY server/curation_engine/requirements.txt ./server/curation_engine/requirements.txt
RUN python3 -m venv /app/server/curation_engine/.venv \
  && /app/server/curation_engine/.venv/bin/pip install --no-cache-dir --upgrade pip \
  && /app/server/curation_engine/.venv/bin/pip install --no-cache-dir -r /app/server/curation_engine/requirements.txt

# Copy compiled artifacts & Python engine
COPY --from=node-builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=node-builder /app/packages/cli/dist ./packages/cli/dist
COPY --from=node-builder /app/server/dist ./server/dist
COPY --from=node-builder /app/client/dist ./client/dist
COPY server/curation_engine/*.py ./server/curation_engine/

RUN mkdir -p /app/data

ENV NODE_ENV=production
ENV PORT=4000
ENV PRISM_DATA_DIR=/app/data
ENV PRISM_PYTHON_PATH=/app/server/curation_engine/.venv/bin/python

EXPOSE 4000
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:4000/api/health || exit 1

CMD ["node", "server/dist/index.js"]
