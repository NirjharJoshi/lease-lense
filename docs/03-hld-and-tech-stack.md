# 03 — High-Level Design (HLD) & Tech Stack

- **Project:** Rent Agreement Red-Flag Scanner (Indian 11-Month Residential Leases)
- **Status:** Updated by ADR-030 (provider data-handling policy)
- **Scope:** Tech Stack, Library Selection, LLM Routing & Provider Data-Handling, Free-Tier Hosting Topology, Edge Trust Boundary, Resilience & Monorepo Layout
- **ADRs Covered:** ADR-013 through ADR-018
- **Depends On:**
  - `docs/01-prd-and-horizon.md` (ADR-001 through ADR-007)
  - `docs/02-data-anatomy-and-seams.md` (ADR-008 through ADR-012)

---

## 1. High-Level System Architecture

The system follows a **stateless, browser-heavy, edge-protected** topology that minimizes backend RAM usage (512 MB ceiling) and prevents app-side document persistence (ADR-002, ADR-008). External LLM provider retention is governed separately by ADR-030 and the user-facing Privacy disclosure.

```mermaid
flowchart TB
    subgraph Browser["User Browser (Cloudflare Pages SPA)"]
        UI["React + TS UI (Vite, Tailwind, shadcn/ui)"]
        Prep["Client Pre-Processor\npdf.js Thumbnails + Canvas EXIF/Compress\n+ Solid Blackout (#000000) page_overrides"]
        TSWidget["Cloudflare Turnstile\n(Invisible Bot Token)"]
        Session["sessionStorage\n(Active ScanReport + JSON Export)"]
    end

    subgraph Edge["Render Free Backend — apps/api (FastAPI, 512 MB RAM)"]
        CORS["Strict Origin CORS +\n15 MB ASGI Body Guard"]
        Verify["Turnstile Server Verification\n(siteverify)"]
        RL["RateLimiter Port\n(UpstashRateLimiter -> In-Memory Fallback)"]
        Bulkhead["Concurrency Bulkhead\nasyncio.Semaphore (MAX=2)\n+ 15-20s Bounded Queue"]
        SSE["Stateless SSE Streamer\n(POST /api/scan -> text/event-stream)"]
    end

    subgraph Core["In-Memory Hexagonal Core — packages/scanner-core"]
        Ext["DocumentExtractor\n(pdfplumber + pypdfium2 + page_overrides)"]
        PII["PiiSanitizer\n(IndianRegexPiiSanitizer)"]
        Stage1["Stage 1: Batched Page Triage"]
        Stage2["Stage 2: Whole-Doc Clause Analysis\n+ Pydantic Guard (Max 1 Fallback Retry)"]
        Quote["Quote Verifier\n(rapidfuzz + visual_unverified)"]
        Rule["RulebookRegistry\n(in_residential_11m_v1)"]
    end

    subgraph External["External Services"]
        CF["Cloudflare Siteverify API"]
        Upstash["Upstash Redis (Free REST)\nSHA256(IP+salt) + Count + 24h TTL"]
        OR["OpenRouter API\nProvider/account policy (no request override)\n(Primary + Secondary Vision Fallback)"]
    end

    UI -. "Silent GET /api/health on load" .-> Edge
    UI --> Prep --> TSWidget
    TSWidget -- "POST /api/scan (multipart + page_overrides + token)" --> CORS
    CORS --> Verify
    Verify --> CF
    Verify --> RL
    RL --> Upstash
    RL --> Bulkhead --> SSE --> Ext
    Ext --> PII --> Stage1 --> OR
    Stage1 --> Stage2 --> OR
    Rule -.-> Stage2
    Stage2 --> Quote --> PII
    Quote -- "SSE stage events + final ScanReport" --> UI
    UI --> Session
```

---

## 2. End-to-End Request Lifecycle (Stateless SSE)

