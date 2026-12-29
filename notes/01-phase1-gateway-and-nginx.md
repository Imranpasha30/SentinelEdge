# 01 — Phase 1: FastAPI Gateway, NGINX Load Balancer & First Benchmarks

**Date:** 2026-12-29  
**Goal:** Build the minimal raw engine **from scratch by hand** (`main.py` → Docker → NGINX → 3 gateways), measure **1 server vs. 3 servers**, find real bottlenecks, tune them, and re-measure.

---

## 1. What I Built Today

| File | Purpose | Key Line(s) to Remember |
| :--- | :--- | :--- |
| [`gateway/app/main.py`](../gateway/app/main.py) | Minimal FastAPI service with `GET /health` | `INSTANCE_ID = os.getenv("INSTANCE_ID", "local")` + `ORJSONResponse` |
| [`gateway/requirements.txt`](../gateway/requirements.txt) | Python dependencies | `fastapi`, `uvicorn[standard]`, `orjson` |
| [`gateway/Dockerfile`](../gateway/Dockerfile) | Container recipe | `COPY requirements.txt` *before* `COPY app ./app` (caches pip layer!), `--loop uvloop --http httptools --workers 4 --no-access-log` |
| [`nginx/nginx.conf`](../nginx/nginx.conf) | Load balancer config | `worker_processes auto;`, `access_log off;`, `least_conn;`, `keepalive 256;`, `max_fails=2 fail_timeout=5s;` |
| [`docker-compose.yml`](../docker-compose.yml) | Runs 3 gateways + NGINX | Pins `gw-8001`, `gw-8002`, `gw-8003` onto the exact same image; `:ro` read-only config mount |
| [`loadtest/raw_bench.js`](../loadtest/raw_bench.js) | Parameterized `k6` ramp benchmark | `const TARGET = __ENV.TARGET \|\| 'http://localhost:8001/health';` |
| [`loadtest/one_million.js`](../loadtest/one_million.js) | Exact 1M-request stress test | `executor: 'shared-iterations'`, `vus: 200`, `iterations: 1000000` |

### Mental Model: The Pizza Shop Analogy for `INSTANCE_ID`
- You write **one** rulebook (`main.py`).
- You hire **3 cashiers** (3 containers running the same code).
- Each cashier wears a different name tag (`INSTANCE_ID`: `gw-8001`, `gw-8002`, `gw-8003`).
- Inside `main.py`, instead of hardcoding `"gw-8001"`, we say: *"Read the name tag on your shirt; if missing, say `'local'`."*
- **Result:** Hit `http://localhost:8000/health` 6 times → replies rotated cleanly: `gw-8001` → `gw-8002` → `gw-8003` → `gw-8001` → `gw-8002` → `gw-8003`!

---

## 2. Bugs & Gotchas I Hit (and Fixed!)

1. **`nginx.confix` filename typo**
   - `docker-compose.yml` mounted `./nginx/nginx.conf`, but I had saved it as `nginx.confix`.
   - *Lesson:* If a bind-mounted file doesn't exist, Docker silently creates an empty **directory** at that path and NGINX fails to start.
2. **Dockerfile missing `WORKDIR /app`**
   - Without `WORKDIR /app`, files copy straight into Linux root `/` instead of a clean `/app` folder.
3. **Dockerfile `--no--cache-dir` typo**
   - Double dash between `no` and `cache` causes `pip` to crash. Correct flag: `--no-cache-dir`.
4. **`winget` not installed on Windows**
   - Fixed by downloading official `k6 v2.4.0` (`k6-v2.4.0-windows-amd64.zip`) from Grafana's GitHub Releases into `C:\Users\user\k6\` and adding it to user `PATH`.
5. **VS Code terminal didn't see new `PATH`**
   - Old terminals don't reload `PATH` changes. Fix: call `C:\Users\user\k6\k6.exe` directly, or run `$env:Path += ";C:\Users\user\k6"`, or open a new VS Code window.
6. **Note on `nginx.conf` comment**
   - During Run 2 we wrote a quick comment noting `36k` requests — the actual Run 2 total was **370,617** requests (370k!), which explains why turning off `access_log` made such a huge difference.
7. **Thundering Herd / TCP Listen Backlog Overflow (`400` instant VUs)**
   - Firing `400` simultaneous VUs with `shared-iterations` caused **569** immediate `connectex: No connection could be made because the target machine actively refused it` errors right at `t=0s` (`WARN[0000]`).
   - *Fix:* Added `listen 80 backlog=4096;` in `nginx/nginx.conf` and dropped back to the proven **`200`-VU** sweet spot — resulting in **1,000,000 / 1,000,000** clean requests (`0.00%` errors)!

---

## 3. Hardware Specs (Benchmark Machine)
- **CPU:** 12th Gen Intel Core i7-12700F (**12 cores / 20 logical threads**)
- **RAM:** 31.8 GB total (16.3 GB free)
- **Docker allocated:** 20 CPUs, ~16 GB RAM

