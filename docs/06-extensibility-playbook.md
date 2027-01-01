# Extensibility & Evolution Playbook

- **Document:** `docs/06-extensibility-playbook.md`
- **Status:** FINAL (Consolidated across Rounds 1–5)
- **Covers:** Round 1 Horizon traceability, permanent non-goals, NEXT (V1.1) blueprint, and FUTURE HORIZON extension recipes across `ADR-001` through `ADR-029`
- **Upstream References:** `docs/01-prd-and-horizon.md`, `docs/02-data-anatomy-and-seams.md`, `docs/03-hld-and-tech-stack.md`, `docs/04-lld-and-contracts.md`, `docs/05-engineering-ops.md`

---

## 1. Round 1 Horizon Traceability & Permanent Red Lines (`docs/01`)

Round 1 (`docs/01-prd-and-horizon.md`) defines **what** moves to `NEXT` / `FUTURE HORIZON` and **what stays permanently out of scope**. Rounds 2–5 define the technical seams that make those transitions incremental rather than rewrites.

### 1.1 Horizon-to-Playbook Traceability

| Horizon            | Capability (`docs/01`)                                                                           | Governing ADRs                             | Implementation Recipe |
| ------------------ | ------------------------------------------------------------------------------------------------ | ------------------------------------------ | --------------------- |
| **NEXT (V1.1)**    | Revised-Agreement Diff (Original vs. Revised lease comparison)                                   | `ADR-010`, `ADR-020`                       | Section 3             |
| **FUTURE HORIZON** | Multi-document reuse (PG, commercial leases, offer letters, freelance contracts)                 | `ADR-003`, `ADR-012`                       | Section 4.1           |
| **FUTURE HORIZON** | Hindi, regional, and bilingual Indian lease support                                              | `ADR-006`, `ADR-008`, `ADR-022`            | Section 4.2           |
| **FUTURE HORIZON** | Structured extraction of handwritten margin edits (beyond Detect & Warn)                         | `ADR-004`, `ADR-008`, `ADR-021`            | Section 4.3           |
| **FUTURE HORIZON** | Bring Your Own Key (BYOK) for power users                                                        | `ADR-005`, `ADR-012`, `ADR-015`            | Section 4.4           |
| **FUTURE HORIZON** | Opt-in user accounts, encrypted scan vault, optional Lease Snapshot metadata & renewal reminders | `ADR-001`, `ADR-002`, `ADR-007`, `ADR-011` | Section 4.5           |
| **FUTURE HORIZON** | Alternate delivery surfaces (CLI, WhatsApp / Telegram bots, agent tools)                         | `ADR-001`, `ADR-012`, `ADR-026`            | Section 4.6           |
| **FUTURE HORIZON** | AdSense / ethical sponsorships to offset owner LLM costs                                         | `ADR-013`, `ADR-018`                       | Section 4.7           |
| **FUTURE HORIZON** | Infrastructure & concurrency scaling beyond Render Free 512 MB                                   | `ADR-014`, `ADR-016`, `ADR-029`            | Section 4.8           |

### 1.2 Permanent Non-Goals & Product Red Lines

Deferred capabilities are _not_ open invitations to drift into regulated legal-tech. Unless a formal product pivot and legal compliance review are explicitly approved, extension PRs must **not** introduce:

- **Legal Advice or Attorney Substitution:** Every surface must retain the non-intrusive legal disclaimer; output stays informational risk flagging and polite negotiation wording.
- **Legally Binding Lease Generation:** The tool suggests clause-level negotiation edits rather than authoring enforceable full-length contracts.
- **Stamp Duty, e-Registration, or Aadhaar e-Sign:** No state stamp-duty calculators, government portal integrations, or Aadhaar e-Sign / KYC verification flows.
- **Severity Scale Pollution (`ADR-007`):** Do not reintroduce `"Info"` findings into `findings[]`. Neutral lease facts (rent, deposit, dates) belong strictly in a separate additive metadata block (Section 4.5), keeping `findings[]` purely `High` / `Medium` / `Low`.

