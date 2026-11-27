# ReachInbox — Full-Stack Email Job Scheduler

A production-grade, fault-tolerant email scheduling engine and outreach dashboard inspired by ReachInbox.ai. Built with **TypeScript, Express, PostgreSQL (Drizzle ORM), Redis, BullMQ, Elasticsearch, Ethereal SMTP, Google OAuth, Slack OAuth, and React (Tailwind CSS)**.

Unlike cron-based schedulers, every email is scheduled as a persistent delayed job in **BullMQ + Redis** backed by **PostgreSQL**, surviving server crashes/restarts without losing jobs, resetting timers, or triggering duplicate sends.

---

## Live Deployment & Demo

| Resource | Link |
| :--- | :--- |
| **Frontend Dashboard (Vercel)** | `https://reachinbox-email-scheduler-taupe-mu.vercel.app` |
| **Backend API (Render)** | `https://reachinbox-email-scheduler-agwh.onrender.com` |
| **Health Check (Postgres, Redis, ES)** | `https://reachinbox-email-scheduler-agwh.onrender.com/api/health` |
| **Live BullMQ Dashboard (Bull Board)** | `https://reachinbox-email-scheduler-agwh.onrender.com/admin/queues` |
| **Demo Video (< 5 min)** | `<DEMO_VIDEO_LINK>` |

> **Note on Render Free Tier:** The backend runs on Render's free tier and spins down after 15 minutes of inactivity (~30–50s cold start on the first request). Visiting `/api/health` wakes the instance immediately.

---

## Tech Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Frontend** | React 19, Vite, TypeScript, Tailwind CSS, Axios, Lucide | Dashboard, Compose UI, CSV upload, attachments, Email Detail view |
| **Backend** | Node.js, Express 5, TypeScript, Zod, Multer | REST APIs, validation, CSV/file handling, OAuth flows |
| **Database** | PostgreSQL + Drizzle ORM (Neon in prod, Docker locally) | Source of truth for users, senders, batches, emails, attachments, Slack tokens |
| **Queue & Rate Limiting** | BullMQ + Redis (Redis Cloud in prod, Docker AOF locally) | Persistent delayed job scheduling, atomic Lua rate counters & throttling |
| **Email Delivery** | Nodemailer + Ethereal Email SMTP | Multi-sender fake SMTP delivery with clickable preview URLs |
| **Search** | Elasticsearch 8 (Elastic Cloud in prod, Docker locally) | Real-time full-text & partial-email search across scheduled/sent/failed emails |
| **Queue Observability** | Bull Board (`@bull-board/express`) | Live queue inspector at `/admin/queues` |
| **Auth & Alerts** | Google OAuth 2.0, JWT/HttpOnly Cookies, Slack OAuth v2 | User authentication and live Slack alerts on hourly rate-limit hits |

---

## Architecture Overview

```text
                       ┌─────────────────────────────┐
                       │   React + TypeScript UI     │
                       │  (Login, Dashboard, Compose)│
                       └──────────────┬──────────────┘
                                      │ REST API (JWT + Cookies)
                                      ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                      Express + TypeScript Backend                          │
│                                                                            │
│  ┌──────────────┐   ┌──────────────────┐   ┌────────────────────────────┐ │
│  │ Auth & OAuth │   │ Schedule API     │   │ Bull Board (/admin/queues) │ │
│  │ Google/Email │   │ CSV + Attachments│   │ Live Queue Visibility      │ │
│  └──────┬───────┘   └────────┬─────────┘   └─────────────┬──────────────┘ │
│         │                    │                           │                │
│         ▼                    ▼                           │                │
│  ┌─────────────┐      ┌──────────────────────┐           │                │
│  │ PostgreSQL  │◄────►│ BullMQ Queue + Redis │◄──────────┘                │
│  │(Drizzle ORM)│      │ (Delayed Jobs + Lua) │                            │
│  └──────┬──────┘      └──────────┬───────────┘                            │
│         │                        │ Picks up due jobs (concurrency = 5)    │
│         │                        ▼                                        │
│         │             ┌──────────────────────┐                            │
│         │             │    BullMQ Worker     │                            │
│         │             │ 1. Hourly Cap (Lua)  │───► Limit Hit?             │
│         │             │ 2. Min Delay (Lua)   │     ├─► moveToDelayed(+1h) │
│         │             │ 3. DB Atomic Lock    │     └─► Slack Webhook Alert│
│         │             │ 4. Ethereal SMTP     │                            │
│         │             └──────────┬───────────┘                            │
│         │                        │                                        │
│         ▼                        ▼                                        │
│  ┌──────────────┐      ┌──────────────────────┐                           │
│  │ Elasticsearch│◄─────│  Async Index Hooks   │                           │
│  │ (Search UI)  │      │ (Schedule/Send/Star) │                           │
│  └──────────────┘      └──────────────────────┘                           │
└────────────────────────────────────────────────────────────────────────────┘
```