1. **Cold-Start Pre-Warm:** On initial SPA mount, the browser dispatches a non-blocking `GET /api/health` request to Render so the backend wakes while the user selects files and applies blackout redactions. If the user submits before the container is warm, the UI displays a subtle _"Waking up scanner..."_ pill.
2. **Client-Side Prep (Zero-Retention First Line):**
   - Photos (`JPG`/`PNG`) and PDFs (`pdf.js` lazy thumbnails) are reviewed in-browser.
   - Users optionally draw `#000000` solid blackout rectangles; only modified PDF pages are rasterized into `page_overrides[page_num]` so untouched digital PDF pages stay on the fast text path (ADR-008).
   - Native Canvas applies EXIF auto-rotation, high-quality resizing (~1600–1800 px max edge), and JPEG compression (~0.85) before upload.
3. **Edge Admission & Trust Boundary:**
   - Strict CORS check against the Cloudflare Pages production origin.
   - Streaming ASGI body-size middleware aborts requests exceeding **15 MB** before buffering into RAM.
   - Server-side Cloudflare Turnstile `siteverify` validates the invisible bot token.
   - `RateLimiter` checks and increments the daily quota for `SHA256(client_ip + daily_salt)`.
4. **Concurrency Bulkhead & SSE Streaming (`POST /api/scan`):**
   - Response opens immediately as `text/event-stream` (`sse-starlette`) with periodic keep-alive heartbeats to prevent mobile/proxy idle drops.
   - Request acquires a slot from `asyncio.Semaphore(MAX_CONCURRENT_SCANS)` (default `2`). If busy, it emits a `queued` status event and waits up to **15–20 seconds**; if still unavailable, it terminates cleanly with a retryable busy status (`503 Retry-After` semantics).
5. **In-Memory `scanner-core` Execution:**
   - `validating` → Magic-byte & page-count cap validation (max 12–15 pages).
   - `extracting` → Per-page hybrid extraction (`pdfplumber` text + Markdown tables for clean digital pages; `pypdfium2` image rasterization for scanned, garbled, annotation/strikethrough-flagged, or redacted pages; `page.flush_cache()` after every page).
   - `triaging_pages` → Stage 1 single batched multimodal call across all pages; drops non-lease pages (selfies, IDs, blank sheets) and emits notice; aborts cleanly if 0 valid lease pages remain.
   - `analyzing_clauses` → Stage 2 single whole-document structured LLM call using `in_residential_11m_v1`, validated via Pydantic v2 (max 1 automatic retry on configured fallback model if malformed).
   - `verifying_quotes` → `rapidfuzz` quote check on text pages (`verified` / `unverified`), honest `visual_unverified` tagging on image pages, and final output PII regex scrub.
   - `done` → Final versioned `ScanReport` streamed to client; `finally:` block explicitly clears in-memory byte buffers and triggers cleanup.
6. **Client Persistence:** Frontend saves the active `ScanReport` strictly in browser `sessionStorage` with one-click **"Clear Scan"** and **"Download Report JSON"**.

---

## 3. Library-First Tech Stack & Licensing

**Guiding Principle:** Prefer mature, permissive open-source libraries over custom code whenever they cover both NOW and Future Horizon needs.

### 3.1 Frontend (SPA — Cloudflare Pages)

| Concern                     | Chosen Library / Tool                                     | License    | Role & Rationale                                                                                      |
| --------------------------- | --------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------- |
| **Core Framework**          | React 18+ & TypeScript (Vite)                             | MIT        | Fast static SPA builds, zero unnecessary SSR overhead for a stateless client-heavy scanner.           |
| **Routing**                 | `react-router-dom`                                        | MIT        | Standard client-side routing for scan, report, privacy/disclaimer, and future V1.1 diff views.        |
| **Styling & UI Kit**        | Tailwind CSS + `shadcn/ui` + `lucide-react`               | MIT / ISC  | Accessible, mobile-first components without lock-in.                                                  |
| **PDF Preview & Redaction** | `pdfjs-dist`                                              | Apache-2.0 | Lazy client-side PDF page thumbnails and selective rendering for `#000000` blackout `page_overrides`. |
| **File Upload UX**          | `react-dropzone`                                          | MIT        | Battle-tested drag-and-drop, MIME filtering, and file-size validation on desktop & mobile.            |
| **Runtime Validation**      | `zod`                                                     | MIT        | Strict validation of incoming SSE `ScanReport` payloads and imported JSON reports (V1.1 Diff ready).  |
| **Bot Challenge**           | Cloudflare Turnstile Widget (`@marsidev/react-turnstile`) | MIT        | Invisible frictionless bot token generation.                                                          |