---

## 4. Benchmark Results & What Changed

| Run | Setup | Total | RPS (avg) | `avg` | `p(90)` | `p(95)` | `max` | Failed |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | Single gateway (`:8001`, 200 VUs) | 212,208 (35s) | 6,062.99 /s | 15.23 ms | 30.84 ms | 33.68 ms | 102.48 ms | 0.00% |
| 2 | 3 gateways + NGINX defaults (`:8000`, 200 VUs) | 370,617 (35s) | 10,589.02 /s | 8.68 ms | 16.41 ms | 17.98 ms | 470.06 ms | 0.00% |
| 3 | 3×4 workers + NGINX tuned (`:8000`, 200 VUs) | 488,659 (35s) | 13,961.58 /s | 6.56 ms | 11.80 ms | 12.86 ms | 56.47 ms | 0.00% |
| 4 | Thundering Herd (`400` instant VUs, default backlog) | 611,721* (59s) | 10,372.54 /s | 38.06 ms | 70.37 ms | 106.20 ms | 988.28 ms | 0.09% (569) |
| 5 | **1M-Request Milestone (`200 VUs`, `backlog=4096`)** | **1,000,000 (67.4s)** | **14,832.00 /s** | **13.40 ms** | **15.29 ms** | **16.94 ms** | **355.80 ms** | **0.00%** |

*\*Run 4 was aborted with `Ctrl+C` at `59.1s` (`635,562 / 1,000,000` attempted; `24,225` interrupted) once the `t=0` errors and congestion collapse were diagnosed.*

### Key Takeaways From These Numbers
- **Run 1 → Run 2:** Adding NGINX + 2 more gateways jumped RPS by **+74.6%** (`6,063 → 10,589/s`) and cut `p95` almost in half (`33.68 ms → 17.98 ms`).
- **Run 2 → Run 3:** Turning on all CPU cores (`worker_processes auto;` + `--workers 4`), increasing `keepalive` (`64 → 256`), and disabling access logs jumped RPS another **+31.8%** (`10,589 → 13,962/s`), dropped `p95` to **12.86 ms**, and **crushed the worst-case `max` spike from `470.06 ms` → `56.47 ms` (8.3× smoother)**.
- **Run 4 (Congestion Collapse):** Pushing concurrency past the knee (`400` instant VUs) *dropped* RPS by 26% (`13,962 → 10,373/s`), blew up `p95` by 8× (`12.86 → 106.20 ms`), and overflowed the listen queue at `t=0` (`569` refused).
- **Run 5 (1M Milestone):** With `listen 80 backlog=4096;` and `200` VUs, all **1,000,000 / 1,000,000** requests finished in **67.4s** (**14,832 RPS**, `0.00%` errors, `191 MB` received + `76 MB` sent), with razor-flat latency (`med 12.97 ms`, `p90 15.29 ms`, `p95 16.94 ms`).
- **Little's Law sanity checks:**
  - Run 1: `200 VUs ÷ 6,063 RPS ≈ 33 ms` (measured `p95 = 33.68 ms`)
  - Run 4: `400 VUs ÷ 10,373 RPS ≈ 38.5 ms` (measured `avg = 38.06 ms`)
  - Run 5: `200 VUs ÷ 14,832 RPS ≈ 13.5 ms` (measured `avg = 13.40 ms`)

### Screenshots
![Run 1 — Single gateway baseline](../images/01-single-gateway-baseline.png)
![Run 2 — 3 gateways behind NGINX](../images/02-nginx-3-gateways.png)
![Run 3 — Tuned multi-core NGINX + 12 workers](../images/03-tuned-multicore-nginx.png)
![Run 5 — 1,000,000 / 1,000,000 requests in 67.4s](../images/04-one-million-requests.png)

---

## 5. Commands Cheat Sheet (PowerShell)

```powershell
# Build & start containers in background
docker compose up --build -d

# Check running containers
docker compose ps

# Test load balancer rotation
1..6 | ForEach-Object { (Invoke-RestMethod "http://localhost:8000/health") | ConvertTo-Json -Compress }

# Run k6 against 1 gateway vs NGINX
C:\Users\user\k6\k6.exe run -e TARGET=http://localhost:8001/health loadtest/raw_bench.js
C:\Users\user\k6\k6.exe run -e TARGET=http://localhost:8000/health loadtest/raw_bench.js

# Stop everything when done
docker compose down
```

---

## 6. Next Session TODO
- [x] Run **1,000,000-request** milestone test (`1M / 1M`, `0.00%` errors, `14,832 RPS`, `67.4s`)
- [ ] Run **Failure Drill**: `docker stop sentineledge-gateway-2-1` mid-test and record error %
- [ ] Start **Phase 2**: add **Redis 7** + atomic **Lua token-bucket** rate limiter (`gateway/app/rate_limiter.py`)