### 1. How Scheduling Works (Zero Cron Jobs)
* **No cron libraries** (`node-cron`, `agenda`, OS `crontab`, etc.) are used anywhere in this codebase.
* When a user submits `POST /api/emails/schedule`:
  1. Recipients from manual input and/or uploaded CSV files are parsed and deduplicated.
  2. Inside a PostgreSQL transaction, one `email_batches` row, optional `attachments` rows (base64-encoded), and N individual `emails` rows are persisted with staggered timestamps: `scheduledAt = startTime + index * delayBetweenSeconds`.
  3. Each email is bulk-enqueued into BullMQ (`emailQueue.addBulk`) with `delay = Math.max(0, scheduledAt - Date.now())` and a deterministic `jobId = "email-<emailId>"`.
  4. Redis stores the delayed job in a sorted set (`ZSET`) and automatically promotes it to the worker the exact millisecond its timestamp matures.

### 2. Persistence & Server Restart Recovery
* **Redis Persistence:** Local Docker Redis runs with `--appendonly yes` (AOF), and production uses Redis Cloud with `noeviction` so delayed jobs are never evicted or lost across restarts.
* **PostgreSQL Source of Truth:** All email metadata, HTML bodies, attachments, and statuses (`scheduled`, `rate_limited`, `processing`, `sent`, `failed`) live in PostgreSQL.
* **Startup Reconciliation:** On every backend boot, `reconcilePendingEmails()` scans PostgreSQL for any `scheduled` or `rate_limited` emails missing from Redis (e.g., if the server crashed right after the DB commit and before `addBulk` completed) and re-enqueues them with their deterministic `jobId`—without duplicating jobs already in Redis or resetting scheduled timers.

### 3. Concurrency, Minimum Delay & Hourly Rate Limiting
All throughput controls are configurable via environment variables (no hardcoded caps) and are safe across concurrent workers and multiple backend instances:

* **Worker Concurrency (`WORKER_CONCURRENCY=5`):** BullMQ processes up to 5 jobs in parallel per worker instance.
* **Minimum Delay Between Sends (`MIN_DELAY_BETWEEN_EMAILS_MS=2000`):** Enforces a **minimum 2-second gap** between individual sends per sender (or higher if configured per campaign in the UI). Implemented via an atomic Redis Lua script (`throttle:sender:{senderId}:next_allowed_at`) that reserves the next allowed timestamp slot. If the backlog wait exceeds 10 seconds, the worker calls `job.moveToDelayed()` and yields the worker slot cleanly rather than blocking a thread.
* **Per-Sender Hourly Rate Limit (`MAX_EMAILS_PER_HOUR_PER_SENDER=100`, overridable per sender/campaign):**
  * Tracked atomically in Redis via Lua script under `rate:sender:{senderId}:{YYYY-MM-DD-HH}` (UTC hour window, 75-minute TTL).
  * When a sender hits its hourly limit:
    * Jobs are **never dropped or permanently failed**.
    * `computeNextAvailableSlotMs()` atomically increments `reschedule:sender:{senderId}:{nextHourKey}` and spreads overflow jobs into the next available hour windows (`+1h`, `+2h`, ...) spaced by `delayBetweenMs`.
    * The job is moved back into BullMQ's delayed queue via `job.moveToDelayed(nextRunAtMs, token)` and throws `DelayedError`, while PostgreSQL marks its status `rate_limited` with the updated `scheduledAt`.
