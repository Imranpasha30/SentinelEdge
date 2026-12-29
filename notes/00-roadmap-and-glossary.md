# 00 — Roadmap, 1M-Request Math & Core Glossary

My personal reference sheet for **SentinelEdge**. Updated as I learn each phase.

---

## 1. The "1 Million Requests" Reality Check

Always translate "1M requests" into **requests per second (RPS)** first — interviewers love this!

| Target | RPS Needed | Where It Runs |
| :--- | :---: | :--- |
| 1M requests / **day** | ~12 RPS | 1 tiny server |
| 1M requests / **hour** | ~278 RPS | 1 small server |
| 1M requests / **minute** | **16,667 RPS** | 1 strong multi-core machine (almost hit on Day 1!) |
| 1M requests / **second** | **1,000,000 RPS** | A distributed cluster (~20–100+ servers + LB + sharded Redis/Kafka) |

**How real companies hit 1M RPS:**
1. Keep the **hot path** fast and stateless (no slow synchronous DB writes).
2. Tune each node (multi-core workers, keep-alive, zero unnecessary logging).
3. Scale **horizontally** across many pods/nodes behind load balancers (Kubernetes HPA + L4 LB + CDN).

---

## 2. Hot Path vs. Cold Path (Why SentinelEdge Exists)

- **Naive design:** `Client → FastAPI → PostgreSQL INSERT → wait for disk commit → 200 OK`
  - Under traffic spikes, DB connections exhaust, rows lock up, latency explodes, retries crash everything.
- **SentinelEdge design:**
  - **Hot Path (fast, in-memory):** `Client → NGINX → FastAPI → Redis Lua check (<1ms) → Kafka append → 202 Accepted`
  - **Cold Path (async, background):** `Kafka → Python Batch Worker (500–1,000 events) → Detect 401/SQLi/XSS + Redis auto-ban → Bulk insert into Postgres 17 (via PgBouncer)`

---

## 3. Core Glossary (Plain English)

| Term | Plain-English Meaning |
| :--- | :--- |
| **Environment Variable (`os.getenv`)** | A "name tag" passed into your app from outside (Docker/K8s) so the **exact same code** runs as `gw-8001`, `gw-8002`, `gw-8003`, or `local`. |
| **Load Balancer (NGINX)** | Traffic cop sitting in front of multiple identical servers, spreading incoming requests and hiding dead servers. |
| **`least_conn`** | Sends each new request to whichever server currently has the **fewest active connections**. |
| **`keepalive`** | Reuses already-open TCP connections between NGINX and FastAPI instead of opening/closing a socket on every request. |
| **`uvloop` / `httptools`** | Fast C-based replacements for Python's default event loop and HTTP parser. |
| **`orjson` (`ORJSONResponse`)** | Fast Rust-based JSON encoder instead of Python's slower built-in `json`. |
| **VU (Virtual User)** | A simulated user inside `k6` sending HTTP requests in a loop. |
| **RPS (Requests Per Second)** | Throughput — how many requests your system finishes every second. |
| **`p(95)` / `p(99)` Latency** | 95% (or 99%) of requests finished **faster** than this time. Way more honest than `avg` (hides slow users) or `max` (skewed by 1 random hiccup). |
| **Sub-linear Scaling** | Doubling/tripling servers gives less than 2×/3× speed because of proxy overhead, locks, or shared CPU/RAM contention. |

---

## 4. Interview Q&A Bank (Updated Every Phase)

**Q: Why can't we store rate-limit counters in a Python dictionary inside FastAPI?**  
A: With 3+ gateway replicas, each container has its own separate memory. A user hits `gw-8001`, `gw-8002`, and `gw-8003` and gets **3× the allowed limit**. Rate-limit state must live in a shared store (Redis) with atomic operations (Lua script).

**Q: Why did 3 gateways behind NGINX give 1.75× speedup instead of 3.0× on your laptop?**  
A: Shared-host contention (`k6`, WSL 2, NGINX, and all 3 gateways shared the same machine), NGINX's extra proxy hop, and initially leaving `worker_processes` at default `1`. After tuning `worker_processes auto;`, `access_log off;`, and `--workers 4`, throughput climbed from `6,063` → `13,962 RPS` (**2.3×**) and `p95` dropped from `33.68 ms` → `12.86 ms`.

**Q: Why do engineers track `p95`/`p99` instead of just `avg` or `max`?**  
A: `avg` hides slow outliers (95 fast requests + 5 terrible ones still look "okay"). `max` overreacts to a single OS scheduling blip (like our `470 ms` spike during Run 2). `p95`/`p99` reflect real worst-case user experience reliably.

**Q: Why did doubling concurrency from `200` to `400` VUs make our server *slower* (`13,962` → `10,373 RPS`) and cause `569` refused connections?**  
A: Two real-world phenomena:
1. **TCP Listen Backlog Overflow (`t=0s` Thundering Herd):** Launching `400` brand-new TCP connections at the exact same millisecond overflowed the OS/NGINX listen queue, causing `569` immediate `connection refused` errors. Raising `listen 80 backlog=4096;` protects the front door against sudden bursts.
2. **Queueing & Context-Switching Collapse:** Past the CPU saturation knee, doubling concurrent users doesn't create more CPU cores — requests just queue up and waste cycles context-switching (`avg` jumped `6.56 ms → 38.06 ms`, `p95` jumped `12.86 ms → 106.20 ms`, and throughput *dropped* 26%). Running at the `200`-VU sweet spot cleanly served **1,000,000 / 1,000,000 requests in 67.4s at 14,832 RPS with 0.00% errors**.
