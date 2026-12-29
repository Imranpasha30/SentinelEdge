# SentinelEdge

A self-hosted, distributed **multi-tenant API rate-limiting & threat telemetry engine** built step-by-step from zero to production: **NGINX → FastAPI (`uvloop` + `orjson`) → Redis 7 (Lua token-bucket) → Apache Kafka (KRaft) → Batch Worker → PostgreSQL 17 (PgBouncer)**, with **k6** load testing, **Prometheus/Grafana** observability, and **Kubernetes (`kind` / `k3s`) HPA** autoscaling.

> **Current Status:** **Phase 1 Complete** — Multi-container FastAPI + NGINX load balancer benchmarked at **13,962 RPS** (`p95 = 12.86 ms`, `0.00%` errors) on a single local workstation.  
> **Study Journal:** Every concept, bug, fix, and interview question is documented daily inside [`notes/`](notes/).

---

## Benchmarks (k6 Load Tests — Phase 1 Raw `/health` Baseline)

All tests ran locally on **Intel Core i7-12700F (12 cores / 20 threads, 32 GB RAM)** under Docker Desktop (WSL 2) using [`loadtest/raw_bench.js`](loadtest/raw_bench.js) (`35s`, ramping up to `200` concurrent VUs).

| Run | Configuration | Total Requests (35s) | RPS (avg) | `avg` Latency | `p(95)` Latency | `max` Spike | Error Rate |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **1** | Single FastAPI gateway (`:8001`) | 212,208 | **6,063 /s** | 15.23 ms | 33.68 ms | 102.48 ms | **0.00%** |
| **2** | 3 gateways + NGINX defaults (`:8000`) | 370,617 | **10,589 /s** | 8.68 ms | 17.98 ms | 470.06 ms | **0.00%** |
| **3** | **3×4 Uvicorn workers + tuned NGINX** (`:8000`) | **488,659** | **13,962 /s** | **6.56 ms** | **12.86 ms** | **56.47 ms** | **0.00%** |

> **Honest Note:** These numbers measure the raw HTTP + JSON + load-balancer ceiling (`/health`, no DB/Redis/Kafka yet). As each layer (Redis Lua, Kafka producer, async batch worker, PostgreSQL 17) is added in Phases 2–5, this table will grow to show the **exact latency and throughput cost of each component**.

### Benchmark Proof Screenshots

<details open>
<summary><b>Run 1 — Single Gateway Baseline (6,063 RPS, p95 33.68 ms)</b></summary>
<br>
<img src="images/01-single-gateway-baseline.png" alt="k6 benchmark - single FastAPI gateway baseline" width="760">
</details>

<details open>
<summary><b>Run 2 — 3 Gateways + NGINX Default Config (10,589 RPS, p95 17.98 ms)</b></summary>
<br>
<img src="images/02-nginx-3-gateways.png" alt="k6 benchmark - 3 gateways behind NGINX" width="760">
</details>

<details open>
<summary><b>Run 3 — Tuned Multi-Core NGINX + 3×4 Uvicorn Workers (13,962 RPS, p95 12.86 ms)</b></summary>
<br>
<img src="images/03-tuned-multicore-nginx.png" alt="k6 benchmark - tuned multi-core NGINX and 12 FastAPI workers" width="760">
</details>

---

## Architecture

### Live Now (Phase 1)
```mermaid
flowchart LR
    C["Client / k6 (200 VUs)"] --> N["NGINX Load Balancer (:8000)<br/>worker_processes auto · least_conn · keepalive 256"]
    N --> G1["gateway-1 (:8001)<br/>4 Uvicorn workers · uvloop · orjson"]
    N --> G2["gateway-2 (:8002)<br/>4 Uvicorn workers · uvloop · orjson"]
    N --> G3["gateway-3 (:8003)<br/>4 Uvicorn workers · uvloop · orjson"]
```

### Target Full Architecture (Phases 2–6)
```mermaid
flowchart LR
    C["Clients / k6 Traffic"] --> N["NGINX Load Balancer"]
    N --> G["FastAPI Gateways (N Pods)<br/>202 Accepted"]
    G <--> R["Redis 7<br/>Atomic Lua Token-Bucket<br/>+ TTL IP Ban Blocklist"]
    G --> K["Apache Kafka (KRaft)<br/>api-events Topic"]
    K --> W["Python Batch Worker<br/>500–1,000 events/batch<br/>401 / SQLi / XSS Detection"]
    W -->|"SETEX ban:&lt;ip&gt; 300 1"| R
    W --> P["PgBouncer → PostgreSQL 17<br/>Time-Partitioned Tables"]
```

---

## What Broke & How I Fixed It

