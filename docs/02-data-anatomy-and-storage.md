# Data Anatomy, Storage Strategy & Extensibility Seams

## Rent Agreement Red-Flag Scanner

- **Document:** `docs/02-data-anatomy-and-seams.md`
- **Round:** Round 2 — **LOCKED**
- **Prerequisite:** `docs/01-prd-and-horizon.md` (Round 1 LOCKED — ADR-001 through ADR-007)
- **Next Document:** `docs/03-hld-and-tech-stack.md` (Round 3 — Tech Stack, LLM Routing, Hosting & HLD)
- **Target Scope:** NOW (MVP) with preserved architectural seams for NEXT (V1.1 Diff) and FUTURE HORIZON (Multi-Domain, Regional/Hindi, Auth+BYOK, User Vault, Bot/CLI)

---

## 1. End-to-End Data Anatomy & Processing Pipeline

### 1.1 Client-Side Preprocessing & Privacy Redaction (Browser)

All image preparation and optional user redaction happen locally on the user's device before any bytes leave the browser:

1. **Input Acceptance:** Digital PDF, Scanned/Hybrid PDF, or multi-image upload (`JPG` / `PNG`), enforced against hard caps (~12–15 pages/images, ~15 MB payload per ADR-005).
2. **Native Canvas Normalization:** Uses browser native graphics pipelines (`createImageBitmap` with `resizeQuality: "high"`, `imageSmoothingQuality = "high"`, EXIF auto-rotate, max edge ~1600–1800px, JPEG quality ~0.85) to preserve legal fine-print legibility while shrinking large mobile photos well below the 15 MB cap.
3. **PDF Lazy Rendering (`pdf.js`):** Renders lightweight page thumbnails sequentially (releasing canvas buffers as it goes) to avoid mobile RAM spikes; renders full resolution only when the user taps a specific page to redact.
4. **Solid Blackout Redaction (Photos + PDFs):** Drag-a-box solid `#000000` rectangle with Undo/Reset. Once rasterized to JPEG, underlying pixels are permanently removed before upload and the clean solid box avoids triggering false handwriting/smudge warnings (ADR-004).
5. **Smart Page Overrides:** When a user blacks out specific pages of a PDF (e.g., Page 1 e-stamp), the client uploads the original PDF plus `page_overrides[page_num] = redacted_jpeg`. Untouched digital PDF pages remain eligible for the cheaper, regex-masked text path.

### 1.2 Server-Side Per-Page Hybrid Dual-Path Pipeline (In-Memory Only)

1. **Safety Validation:** Server validates file magic bytes, page limits, payload size, and decompression/pixel-bomb bounds in memory.
2. **Per-Page Normalization (`DocumentExtractor`):** Inspects every page individually and builds a unified `NormalizedDocument`:
   - **Digital Text Page (untouched, selectable text):** Extracts text -> runs deterministic regex PII scrubbing (`PiiSanitizer`) for Aadhaar, PAN, phone numbers, email addresses, and bank/UPI identifiers -> emits `Page(mode="text")`.
   - **Scanned / Photo / Client-Redacted Page:** Converts/accepts compressed JPEG (including `page_overrides`) without heavy local OCR (avoiding 512 MB free-tier OOM and preserving pen strikethroughs/margin notes per ADR-004) -> emits `Page(mode="image")`.
3. **Stage 1 — Batched Page Triage (ADR-005 / ADR-009):** A single batched low-cost multimodal LLM call inspects low-res thumbnails / page text snippets across _all_ uploaded pages:
   - Classifies each page as `lease` vs. `non_lease` (e.g., accidental selfies, ID cards, utility bills, resumes).
   - Drops `non_lease` pages before Stage 2 and records them in `skipped_pages` (surfaced to the user via a warning banner).
   - Aborts immediately if `0` valid lease pages remain.
4. **Stage 2 — Whole-Document Structured Analysis:** A single structured-output LLM call sends all valid pages to OpenRouter under the server-managed key. The request does not force ZDR or data-collection settings; provider/account/model policies govern external handling and the Privacy page discloses this. The call analyzes pages together against `in_residential_11m_v1` for cross-clause traps, missing safeguards, and handwritten edits/strikethroughs.
5. **Stage 3 — Post-Processing & Memory Wipe:**
   - **Day-1 Verbatim Quote Verification:** Runs exact/fuzzy matching against extracted text for `mode="text"` pages (`verified` / `unverified`); honestly tags `mode="image"` quotes as `visual_unverified`.
   - **Output PII Scrubber:** Runs a final regex pass over the generated JSON report so echoed PII does not leak into client responses or error logs.
   - **Zero-Retention Wipe:** Drops all raw files, page buffers, and extracted text immediately after returning the HTTP response (ADR-002).

---

## 2. Canonical Data Structures (V1.1 Diff Ready)

### 2.1 Internal `NormalizedDocument`