---

## 2. Architectural Seams Map

MVP ships lean and stateless while isolating high-churn capabilities behind 6 explicit `Protocol` ports (`ADR-012`, `ADR-017`). Planned evolutions swap or extend adapters behind these seams without rewriting core orchestration.

| Layer          | Port (`Protocol`)   | NOW (MVP Adapter)                                                                         | NEXT / FUTURE HORIZON Adapter                                                   | Blast Radius                                            |
| -------------- | ------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `scanner-core` | `DocumentExtractor` | `HybridPdfImageExtractor` (`pdfplumber` + `pypdfium2` + `page_overrides`)                 | `MultilingualVisionExtractor` (Hindi/regional/bilingual), `DocxExtractor`       | Single adapter + extraction unit tests                  |
| `scanner-core` | `PiiSanitizer`      | `IndianRegexPiiSanitizer` (Verhoeff checksum, PAN, mobile, PSP UPI, context Bank A/C)     | `NerHybridPiiSanitizer`, script-aware Indic sanitizer, domain-specific maskers  | Single adapter + false-positive/log-leak tests          |
| `scanner-core` | `RulebookRegistry`  | `in_residential_11m_v1` (code-first typed module, 12 `clause_category` enums)             | `in_pg_v1`, `in_commercial_v1`, `in_offer_letter_v1`, `freelance_v1`            | New rulebook module + eval fixtures + `contracts/` sync |
| `scanner-core` | `LlmKeyResolver`    | `EnvOwnerKeyResolver` (server OpenRouter key + ENV models; no request-level ZDR override) | `ByokUserKeyResolver` (per-request user API key and provider-policy disclosure) | Resolver adapter + API header handling                  |
| `scanner-core` | `ReportStore`       | `NoOpReportStore` (strict zero-retention no-op)                                           | `EncryptedVaultStore` (opt-in account vault, history, renewal reminders)        | Store adapter + opt-in auth routes in `apps/api`        |
| `apps/api`     | `RateLimiter`       | `UpstashRateLimiter` + `InMemoryEmergencyRateLimiter` fallback                            | `CloudflareKvRateLimiter`, `RedisRateLimiter`, `TieredSaasQuotaLimiter`         | Single edge module (`apps/api`)                         |

---

## 3. NEXT (V1.1) Blueprint: Revised-Agreement Diff

When a landlord returns a revised draft after negotiations, tenants need to verify whether flagged traps were fixed without introducing new ones. The MVP `ScanReport` v1.0 schema (`ADR-010`, `ADR-020`) already carries every required join key (`schema_version`, `scan_id`, `rulebook_id`, `rulebook_version`, `findings[].clause_category`, `findings[].finding_type`, `findings[].severity`).

### Phase 1 (Zero-Backend, Privacy-Preserving Client Diff)

1. **Inputs:** User uploads their previously downloaded baseline `ScanReport` JSON (`original_report.json`) alongside either a second downloaded JSON or a freshly scanned revised lease (`revised_report.json`).
2. **Pre-Flight Compatibility Check (Frontend `Zod`):**
   - Validate both payloads against `ScanReport` schema (`schema_version` major version `1.x`).
   - Require matching `rulebook_id` (display a non-blocking warning if `rulebook_version` differs).
3. **Deterministic Category-Level Diff Algorithm (Pure TypeScript in `frontend/src/lib/diff/`):**
   - Group findings in both reports by `(clause_category, finding_type)`.
   - Classify each item into one of five states:

| Diff State             | Match Condition                                                       | UI Treatment                           |
| ---------------------- | --------------------------------------------------------------------- | -------------------------------------- |
| **`resolved`**         | Present in Original, absent in Revised                                | Green badge ("Fixed in revised draft") |
| **`improved`**         | Present in both, severity dropped (e.g., `High` -> `Medium` or `Low`) | Teal badge ("Risk reduced")            |
| **`unchanged`**        | Present in both, same severity and materially similar quote           | Amber badge ("Still needs attention")  |
| **`regressed`**        | Present in both, severity increased (e.g., `Medium` -> `High`)        | Red badge ("Worsened")                 |
| **`newly_introduced`** | Absent in Original, present in Revised                                | Red badge ("New trap added")           |

4. **Carry Forward Reliability Warnings:** Propagate any `handwriting_warnings[]` or `skipped_pages[]` from the revised scan so a missing finding caused by a skipped or blurry page is not misread as `resolved`.

### Phase 2 (Optional LLM Semantic Clause Diff — Only If Needed)

- If same-category clauses are partially edited without changing severity, add an optional stateless endpoint `POST /api/diff-summary` accepting **only** the two PII-scrubbed `ScanReport` JSONs (no raw PDFs re-uploaded) to generate a concise plain-English delta summary.

---

## 4. Future Horizon Extension Playbooks

### 4.1 Adding a New Document Type / Rulebook (`in_pg_v1`, `in_commercial_v1`, `in_offer_letter_v1`)

**Goal:** Reuse the extraction, PII scrubbing, SSE streaming, and quote verification pipeline for adjacent Indian agreements without branching core orchestration.

1. **Create Typed Rulebook Module (`packages/scanner-core/src/rulebooks/<rulebook_id>.py`):**
   - Define `rulebook_id` (e.g., `"in_pg_v1"`), `rulebook_version` (`"1.0.0"`), Stage 1 triage criteria, `clause_category` enum, required safeguard list (for `missing_clause` checks), and Stage 2 rubric prompt.
   - Register the module in `RulebookRegistry`.
2. **Contract Strategy (`ScanReport` Schema):**
   - Keep `rulebook_id` as an explicit discriminator in `ScanReport` and the `POST /api/scan` multipart field (`rulebook_id`, defaulting to `"in_residential_11m_v1"` for backward compatibility).
   - Scope `clause_category` validation to the active rulebook's enum and run `make sync-contracts` to update `contracts/*.schema.json` and frontend `Zod` schemas.
3. **Add Synthetic Eval Pack:** Add at least 4 MIT-safe synthetic fixtures (`traps`, `clean_0_findings`, `missing_clauses`, `prompt_injection`) under `backend/tests/fixtures/<rulebook_id>/` and verify via `uv run pytest -m live_eval`.
4. **Frontend Wiring:** Add a document-type selector on the upload screen sending `rulebook_id` in `multipart/form-data` and mapping category labels/badges in the report viewer.

---

### 4.2 Adding Hindi / Regional / Bilingual Document Support (`ADR-006`)

**Goal:** Expand beyond English-only leases without degrading extraction reliability or breaching the 512 MB container ceiling.

1. **Extraction (`DocumentExtractor` Swap):**
   - Do **not** bundle heavy local OCR engines (Tesseract/EasyOCR/PaddleOCR) inside the 512 MB Render Free container—they risk OOM kills (`ADR-008`, `ADR-029`).
   - Implement `MultilingualVisionExtractor` to route non-Latin or legacy-font Devanagari/regional PDF pages directly to `pypdfium2` 150 DPI Vision LLM pages via the configured provider/account policy, or offload OCR to a separate higher-memory worker tier if moving off Render Free.
2. **Stage 1 Triage Update:**
   - Parameterize allowed scripts/languages (`accepted_languages: list[str]`) so Stage 1 accepts `hi` / regional scripts instead of dropping them as `non_english`.
3. **PII & Quote Verification Upgrades:**
   - Extend `PiiSanitizer` to normalize regional numerals (e.g., Devanagari `०-९` -> ASCII digits) before checksum/PAN/mobile matching, plus localized bank-account keywords.
   - Apply Unicode NFC normalization before `rapidfuzz.fuzz.partial_ratio` matching on clean Unicode digital text pages; vision-routed regional pages retain `quote_status="visual_unverified"`.