* **Behavior Under Load (1,000+ Emails Scheduled Simultaneously):**
  * API inserts and BullMQ enqueues are chunked in batches of 500 to avoid memory spikes.
  * Suppose 1,000 emails are scheduled at 10:00 AM for a sender capped at 100/hr: the first 100 dispatch at 2-second intervals; emails 101–200 reschedule evenly starting at 11:00:01; emails 201–300 start at 12:00:01, and so on—eliminating thundering-herd spikes at the top of each hour while preserving FIFO order as closely as possible.

### 4. Idempotency & Uncertain SMTP Delivery Handling
* **Unique Identifiers:** Every email has a unique database `idempotency_key` (`{batchId}:{recipientEmail}`) and a deterministic BullMQ `jobId` (`email-{emailId}`).
* **Atomic State Claiming:** Before opening an SMTP session, the worker executes an atomic conditional update:
  ```sql
  UPDATE emails SET status = 'processing', attempt_count = attempt_count + 1
  WHERE id = $1 AND status IN ('scheduled', 'rate_limited')
  RETURNING id;
  ```
  If another worker already claimed or sent the email, 0 rows return and the job exits immediately (releasing its Redis hourly slot).
* **Uncertain Crash Window (Trade-off):** Because SMTP is an external network protocol without distributed 2-phase commit, if the server crashes *after* Ethereal accepts the message but *before* PostgreSQL updates status from `processing` to `sent`, exact delivery state is inherently uncertain. To favor **at-most-once** delivery and prevent embarrassing duplicate cold emails, startup reconciliation intentionally does **not** blindly re-enqueue `processing` rows, and BullMQ retries only trigger on explicit SMTP/network errors (rolling back the hourly Redis counter on failure).

### 5. Live Slack OAuth & Rate-Limit Alerting
* Users connect Slack directly from the dashboard via a real **Slack OAuth v2** flow (`incoming-webhook` scope, signed JWT `state` parameter). Tokens and webhook URLs are stored per user in PostgreSQL (`slack_integrations`).
* The instant a sender hits its hourly limit, the worker fires a live **Slack Block Kit** alert showing the sender, hourly cap, UTC window, and next rescheduled timestamp.
* **Deduplication & Resilience:** A Redis `SET NX` lock (`slack:ratelimit_notified:{senderId}:{hourKey}`) ensures Slack is alerted **once per sender per hour** even if 500 overflow jobs hit the limit simultaneously. Webhook delivery includes 3x automatic retries with timeout handling. If a user disconnects Slack (or never connected it), rate-limit hits skip notifications cleanly without crashing; reconnecting activates alerts immediately with zero redeploy.

### 6. Real-Time Elasticsearch Indexing & Search
* On startup, `initElasticsearchIndex()` ensures the `reachinbox_emails` index exists and backfills any unindexed PostgreSQL records.
* Lifecycle hooks keep Elasticsearch synced on schedule, send, rate-limit, failure, star toggle, and delete.
* `GET /api/emails/search` runs fuzzy `multi_match`, `phrase_prefix`, and wildcard queries across `subject`, `recipientName`, `recipientEmail`, `senderEmail`, and `bodyText`, scoped strictly by `userId` and active tab.
* Indexing is non-blocking—if Elasticsearch is temporarily unreachable, email scheduling and SMTP sending continue unaffected.

---

## Features Implemented

### Backend
- [x] **BullMQ + Redis Delayed Scheduler** (persistent, zero cron jobs)
- [x] **Multi-Sender Ethereal SMTP Support** (auto-generate live Ethereal accounts via API or add custom SMTP credentials)
- [x] **Configurable Worker Concurrency, Per-Sender Minimum Delay & Hourly Rate Limiting** (Redis Lua atomic scripts)
- [x] **Overflow Rescheduling** into next available hour windows without dropping/failing jobs
- [x] **Crash & Restart Recovery** (Redis persistence + startup PostgreSQL-to-Redis reconciliation + atomic DB idempotency locks)
- [x] **Live Slack OAuth v2 Integration** (connect, test alert, live rate-limit Block Kit alerts, disconnect/reconnect without redeploy)
- [x] **Elasticsearch Real-Time Indexing & Full-Text Search** (`GET /api/emails/search`, `POST /api/emails/reindex`)
- [x] **Live BullMQ Dashboard** mounted at `/admin/queues`
- [x] **Google OAuth 2.0 + Email/Password Authentication** (JWT Bearer + HttpOnly Cookie)
- [x] **CSV Recipient Parsing & Deduplication** (`POST /api/emails/parse-csv`, `POST /api/emails/schedule`)
- [x] **Persistent File Attachments** (stored in PostgreSQL, attached to SMTP emails, downloadable via API)