| Field                    | Type               | Description                                                                                                                  |
| ------------------------ | ------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `scan_id`                | `UUID`             | Ephemeral request/report identifier.                                                                                         |
| `rulebook_id`            | `string`           | Target domain rulebook (MVP: `"in_residential_11m_v1"`).                                                                     |
| `pages`                  | `NormalizedPage[]` | Ordered list of per-page payloads (`page_number`, `mode`: `"text" \| "image"`, `content`, `was_client_redacted`: `boolean`). |
| `pii_redactions_applied` | `number`           | Count of deterministic regex redactions performed on text pages (no raw values stored).                                      |

### 2.2 External `ScanReport` (Versioned Contract)

| Field                              | Type                   | Purpose / V1.1 Diff Hook                                                                                                                                                                                                                                 |
| ---------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schema_version`                   | `string`               | Semantic schema version (e.g., `"1.0"`).                                                                                                                                                                                                                 |
| `scan_id`                          | `UUID`                 | Unique ID for client session tracking and V1.1 Diff pairing.                                                                                                                                                                                             |
| `rulebook_id` / `rulebook_version` | `string`               | Locks which rulebook produced the report (`"in_residential_11m_v1"` / `"1.0.0"`).                                                                                                                                                                        |
| `page_summary`                     | `object`               | `{ total_uploaded, analyzed_count, skipped_count, text_pages, image_pages }`.                                                                                                                                                                            |
| `skipped_pages`                    | `SkippedPage[]`        | `{ page_number, reason }` for UI notification banner.                                                                                                                                                                                                    |
| `handwriting_warnings`             | `HandwritingWarning[]` | `{ page_number, note, confidence: "low" }` per ADR-004.                                                                                                                                                                                                  |
| `findings`                         | `Finding[]`            | Pure risk items (`severity`: `"High" \| "Medium" \| "Low"` per ADR-007), stable `clause_category`, `is_missing_clause`, `page_ref`, `clause_ref`, `verbatim_quote`, `quote_status` (`"verified" \| "unverified" \| "visual_unverified"`), `explanation`. |
| `negotiation_edits`                | `NegotiationEdit[]`    | 3–4 polite edits linked to finding IDs, providing `whatsapp`, `email`, and `redline` (`original` -> `suggested`) variants in both `soft` and `firm` tones.                                                                                               |
| `legal_disclaimer`                 | `string`               | Mandatory non-intrusive informational disclaimer.                                                                                                                                                                                                        |

---

## 3. Storage & Ephemeral State Strategy (Strict Zero-Retention)

| State Category                         | Storage Location                        | What Is Stored                                                              | Retention / TTL                                         | Document or PII Stored?                                                                                       |
| -------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **Uploaded Files & Extracted Text**    | Server RAM only                         | Active request buffers during scan                                          | Dropped immediately on response                         | Transient in RAM only; never written to disk, DB, or logs                                                     |
| **Operational Rate Limits (ADR-005)**  | Lightweight Free-Tier KV / Redis        | `hash(client_ip)` + request counter                                         | Fixed sliding/daily TTL                                 | **No** (hashed IP counter only)                                                                               |
| **Bot Verification (ADR-005)**         | Stateless Edge / Turnstile token        | Single-use verification token                                               | Immediate verification                                  | **No**                                                                                                        |
| **Active Scan Result & Activity (UX)** | Client Browser `sessionStorage`         | `ScanReport` JSON + safe versioned activity record (`rrs_scan_activity_v1`) | Auto-cleared on tab close or one-click **"Clear Scan"** | Client-only; activity contains no lease text, quotes, or free-form model rationale; never persisted on server |
| **Portable Export (V1.1 Hook)**        | User's Local Device (Optional Download) | `ScanReport` `.json` file                                                   | User-managed                                            | Client-only; reusable as input for V1.1 Diff                                                                  |

---

## 4. Day-1 Extensibility Seams (`scanner-core` Hexagonal Architecture)

The scanning engine lives inside a transport-agnostic `scanner-core` package decoupled from HTTP/web routing (preserving the **Channel / Transport Seam** for future Bots, CLI, or PWA). Five lightweight port interfaces isolate volatile or future-horizon responsibilities:

| Seam / Port Interface | Responsibility                                                                         | NOW (MVP Adapter)                                                         | NEXT / FUTURE HORIZON Swap                                                   |
| --------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `DocumentExtractor`   | Converts raw uploads + `page_overrides` into `NormalizedDocument`                      | `HybridPdfImageExtractor` (English digital text + image pages)            | `MultilingualOcrExtractor` (Hindi/regional/bilingual), DOCX support          |
| `PiiSanitizer`        | Deterministic masking on extracted text and final LLM output                           | `IndianRegexPiiSanitizer` (Aadhaar, PAN, phone, email, bank/UPI patterns) | NER-assisted sanitizer or domain-specific compliance maskers                 |
| `RulebookRegistry`    | Supplies typed clause checks, severity rubric, missing-clause list, and edit templates | `in_residential_11m_v1` (Typed code-first module)                         | `in_pg_v1`, `in_commercial_v1`, `in_offer_letter_v1`, `freelance_v1`         |
| `LlmKeyResolver`      | Resolves LLM API credentials and model routing policy per request                      | `EnvOwnerKeyResolver` (server-side owner API key)                         | `ByokUserKeyResolver` (authenticated user-supplied key)                      |
| `ReportStore`         | Post-scan persistence hook                                                             | `NoOpReportStore` (strict zero-retention no-op)                           | `EncryptedVaultStore` (saved leases, renewal reminders, server-side V2 Diff) |

---

## 5. Architecture Decision Records (ADRs — Round 2)

_(Note: ADR-001 through ADR-007 are locked in `docs/01-prd-and-horizon.md`.)_

| ADR ID      | Locked Decision                                                                    | Rationale & Guardrails                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Explicitly Rejected Alternatives                                                                                                                                                                                                 |
| ----------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **ADR-008** | **Per-Page Hybrid Dual-Path Pipeline + Client-Side Solid Blackout Redaction**      | Browser handles native Canvas cleanup (`resizeQuality: "high"`, EXIF auto-rotate, ~1600–1800px, JPEG ~0.85) and drag-a-box **Solid Blackout Rectangle** (Undo/Reset) for **both photos and PDFs** (`pdf.js` lazy thumbnails + smart `page_overrides`). Server validates and builds per-page `NormalizedDocument`: digital pages get regex PII scrubbing (`mode="text"`); scanned/photo/redacted pages go to a Vision LLM (`mode="image"`), followed by output PII scrubbing and RAM wipe. OpenRouter provider handling is covered separately by ADR-030; the Privacy page discloses that the MVP does not force ZDR. Avoids 512 MB OOM and preserves ADR-004 visual cues. | Server-side local OCR/OpenCV pipeline (free-tier OOM risk + degrades ADR-004 handwriting/strikethrough detection); freehand Gaussian blur brush (mobile touch friction + false smudge warnings); deferring PDF blackout to V1.1. |
| **ADR-009** | **Two-Stage Analysis with Batched Page Triage & Day-1 Quote Verification**         | **Stage 1:** Single batched cheap-model multimodal call checks all uploaded pages, drops mid-upload junk/selfie/ID pages with a UI banner, and aborts if 0 valid lease pages exist. **Stage 2:** Single whole-document structured LLM call catches cross-clause traps and missing clauses. **Quote Check:** Day-1 server-side exact/fuzzy verification on text pages (`verified` / `unverified`) and honest `visual_unverified` tagging on image pages.                                                                                                                                                                                                                   | First-2-page-only relevance gate (misses mid-upload junk/ID pages); page-by-page chunking + map-reduce (misses cross-clause traps + higher token/dedup overhead); deferring quote verification to V1.1.                          |
| **ADR-010** | **Versioned Canonical `ScanReport` Schema (V1.1 Diff Ready)**                      | Every output embeds `schema_version`, `rulebook_id`, `rulebook_version`, UUID `scan_id`, `skipped_pages`, `handwriting_warnings`, anchored `findings`, and multi-channel `negotiation_edits`, enabling V1.1 Revised-Agreement Diff without schema rewrites.                                                                                                                                                                                                                                                                                                                                                                                                               | Unversioned ad-hoc LLM JSON outputs.                                                                                                                                                                                             |
| **ADR-011** | **Ephemeral Operational State & Client-Only Session Persistence**                  | Server keeps zero document/PII state (ADR-002). Rate limits persist across container restarts via free-tier KV/Redis storing **hashed IP + counter + TTL only**, paired with invisible Turnstile bot checks. Active reports and curated scan-activity history live strictly in browser `sessionStorage` (survives mobile app switching, clears on tab close) with one-click **"Clear Scan"** and **"Download Report JSON"**. Activity history contains only safe phase/page metadata and is excluded from the report export.                                                                                                                                              | In-memory-only rate limits (reset on free-tier cold starts); zero client storage (loses results on mobile app switch); server-side scan DB in MVP.                                                                               |
| **ADR-012** | **Hexagonal `scanner-core` with 5 Lightweight Ports & Typed Code-First Rulebooks** | Decouples core engine from HTTP/web delivery via 5 minimal ports (`DocumentExtractor`, `PiiSanitizer`, `RulebookRegistry`, `LlmKeyResolver`, `ReportStore` -> `NoOpReportStore`). Rulebooks are strongly-typed code modules (`in_residential_11m_v1`) validated at build/test time.                                                                                                                                                                                                                                                                                                                                                                                       | External YAML/JSON rulebooks in MVP (extra runtime validation boilerplate); monolithic web-coupled scanner deferring seams until V2.                                                                                             |