4. **Output Language:** Keep JSON keys in English; optionally accept `output_language` (`"en"` | `"hi"` | `"hinglish"`) for `summary`, `negotiation_edits`, and `outreach_drafts`.

---

### 4.3 Evolving Handwritten Margin & Strikethrough Handling (`ADR-004`)

**Goal:** Move beyond MVP's **Detect & Warn** posture if users later want structured summaries of pen-written margin edits and crossed-out rent/deposit terms.

1. **Model & Routing Strategy:**
   - Keep `ADR-021`'s deterministic strikethrough/annotation router to send affected pages to `pypdfium2` Vision images (optionally raising DPI from 150 to 200 only on flagged pages if memory headroom permits under `make stress-512m`).
   - Route flagged pages to a higher-accuracy Vision model via `STAGE2_MODEL_*` env config rather than adding local handwriting OCR libraries; the configured provider/account policy applies.
2. **Additive Schema Extension (`schema_version="1.2.0"`):**
   - Extend `handwriting_warnings[]` with optional fields (`printed_text_crossed_out`, `handwritten_replacement`, `requires_manual_check: true`) rather than silently mutating printed clause quotes.
3. **Safety Cap:** Keep `overall_confidence` capped below `"high"` whenever handwritten modifications affect financial or notice terms, reminding tenants to verify physical initials next to pen edits.

---

### 4.4 Adding Bring Your Own Key (BYOK) (`ADR-005`)

**Goal:** Let power users supply their own OpenRouter (or compatible) API key, capping owner spend exposure and allowing each key owner to manage their provider/account privacy settings. Do not promise provider-side zero retention unless the user's selected provider policy actually supplies it.

1. **Implement `ByokUserKeyResolver` (`scanner-core`):**
   - Resolves API key and optional model override from an ephemeral `ScanRequestContext` passed into `scanner-core` rather than reading `os.environ`.
   - Falls back to `EnvOwnerKeyResolver` when no user key is provided.
2. **Edge Transport & Security (`apps/api`):**
   - Accept the user key strictly via HTTPS request header (`X-OpenRouter-Key`)—never in URL query params or multipart fields that could appear in proxy logs.
   - Confirm the key is excluded from the structured JSON log allowlist (`ADR-029`) and cleared in `finally`.
   - Do not inject request-level `provider.zdr` or `provider.data_collection` overrides. Explain that the key owner manages provider/account privacy settings and that provider/model retention is governed by their terms; obtain clear user acknowledgment before sending a document to an external LLM.
3. **Frontend Storage:** Store the key in `sessionStorage` by default (optional `localStorage` only behind an explicit "Remember on this device" checkbox) with a one-click **Forget Key** action.
4. **Rate-Limit Adjustment:** Keep Turnstile verification and `asyncio.Semaphore` concurrency guards active for BYOK requests (to protect backend CPU/RAM), while granting higher daily request limits in `RateLimiter`.

---

### 4.5 Adding User Accounts, Encrypted Scan Vault, Optional Lease Snapshot Metadata & Renewal Reminders (`ADR-001`, `ADR-002`, `ADR-007`)

**Goal:** Support returning users who opt in to saved scan history, V1.1 diff tracking, key-term snapshots, and lease expiry reminders—while keeping anonymous zero-login scanning as the default path.

1. **Preserve Anonymous Default (`ADR-001`, `ADR-002`):**
   - Unauthenticated scans continue routing through `NoOpReportStore` with zero server persistence.
2. **Auth Boundary (`apps/api` Only):**
   - Add OAuth/passkey/magic-link authentication strictly in `apps/api` middleware (e.g., Supabase Auth, Clerk, or Auth.js). Never import auth SDKs into `packages/scanner-core`.