### Frontend
- [x] **Figma-Matched Auth Screen:** Login with Google OAuth + Email/Password login & signup
- [x] **Dashboard Layout:** Sidebar with user profile dropdown, Compose pill CTA, live counts (`Scheduled`, `Sent`, `Failed`), `Senders` manager, `BullMQ Queue` link, and `Slack Alerts` card
- [x] **Live Elasticsearch Search Bar:** Debounced search with `Elasticsearch` indicator badge, starred-only filter, manual refresh, and 10-second live auto-polling
- [x] **Compose New Email Screen:** Multi-sender `From` dropdown, green recipient chips with `+N` overflow, CSV `Upload List` button, `Delay between 2 emails` & `Hourly Limit` controls, Rich Text Editor, attachment upload with image/file previews, and **Send Later** date/time picker popover with quick presets
- [x] **Email Detail View:** Rendered HTML body, sender/recipient metadata, status/rate-limit banners, star & delete controls, attachment previews/downloads, and clickable **Ethereal Preview** button
- [x] **Clean TypeScript Architecture:** Strict interfaces, reusable UI components (`Button`, `Modal`, `Spinner`, `EmptyState`), toast notifications, loading states, and empty states

---

## Key API Endpoints

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/health` | Health check for PostgreSQL, Redis, and Elasticsearch |
| `POST` | `/api/auth/register` / `/login` | Email/password authentication |
| `GET` | `/api/auth/google` | Initiates Google OAuth 2.0 login |
| `GET` | `/api/auth/me` | Current user profile & Slack connection status |
| `GET` / `POST` | `/api/senders` | List senders or add custom SMTP sender |
| `POST` | `/api/senders/ethereal` | Auto-generate a fresh Ethereal SMTP account |
| `POST` | `/api/emails/parse-csv` | Parse and deduplicate recipients from a CSV file |
| `POST` | `/api/emails/schedule` | Schedule emails (JSON or `multipart/form-data` with CSV + attachments) |
| `GET` | `/api/emails?status=scheduled\|sent\|failed` | Paginated email listing by status tab |
| `GET` | `/api/emails/search?q=...&status=...` | Elasticsearch-powered full-text search |
| `GET` | `/api/emails/stats` | Sidebar status counts + live BullMQ queue counts |
| `GET` / `DELETE` | `/api/emails/:id` | Email detail (with attachments) or cancel/delete job |
| `GET` | `/api/slack/auth-url` | Generate Slack OAuth v2 authorization URL |
| `POST` | `/api/slack/test` | Send a live test notification to connected Slack channel |
| `DELETE` | `/api/slack/disconnect` | Disconnect Slack integration |
| `GET` | `/admin/queues` | Live Bull Board UI |

---

## Local Setup Guide

### Prerequisites
* **Node.js** v20+
* **Docker Desktop** (for local PostgreSQL, Redis, and Elasticsearch)

### 1. Clone the Repository & Start Infrastructure
```bash
git clone https://github.com/neerajsongade25-ops/reachinbox-email-scheduler.git
cd reachinbox-email-scheduler
docker compose up -d
```
Wait ~20–30 seconds on first boot for Elasticsearch to initialize.
> Note: Local Docker PostgreSQL is mapped to port `5433` (`5433:5432`) in `docker-compose.yml` to avoid conflicts with any pre-installed local PostgreSQL service on `5432`.

### 2. Configure & Run Backend
```bash
cd backend
cp .env.example .env
# Fill in backend/.env (see Environment Variables below)
npm install
npm run db:push
npm run dev
```
* Backend runs at `http://localhost:5000`
* Health check: `http://localhost:5000/api/health`
* Bull Board: `http://localhost:5000/admin/queues`
* BullMQ Worker starts automatically inside the same Node process (with graceful shutdown on `SIGINT`/`SIGTERM`).

### 3. Configure & Run Frontend
Open a second terminal:
```bash
cd frontend
cp .env.example .env
npm install
npm run dev
```
* Frontend runs at `http://localhost:5173`

---

## Environment Variables & Third-Party Setup