### 3.2 Backend (Python 3.12+ via `uv` — Render Free)

| Concern                         | Chosen Library / Tool                   | License                   | Role & Rationale                                                                                                                                                             |
| ------------------------------- | --------------------------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Package & Workspace Manager** | `uv` (strictly enforced)                | Apache-2.0 / MIT          | Fast deterministic lockfiles (`uv.lock`) and clean multi-package workspace separation.                                                                                       |
| **API & Streaming**             | `fastapi` + `uvicorn` + `sse-starlette` | MIT / BSD                 | Async HTTP edge, OpenAPI generation, and native SSE streaming with heartbeats.                                                                                               |
| **Contracts & Validation**      | `pydantic` v2                           | MIT                       | Canonical `ScanReport` schema validation, LLM structured output enforcement, and settings typing.                                                                            |
| **Digital PDF Text & Tables**   | `pdfplumber`                            | MIT                       | Layout-aware text and structured table extraction (inventory lists, deposit/escalation schedules). Bounding-box filtering prevents duplicating table text inside body prose. |
| **Scanned PDF Rendering**       | `pypdfium2`                             | Apache-2.0 / BSD-3-Clause | Chrome's C++ PDFium engine via prebuilt wheels; fast, low-RAM per-page rasterization with zero OS Poppler/OpenCV dependencies.                                               |
| **LLM Client**                  | `openai` (official Python SDK)          | Apache-2.0                | Pointed at OpenRouter's OpenAI-compatible endpoint (`base_url`); the MVP sends no request-level ZDR or data-collection overrides.                                            |
| **Quote Verification**          | `rapidfuzz`                             | MIT                       | Fast C++-backed fuzzy string matching for Day-1 server-side verbatim quote verification (ADR-009).                                                                           |
| **Rate Limit Store**            | `upstash-redis`                         | MIT                       | Stateless HTTP/REST Redis client — immune to broken TCP pools across Render sleep/wake cycles.                                                                               |
| **HTTP Client**                 | `httpx`                                 | BSD-3-Clause              | Async Turnstile `siteverify` requests and clean timeout control.                                                                                                             |

### 3.3 License & Monetization Posture

- **Repository License (NOW):** **MIT License**. Using `pdfplumber` (MIT) + `pypdfium2` (Apache-2.0/BSD) avoids AGPL-3.0 copyleft obligations (`PyMuPDF`), keeping the open-source repo permissive for contributors and future commercial/SaaS optionality.
- **Monetization (FUTURE HORIZON):** Google AdSense / ad networks are explicitly deferred to **Future Horizon** so MVP remains free of third-party ad trackers and maximizes tenant privacy trust.

---

## 4. LLM Provider, Model Routing & Provider Data Handling

- **Provider Gateway:** **OpenRouter**. The MVP uses the service-managed key through `LlmKeyResolver`; per-user BYOK is deferred to V2.
- **MVP External Data Handling (ADR-030):** Requests do not inject `provider.zdr` or `provider.data_collection` flags. OpenRouter and the selected model handle scan content according to the applicable provider/account/model policies and key permissions. The MVP does not give tenants control over those settings and makes no app-enforced ZDR guarantee.
- **Privacy Disclosure:** The Privacy page must explain that processed lease content is sent to OpenRouter under the service-managed key and that provider-side retention/data-use is outside Lease Lense's control. App-side zero-persistence remains a separate invariant (ADR-002/011). Review the service account's settings, but do not claim request-level or model-level ZDR enforcement.
- **Two-Stage ENV-Configurable Routing:**