3. **Implement `EncryptedVaultStore` (`ReportStore` Port):**
   - Persist **only** PII-scrubbed `ScanReport` JSON (avoid storing raw uploaded PDFs/images unless scoped under a separate security/privacy review).
   - Apply application-level envelope encryption (per-user DEK wrapped by a KMS/master key) before writing to Postgres/object storage, paired with hard user-triggered deletion (`DELETE /api/reports/{scan_id}` and full account wipe).
4. **Optional Lease Snapshot Metadata & Renewal Reminders (`ADR-007` Compatible):**
   - Introduce an optional additive top-level field `lease_metadata: LeaseMetadata | null = None` in `schema_version="1.1.0"` (e.g., `lease_start_date`, `lease_end_date`, `notice_period_days`, `lock_in_end_date`, `monthly_rent_inr`, `security_deposit_inr`).
   - Keeping key terms in `lease_metadata` powers both a future "Lease Snapshot" summary card and renewal/notice reminders without adding `"Info"` clutter to `findings[]`.
   - Dispatch scheduled reminders via an external cron runner (e.g., Cloudflare Cron / Trigger.dev) so the Render web container does not need to stay awake 24/7.

---

### 4.6 Adding New Delivery Surfaces (CLI, WhatsApp / Telegram Bot, Agent Tool)

**Goal:** Ship a terminal CLI or messaging bot without duplicating extraction, sanitization, or prompt logic.

1. **Monorepo Expansion:** Add sibling entrypoints under `backend/apps/`:
   ```text
   backend/
   ├── packages/scanner-core/   # Shared domain engine (zero HTTP/bot imports)
   ├── apps/api/                # FastAPI web edge
   ├── apps/cli/                # Typer/Click local CLI importing scanner-core
   └── apps/bot/                # WhatsApp/Telegram webhook worker importing scanner-core
   ```