### Backend (`backend/.env`)
```env
PORT=5000
NODE_ENV=development
FRONTEND_URL=http://localhost:5173
BACKEND_URL=http://localhost:5000

# Databases & Queue
DATABASE_URL=postgresql://postgres:postgres@localhost:5433/reachinbox
REDIS_URL=redis://localhost:6379
ELASTICSEARCH_URL=http://localhost:9200
ELASTICSEARCH_API_KEY=

# Auth
JWT_SECRET=change_this_to_a_32_character_random_secret
JWT_EXPIRES_IN=7d

# Scheduler Throughput Controls
WORKER_CONCURRENCY=5
MIN_DELAY_BETWEEN_EMAILS_MS=2000
MAX_EMAILS_PER_HOUR_PER_SENDER=100

# Google OAuth 2.0
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=

# Slack OAuth v2
SLACK_CLIENT_ID=
SLACK_CLIENT_SECRET=
# Optional local HTTPS tunnel override (e.g. Cloudflare Tunnel / ngrok)
SLACK_REDIRECT_URI=
```

### Frontend (`frontend/.env`)
```env
VITE_API_URL=http://localhost:5000
```

### Setting Up Ethereal Email (Zero Manual Setup Needed)
You do **not** need to pre-create Ethereal credentials in `.env`:
1. Sign in to the dashboard → open **Senders** in the left sidebar → click **Generate Ethereal Sender** (calls `nodemailer.createTestAccount()` via `POST /api/senders/ethereal`).
2. You can generate multiple independent Ethereal senders, each with its own hourly rate limit.
3. Once an email sends, click **Ethereal Preview** in the Email Detail view (or the preview URL in backend logs) to inspect the rendered HTML and attachments directly on `ethereal.email`.
4. Custom Ethereal/SMTP credentials are also supported via `POST /api/senders`.

### Setting Up Google OAuth & Slack OAuth
* **Google Cloud Console:** Create a Web OAuth 2.0 Client ID and add Authorized Redirect URI: `https://reachinbox-email-scheduler-agwh.onrender.com/api/auth/google/callback`.
* **Slack API (`api.slack.com/apps`):** Create an app → **OAuth & Permissions** → add Bot Token Scope `incoming-webhook` and Redirect URL `<BACKEND_URL>/api/slack/callback` (Slack requires HTTPS; for local dev, point `SLACK_REDIRECT_URI` to a temporary Cloudflare Tunnel or ngrok URL).

---

## Assumptions, Shortcuts & Trade-Offs

1. **Co-located API & BullMQ Worker Process:** For clean single-service deployment on Render's free tier, the BullMQ Worker runs in the same Node.js process as Express. The worker module (`src/queues/emailWorker.ts`) is completely decoupled and can be extracted into a dedicated worker container/service for horizontal scaling with zero architectural changes.
2. **Base64 Attachment Storage in PostgreSQL:** Attachments (capped at 5MB per file, max 5 per batch) are persisted in PostgreSQL rather than local disk or S3 so scheduled emails still deliver their attachments even if an ephemeral cloud container restarts before the scheduled send time. At high scale, this would be swapped for S3/R2 pre-signed storage.
3. **UTC Fixed-Hour Rate-Limit Windows:** Hourly caps reset at the top of each UTC hour (`YYYY-MM-DD-HH`) using atomic Redis counters. A fixed-hour window is O(1) in Redis and easy to reason about when rescheduling overflow to the next hour, trading off against sliding-window precision.
4. **IPv4-First DNS & Per-Send SMTP Connections:** Nodemailer is configured with `family: 4` (and `dns.setDefaultResultOrder('ipv4first')` at startup) without aggressive SMTP connection pooling because Ethereal's free test servers drop parallel pooled TLS handshakes under high concurrency.
5. **Bull Board Access:** `/admin/queues` is exposed directly for effortless recruiter evaluation during review; in a multi-tenant production environment, this route should be gated behind admin RBAC middleware.
6. **Non-Blocking Elasticsearch Sync:** Search indexing runs asynchronously after PostgreSQL writes so search cluster latency or downtime never blocks email scheduling or SMTP dispatch.
7. Render's Free Web Service blocks outbound ports 25/465/587, so port-2525 SMTP is supported alongside Ethereal.