| Pipeline Stage                    | ENV Config Keys                                 | Default MVP Tier                                                                                | Purpose                                                                                                                  |
| --------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Stage 1 (Batched Page Triage)** | `STAGE1_MODEL_PRIMARY`, `STAGE1_MODEL_FALLBACK` | Ultra-cheap Fast Vision (e.g., Gemini Flash-Lite / GPT-5 mini class)                            | Classifies all uploaded pages in a single call to drop selfies, IDs, bills, and blanks.                                  |
| **Stage 2 (Whole-Doc Analysis)**  | `STAGE2_MODEL_PRIMARY`, `STAGE2_MODEL_FALLBACK` | **Lean Fast-Vision Tier** (e.g., Gemini Flash / GPT-5 mini class; typically ~₹0.50–₹2 per scan) | Whole-document red-flag detection, missing-clause detection, handwriting warnings, and multi-channel negotiation drafts. |

_(Heavier frontier reasoning models can be swapped in via ENV config or user-supplied BYOK keys in Future Horizon without code changes.)_

- **Structured Output & Malformed JSON Guard:**
  - Stage 2 responses are validated immediately against the canonical Pydantic v2 `ScanReport` schema.
  - On JSON/schema validation failure, `scanner-core` performs **at most 1 automatic retry** routed to `STAGE2_MODEL_FALLBACK`. Provider data-handling policy remains determined by OpenRouter/account/model settings; retries do not change or claim a ZDR guarantee. If the retry also fails validation, the backend emits a clean SSE error event without leaking raw model text.

---

## 5. Hosting Topology, Free-Tier Constraints & Concurrency Bulkhead