2. **Transport Mapping:**
   - **CLI (`apps/cli`):** Reads local PDF/images, uses `EnvOwnerKeyResolver` (user's own key), prints a terminal summary or writes `ScanReport` JSON. Requires no Turnstile, CORS, or Upstash dependencies.
   - **WhatsApp / Telegram Bot (`apps/bot`):** Downloads media in memory into `scanner-core`, enforces per-chat rate limits via the `RateLimiter` port (keyed by `SHA256(chat_id + salt)`), replies with top red flags and copy-paste negotiation messages, and clears media buffers in `finally`.
3. **Guardrail Preservation:** Extend `FORBIDDEN_CORE_IMPORTS` in `test_architecture_boundaries.py` (`ADR-026`) so `typer`, `click`, or bot SDKs cannot leak into `packages/scanner-core`.

---

### 4.7 Monetization Seam (AdSense / Ethical Sponsorships)

**Goal:** Offset owner OpenRouter spend in the Future Horizon without eroding privacy trust or mobile UX.

1. **Strict Frontend Isolation:**
   - Keep ad scripts strictly inside `frontend` behind a feature flag (`VITE_ADS_ENABLED=false` in MVP).
   - Render ad slots only in dedicated non-document containers (e.g., below the report summary or footer)—never overlapping the blackout redaction canvas, upload dropzone, or legal disclaimer.
2. **Privacy & CSP Hygiene:**
   - Default to non-personalized ad requests and verify that zero document text, filenames, or report findings leak into URLs, page titles, or ad-targeting metadata.
   - Update Cloudflare Pages `_headers` Content-Security-Policy cleanly only when `VITE_ADS_ENABLED=true`.

---

### 4.8 Infrastructure & Concurrency Scaling

**Goal:** Outgrow Render Free 512 MB smoothly if organic traffic exceeds MVP limits.

| Bottleneck Trigger            | Symptom in Telemetry (`ADR-029`)                         | Migration Step                                                                                                                                                                    |
| ----------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frequent queue timeouts       | Rising `error_code="QUEUE_TIMEOUT"` rate                 | Upgrade Render to Starter/Standard (1–2 GB RAM), raise `MAX_CONCURRENT_SCANS` (e.g., `4–6`), or scale horizontally across multiple single-worker replicas behind a load balancer. |
| Cold-start friction           | Elevated first-request latency on `/api/health`          | Move `apps/api` to an always-on container tier (Render Starter, Fly.io, or Cloud Run with `min-instances=1`). The existing `Dockerfile` requires no code changes.                 |
| Upstash Free quota saturation | Frequent `rate_limit_backend="memory_fallback"` warnings | Upgrade Upstash tier or swap `RateLimiter` adapter to self-hosted Redis / Cloudflare KV via `RATE_LIMIT_BACKEND`.                                                                 |
| Extraction CPU contention     | Rising `stage="extracting"` `duration_ms`                | Keep `apps/api` thin and offload `scanner-core` execution to a dedicated worker pool if daily volume reaches thousands of scans.                                                  |

---

## 5. Contract & Schema Evolution Policy

To keep exported `ScanReport` JSON files usable across V1.1 Diff, CLI workflows, and future vault storage:

1. **Semantic Versioning (`schema_version`):**
   - **Patch (`1.0.x`):** Prompt, documentation, or rubric refinements with no JSON schema change.
   - **Minor (`1.x.0`):** Backward-compatible additive changes only (new optional nullable fields with defaults such as `lease_metadata`, or new `rulebook_id` registrations). Existing `1.0.0` JSON files must remain valid under `1.x.0` parsers.
   - **Major (`2.0.0`):** Breaking renames, field removals, or semantic changes to `severity` / `clause_category`. Requires a deterministic migrator (`migrate_v1_to_v2`) once V1.1 Diff or Vault storage is live.
2. **Mandatory Contract Sync Workflow:**
   - Update `Pydantic v2` models in `backend/packages/scanner-core`.
   - Run `make sync-contracts` to regenerate `contracts/*.schema.json` and update `contracts/golden/*.json`.
   - Update frontend `Zod` schemas and verify `backend-ci`, `frontend-ci`, and `e2e-smoke` pass together in the same PR.

---

## 6. Non-Negotiable Invariants Checklist for Every Extension PR

Before merging any V1.1 or Future Horizon PR, verify all 8 invariants remain intact:

- [ ] **Product Red Lines Respected:** No legal advice claims, full binding lease generation, stamp duty/e-registration, or Aadhaar e-Sign (`docs/01`).
- [ ] **Zero-Retention Default:** Anonymous scans do not write files, text, images, or PII to disk, DB, or logs (`ADR-002`, `ADR-011`).
- [ ] **V2 BYOK / Provider Privacy Scope:** The MVP makes no app-level ZDR guarantee and offers no per-user key or provider-retention controls. Disclose that scans are sent to OpenRouter under the server-managed key and follow the applicable provider/account/model policies; keep user-selected keys and privacy controls explicitly scoped to V2.
- [ ] **Hexagonal Purity:** `packages/scanner-core` passes `test_architecture_boundaries.py` with zero web/bot/CLI framework imports (`ADR-012`, `ADR-026`).
- [ ] **Zero-PII Telemetry:** All new log events use the strict JSON allowlist and pass `test_zero_pii_log_leak.py` (`ADR-029`).
- [ ] **Contract Parity:** `export_contracts.py --check` and frontend `Zod` golden tests pass with zero drift (`ADR-025`).
- [ ] **MIT License Hygiene:** Runtime dependency audit reports zero `AGPL`/`GPL`/`LGPL` packages (`ADR-013`, `ADR-026`).
- [ ] **Memory Headroom:** Any change touching PDF/image extraction passes `make stress-512m` with zero OOM kills and peak RSS below 380 MB (`ADR-029`).