| Issue Faced | Root Cause | Fix | Result |
| :--- | :--- | :--- | :--- |
| NGINX failed to load config on mount | Config file was named `nginx.confix` instead of `nginx.conf` | Renamed to `nginx/nginx.conf` to match `docker-compose.yml` | Clean mount; avoided Docker creating an empty directory |
| Docker build pip error & messy `/` copy | Missing `WORKDIR /app` and double-dash typo `--no--cache-dir` | Added `WORKDIR /app` and fixed `--no-cache-dir` | Clean `/app` layout and successful image build |
| Sub-linear scaling (`1.75×` vs `3.0×`) | Single-core NGINX default (`worker_processes 1`) + shared CPU contention | Set `worker_processes auto;` and `keepalive 256;` | Boosted RPS from **10,589 → 13,962 /s** |
| Heavy `max` latency spike (`470.06 ms`) | NGINX & Uvicorn printing access logs for hundreds of thousands of requests | Set `access_log off;` (NGINX) and `--no-access-log` (Uvicorn) | **`max` spike dropped 8.3×** (`470.06 ms → 56.47 ms`) |
| `winget` missing when installing `k6` | Windows environment without `winget` / `choco` / `scoop` | Downloaded official `k6 v2.4.0` zip from GitHub Releases and added to user `PATH` | `k6` runs cleanly locally |

---

## Build Roadmap

- [x] **Phase 1 — Infrastructure & Multi-Port Load Balancing:** FastAPI (`uvloop` + `orjson`), 3×4 workers behind NGINX (`least_conn`, `keepalive`), raw `k6` benchmarks
- [ ] **Phase 1.5 — Peak Throughput & Failure Drill:** Test 400+ VUs, kill `gateway-2` mid-load and measure dropped requests
- [ ] **Phase 2 — Atomic Distributed Rate Limiter:** Redis 7 + Lua token-bucket script (`429` rate limit, `403` banned), benchmark delta
- [ ] **Phase 3 — Async Event Ingestion:** Apache Kafka (KRaft) producer (`POST /v1/ingest` → `202 Accepted`), benchmark delta
- [ ] **Phase 4 — Threat Worker & Storage:** Batch consumer (500–1,000 events), 401/SQLi/XSS detection, Redis TTL auto-ban, PostgreSQL 17 time-partitioned tables + PgBouncer
- [ ] **Phase 5 — Observability:** Prometheus metrics + Grafana dashboards (RPS, p95/p99 latency, Kafka consumer lag)
- [ ] **Phase 6 — Kubernetes & Cloud:** `kind` (local) with HPA autoscaling → Oracle Cloud Always Free Ampere A1 ARM (`k3s`)

---

## Quick Start (Reproduce Phase 1)

```powershell
# 1. Build and start 3 gateways (12 workers total) + NGINX
docker compose up --build -d

# 2. Verify load balancing rotates across gw-8001, gw-8002, gw-8003
1..6 | ForEach-Object { (Invoke-RestMethod "http://localhost:8000/health") | ConvertTo-Json -Compress }

# 3. Benchmark single gateway (baseline)
k6 run -e TARGET=http://localhost:8001/health loadtest/raw_bench.js

# 4. Benchmark 3 gateways behind NGINX (scaled)
k6 run -e TARGET=http://localhost:8000/health loadtest/raw_bench.js
```

*(If `k6` isn't in your current terminal's `PATH`, use `C:\Users\user\k6\k6.exe`.)*

---

## Repository Structure

```text
SentinelEdge/
├── docker-compose.yml              # 3 FastAPI gateways + NGINX load balancer
├── nginx/
│   └── nginx.conf                  # least_conn, worker_processes auto, keepalive 256, access_log off
├── gateway/
│   ├── Dockerfile                  # Python 3.12-slim + Uvicorn (uvloop, httptools, 4 workers)
│   ├── requirements.txt            # fastapi, uvicorn[standard], orjson
│   └── app/
│       └── main.py                 # GET /health with ORJSONResponse & INSTANCE_ID
├── loadtest/
│   └── raw_bench.js                # Parameterized k6 benchmark script
├── images/                         # Benchmark proof screenshots
└── notes/                          # Daily learning journal, glossary & interview Q&A
    ├── 00-roadmap-and-glossary.md
    └── 01-phase1-gateway-and-nginx.md
```

---

## Learning Notes & Journal
- [00 — Roadmap, 1M-Request Math & Core Glossary](notes/00-roadmap-and-glossary.md)
- [01 — Phase 1: FastAPI Gateway, NGINX Load Balancer & First Benchmarks](notes/01-phase1-gateway-and-nginx.md)