| Layer             | Host / Service       | Tier & Hard Limits                                                           | Architectural Mitigation                                                                                                                                                                                                    |
| ----------------- | -------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Frontend**      | Cloudflare Pages     | Free static hosting, global CDN                                              | Path-filtered deploys (`frontend/**`), zero serverless payload dependency.                                                                                                                                                  |
| **Backend API**   | Render Web Service   | Free (512 MB RAM, 0.1 CPU, 15-min idle spin-down, 750 shared free hrs/month) | Supports 15 MB multipart uploads + SSE (avoiding Vercel Hobby's 4.5 MB cap). No 24/7 or self-ping cron (preserves 750-hr workspace budget and Render policy compliance); uses FE silent `/api/health` warm-up on page load. |
| **Rate-Limit KV** | Upstash Redis        | Free REST tier (500K commands/mo)                                            | Lightweight REST calls; wrapped behind a thin `RateLimiter` interface for 1-file provider swaps (e.g., Cloudflare KV or self-hosted Redis later).                                                                           |
| **Bot Shield**    | Cloudflare Turnstile | Free tier                                                                    | Invisible frontend widget + mandatory backend `siteverify`.                                                                                                                                                                 |

### 5.1 512 MB RAM Concurrency Bulkhead

A peak 15-page hybrid PDF scan can consume roughly 120–180 MB RAM during extraction and base64 encoding. To prevent container OOM kills that would drop all active SSE streams:

- `apps/api` enforces an `asyncio.Semaphore` capped by `MAX_CONCURRENT_SCANS` (default: `2`, ENV-configurable).
- Incoming requests beyond the active cap enter a **bounded queue** with a **15–20 second** acquisition timeout (`SCAN_QUEUE_TIMEOUT_SECONDS`), receiving an SSE `queued` event (_"Scanner is busy, waiting for a slot..."_).
- If no slot opens within the timeout, the server returns a clean busy error with `Retry-After` guidance rather than buffering unbounded payloads in memory.

---

## 6. Edge Trust Boundary & Dependency Failure Matrix

### 6.1 Three-Part Edge Trust Boundary

1. **Mandatory Server-Side Turnstile Verification:** Blocks direct automated scripts targeting the Render URL directly.
2. **Swappable `RateLimiter` Adapter (`UpstashRateLimiter`):** Stores only `SHA256(client_ip + daily_salt)` → daily scan counter with 24h TTL. Never stores raw IP addresses or document data.
3. **Strict CORS & Streaming Body-Size Guard:** Allows only the configured Cloudflare Pages origin(s) and rejects payloads above `MAX_UPLOAD_BYTES` (15 MB) at the ASGI layer before parsing multipart bodies into RAM.

### 6.2 Graceful Degradation & Failure Modes

| Failure Scenario                                                           | System Behavior                                                                                                                                          | User Experience                                                                                                             |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| **Upstash Redis unreachable or quota hit**                                 | Falls back to an in-memory **stricter emergency rate limiter** (e.g., `1 scan / hashed-IP / hour`) and emits a structured warning log. Never fails open. | Normal single scans continue working; abuse/wallet exposure stays bounded.                                                  |
| **Primary model returns `429`/`503` or timeout**                           | The client retries once on the configured fallback model; provider handling follows OpenRouter/account/model policies.                                   | Transparent recovery when the provider is available; otherwise a generic retryable LLM-provider error.                      |
| **Provider/model is unavailable or rejects the request**                   | No ZDR-specific downgrade or routing behavior is imposed by the app; generic upstream errors are returned without raw provider or lease content.         | Clean retryable SSE error; provider-side privacy settings remain outside the app's control.                                 |
| **Stage 2 returns invalid JSON / schema mismatch**                         | Max 1 automatic retry against `STAGE2_MODEL_FALLBACK`.                                                                                                   | Seamless recovery, or clean retryable SSE error if second attempt fails.                                                    |
| **Scanned/garbled PDF page or digital strikethrough/annotations detected** | `HybridPdfImageExtractor` auto-routes _only that page_ to `pypdfium2` image mode for Vision LLM inspection.                                              | Preserves ADR-004 handwriting/strikethrough detection and table accuracy without wasting Vision tokens on clean text pages. |
| **Concurrency bulkhead saturated > 15–20s**                                | Bounded queue times out cleanly without touching `scanner-core`.                                                                                         | Clean busy response with retry guidance.                                                                                    |

---

## 7. Monorepo, `uv` Workspace & Local Docker Topology

A single MIT-licensed Git monorepo simplifies open-source onboarding, keeps documentation synced with code, and enforces hexagonal isolation between HTTP delivery and core analysis (ADR-012).

```text
rent-redflag-scanner/
├── frontend/                       # React + TS + Vite SPA (Cloudflare Pages root)
│   ├── .env.example                # Public Vite settings only
│   ├── src/
│   ├── package.json
│   └── Dockerfile.dev
├── backend/
│   ├── .env.example                # Backend-only settings and credentials
│   ├── pyproject.toml              # uv workspace root
│   ├── uv.lock                     # Single deterministic Python lockfile
│   ├── packages/
│   │   └── scanner-core/           # Transport-agnostic engine (ZERO FastAPI/HTTP imports)
│   │       ├── pyproject.toml
│   │       └── src/scanner_core/   # Ports, hybrid extractor, PII sanitizer, rulebooks, LLM pipeline
│   └── apps/
│       └── api/                    # Render deploy target (FastAPI, Turnstile, RateLimiter, SSE)
│           ├── pyproject.toml
│           ├── Dockerfile          # Production slim Python + uv image for Render
│           └── src/api/
├── docs/                           # Architecture & ops docs (01 through 06)
├── docker-compose.yml              # One-command local dev (FE + BE + optional local Redis/mock toggle)
├── LICENSE                         # MIT License
└── AGENTS.md                       # AI coding agent invariants & doc map
```

- **Path-Filtered Deployments:** Cloudflare Pages triggers builds only on `frontend/**` changes; Render triggers builds only on `backend/**` changes.
- **Local Development Parity:** Root `docker-compose.yml` spins up the Vite frontend and FastAPI backend together (supporting Turnstile test keys and an in-memory or local Redis toggle for offline/contributor testing).

---

## 8. Zero-PII Observability & Cost Controls

- **Structured Zero-PII Stdout Logging:** Every scan emits a single structured JSON summary log line to stdout (captured by Render logs) containing **only safe operational telemetry**:
  - **Allowed fields:** `timestamp`, `scan_id` (UUID), `stage_timings_ms`, `input_mime_summary`, `total_pages`, `text_pages`, `image_pages`, `skipped_pages_count`, `stage1_model`, `stage2_model`, `prompt_tokens`, `completion_tokens`, `fallback_triggered`, `rate_limit_backend` (`upstash` | `memory_fallback`), `outcome` (`success` | `aborted_no_lease` | `error`), `error_code`.
  - **Strictly Forbidden fields:** Raw IP addresses, filenames, extracted lease text, verbatim quotes, negotiation drafts, Turnstile tokens, or any PII matches.
- **Hard Spend Cap (Mandatory Guardrail):** Configure a strict monthly dollar spend limit directly on the owner's OpenRouter API key so even a worst-case abuse spike cannot cause runaway billing.

---

## 9. Architecture Decision Records (Round 3 — ADR-013 through ADR-018)

| ADR ID                           | Locked Decision                                                                                                                                | Why We Chose It                                                                                                                                                                                                                                                                           | Explicitly Rejected Alternatives                                                                                                                                                                         |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ADR-013**                      | **Library-First Stack (`React + TS` FE, `Python + uv + FastAPI` BE), `pdfplumber` + `pypdfium2`, MIT License (NOW), AdSense (Future Horizon)** | Maximizes mature library support, accurately handles digital text + tables + scanned PDF rendering within 512 MB RAM, keeps the open-source license cleanly MIT, and avoids ad trackers in MVP.                                                                                           | `PyMuPDF` (AGPL-3.0 copyleft conflicts with MIT license); `pypdf` alone (weak table extraction + no scanned-page rasterization); TypeScript-only backend; Next.js SSR.                                   |
| **ADR-014**                      | **Cloudflare Pages (FE) + Render Free (BE) + Silent `/api/health` Warm-Up**                                                                    | Meets ₹0 infra constraint, natively supports 15 MB multipart uploads + SSE, avoids Render's 750 free hrs/month exhaustion and outbound-ping policy risks, and hides most cold-start latency behind file selection/redaction.                                                              | Vercel Hobby for backend (4.5 MB request body cap breaks 15 MB uploads); Cloud Run (requires linked billing card); 14-minute backend self-ping or 24/7 external cron (burns ~744/750 shared free hours). |
| **ADR-015 (updated by ADR-030)** | **OpenRouter Owner-Key Routing, ENV-Driven Lean Fast-Vision Defaults & 1-Retry Schema Guard**                                                  | Keeps owner API spend bounded, uses ENV-configured primary/fallback models, and prevents malformed JSON crashes via one fallback retry. The MVP does not inject request-level ZDR or data-collection settings; provider/account/model policy applies and must be disclosed.               | Hardcoded model IDs; heavier frontier reasoning models as MVP default; app claims of provider-side retention guarantees without BYOK/control.                                                            |
| **ADR-016**                      | **Stateless SSE `POST /api/scan` + `asyncio.Semaphore` Bounded Concurrency Queue**                                                             | Eliminates server job-queue/DB state, prevents mobile/proxy timeouts with live progress & heartbeats, and protects the 512 MB Render container from concurrent OOM crashes via `MAX_CONCURRENT_SCANS=2` + 15–20s wait queue.                                                              | Synchronous blocking JSON `POST` (poor wait UX + timeout risk); uncapped concurrent scans (512 MB OOM risk); immediate fail-fast `503` without short wait queue.                                         |
| **ADR-017**                      | **3-Part Edge Trust Boundary + Swappable `RateLimiter` with Stricter In-Memory Fallback**                                                      | Blocks direct-to-Render script abuse via server-side Turnstile `siteverify`, keeps CORS and 15 MB body limits at ASGI edge, isolates Upstash REST behind a 1-file swappable interface, and degrades safely to a strict in-memory emergency cap (e.g., 1 scan/IP/hr) if Upstash goes down. | Client-only bot checks; failing open when Redis is unreachable (exposes owner API key); hard-coding Upstash calls inside route handlers.                                                                 |
| **ADR-018**                      | **Single MIT Monorepo (`uv` Workspace + `docker-compose.yml`) & Zero-PII Stdout Observability + OpenRouter Spend Cap**                         | Simplifies open-source contribution, enforces `scanner-core` transport decoupling (ADR-012), enables path-filtered dual deploys + one-command local dev, and maintains strict ADR-002 zero-PII logging without extra third-party SaaS overhead in MVP.                                    | Two separate Git repositories (higher maintenance & contract drift); Sentry in MVP (extra PII scrubbing audit overhead); logging request/document payloads for debugging.                                |
