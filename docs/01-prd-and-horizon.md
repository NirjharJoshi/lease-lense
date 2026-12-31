# 01 — Product Requirements Document (PRD) & Horizon Map

## 1. Problem Statement & Core Wedge

In India, most 11-month residential rent agreements (Leave & License agreements) are recycled broker templates heavily skewed toward landlords. Tenants routinely sign agreements containing hidden lock-in traps, automatic painting/repair deductions, and vague security-deposit refund clauses—often while viewing blurry WhatsApp scans or paper copies on their phones under time pressure.

Even when tenants spot an unfair clause, most avoid pushing back because they do not know how to negotiate edits without souring the deal.

**Product Wedge:** A zero-friction, privacy-first web tool where a tenant uploads photos or a PDF of an 11-month lease, receives a grounded red-flag and missing-clause breakdown anchored to exact quotes and page numbers, and gets **3–4 polite, landlord-ready negotiation edits** (WhatsApp, Formal Email, and `Original -> Suggested` redline wording).

---

## 2. Target Personas & Primary Surface

### Primary Persona (NOW)

- **Urban Indian Residential Tenant (Direct Link / Portfolio / Friends):** Reviewing a draft 11-month English rent agreement (digital PDF, scanned PDF, or phone photos of printed/e-stamp pages) before signing or paying a deposit. Often accesses the tool from a mobile browser.

### Primary Surface (NOW)

- **Mobile-Responsive Web App (Zero-Login):** Instant upload-to-result flow with smooth mobile camera/gallery multi-image and PDF upload. No account creation required.

### Future Surfaces (FUTURE HORIZON)

- Public consumer SaaS / PWA with user accounts, usage quotas, and analytics.
- Messaging bots (WhatsApp / Telegram) and local CLI utilities.

---

## 3. Core User Flows

### Flow A — Standard Lease Scan (Happy Path)

1. **Upload:** User selects a digital PDF, scanned PDF, or multiple page photos (JPG/PNG) within input limits (up to 12–15 pages/images, max 15 MB total).
2. **Abuse & Relevance Gate:** Request passes invisible bot protection and IP rate limiting, then undergoes a lightweight lease-relevance check.
3. **Privacy Protection (PII Masking):** Sensitive personal identifiers (Aadhaar, PAN, phone numbers, bank details, email addresses) are masked/redacted before external LLM analysis.
4. **Analysis & Extraction:** System extracts text/layout, detects handwritten edits or strikethroughs (flagging them for manual verification), evaluates the lease against the Indian 11-Month Red-Flag Rulebook, and checks for critical missing clauses.
5. **Review Results:** User views:
   - Non-intrusive legal disclaimer (_"Informational review, not legal advice"_).
   - Page-level warnings for any detected handwritten notes/strikethroughs or unreadable pages.
   - Categorized red flags & missing clauses with **Severity (`High` / `Medium` / `Low`)** and **Verbatim Clause Anchors** (exact quote + page/clause reference).
   - **3–4 Polite Negotiation Edits** available in:
     - **WhatsApp Message** format (concise, conversational)
     - **Formal Email** format
     - **`Original -> Suggested` Redline** wording
     - **Tone Toggle:** `Soft / Friendly` vs. `Firm / Professional`
6. **Stateless Disposal:** Uploaded files and derived payloads are discarded immediately after the response is delivered (zero server-side retention).

### Flow B — Guardrail & Edge-Case Paths

- **Non-Lease Document Uploaded:** Relevance gate halts full analysis early and informs the user that the file does not appear to be a residential rent agreement.
- **Oversized / Excess Pages:** Client-side and server-side validation reject uploads exceeding page/file-size caps before OCR/LLM invocation.
- **Blurry / Unreadable Pages or Handwritten Edits:** System surfaces explicit page-level warnings (low-confidence / manual verification required) rather than fabricating certainty.
- **Rate Limit Hit:** Friendly message explaining daily scan cap per IP without exposing backend details.

---

## 4. Scope & Horizon Matrix

| Capability                                                                                                                                                                                                | Horizon            | MVP Notes / Architectural Seam                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Core 3 Red Flags** (Lock-in traps, one-sided painting/repair deductions, vague deposit refund terms)                                                                                                    | **NOW**            | Primary analysis rubric on Day 1.                                                                                                                                                                                  |
| **Broader Indian 11-Month Rulebook** (Asymmetric notice periods, >10% arbitrary rent escalation, unlimited landlord entry, society/major-repair pass-through, subletting/guest bans, unilateral eviction) | **NOW**            | Included in Day-1 rulebook schema so rules are declarative and extensible.                                                                                                                                         |
| **Missing-Clause Detection** (Missing deposit refund timeline, missing fixture/inventory list, missing notice parity)                                                                                     | **NOW**            | Dedicated output category distinct from present-clause red flags.                                                                                                                                                  |
| **Verbatim Clause Anchor & Severity** (`High`/`Medium`/`Low`, exact quote, page/clause ref)                                                                                                               | **NOW**            | Enforced via structured output schema to prevent hallucinated claims.                                                                                                                                              |
| **Channel-Ready Negotiation Drafts** (3–4 edits; WhatsApp, Email, `Original -> Suggested`; Soft/Firm tone)                                                                                                | **NOW**            | Generated from prioritized findings with copy-to-clipboard UX.                                                                                                                                                     |
| **PII Masking / Privacy Guard**                                                                                                                                                                           | **NOW**            | Mask Aadhaar, PAN, phone, bank/UPI details prior to external LLM call.                                                                                                                                             |
| **Handwritten Margin Notes & Strikethroughs (Detect & Warn)**                                                                                                                                             | **NOW**            | Page-level warning + low-confidence indicator for manual review.                                                                                                                                                   |
| **Input Formats: Digital PDF, Scanned PDF, Multi-Image (JPG/PNG)**                                                                                                                                        | **NOW**            | Mobile-friendly upload; English agreements including Indian e-stamp paper.                                                                                                                                         |
| **Abuse & Cost Guardrails** (12–15 page / 15 MB cap, lease-relevance gate, IP rate limit, invisible bot shield)                                                                                           | **NOW**            | Mandatory Day-1 protection for owner-funded public API key.                                                                                                                                                        |
| **App-Side Stateless / Zero-Retention Processing**                                                                                                                                                        | **NOW**            | Lease files, extracted text, and reports are processed in memory and not persisted by Lease Lense servers; external-provider handling is separate.                                                                 |
| **External AI Provider Disclosure**                                                                                                                                                                       | **NOW**            | Scans are sent to OpenRouter under the server-managed key without request-level ZDR/data-collection overrides; disclose that provider/account/model policies govern handling and users cannot choose a key in MVP. |
| **Non-Intrusive Legal Disclaimer**                                                                                                                                                                        | **NOW**            | Displayed on every scan result (_"Informational review, not legal advice"_).                                                                                                                                       |
| **V2 Revised-Agreement Diff**                                                                                                                                                                             | **NEXT (V1.1)**    | Upload original + revised draft to verify requested edits were applied and detect newly introduced traps.                                                                                                          |
| **Multi-Document / Domain Expansion**                                                                                                                                                                     | **FUTURE HORIZON** | Reuse scanning engine for PG agreements, commercial leases, employment offer letters, freelance contracts (pluggable rulebook/domain seam).                                                                        |
| **Hindi / Regional / Bilingual Stamp-Paper Leases**                                                                                                                                                       | **FUTURE HORIZON** | Multilingual OCR and legal rulebook seam.                                                                                                                                                                          |
| **User Accounts + BYOK + Provider Privacy Controls**                                                                                                                                                      | **FUTURE HORIZON** | Auth + pluggable key provider so users supply their own key and manage provider/account privacy settings; no app-level ZDR override is assumed.                                                                    |
| **User Vault & Renewal / Lock-In Reminders**                                                                                                                                                              | **FUTURE HORIZON** | Optional storage adapter for saved scan history and deadline alerts.                                                                                                                                               |
| **Public Consumer SaaS / PWA + Bot/CLI Channels**                                                                                                                                                         | **FUTURE HORIZON** | Keep core analysis engine decoupled from web UI transport.                                                                                                                                                         |

---

## 5. Non-Functional Constraints

- **Privacy & Data Ownership:** Lease files, raw text, and PII are not persisted by Lease Lense servers or application logs. Scan content is sent to OpenRouter under the server-managed key without request-level ZDR/data-collection overrides; provider/account/model policies govern external handling. The Privacy page must disclose this, and MVP users cannot select a key or provider privacy settings.
- **Budget & Cost Profile:** Zero or near-zero infrastructure cost (free-tier hosting). LLM API costs initially covered by the owner's API key, protected by hard input caps, relevance gating, and rate limiting. Architecture must leave a clean seam to switch to authenticated BYOK later.
- **Target Scale (MVP):** Low-to-moderate personal, friends, and portfolio traffic (tens of scans per day), bursts bounded by IP rate limits.
- **Timeline:** No hard external deadline; optimize for lean architecture and shipping ASAP without accumulating rewrite debt.
- **Legal Posture:** Strictly an informational review assistant—never framed as legal counsel or legally binding verification.

---

## 6. Explicit Non-Goals (MVP)

- Generating legally binding lease agreements from scratch or providing legal advice.
- State-specific stamp duty calculation, e-registration, or Aadhaar e-Sign integration.
- User authentication, accounts, payment gateways, or subscription billing.
- Persistent storage of uploaded documents or scan history.
- Supporting non-English (Hindi/regional/bilingual) leases on Day 1.
- Comparing two versions of a lease (explicitly scoped to **NEXT / V1.1**).

---

## 8. Round 1 Decision Log (Carry-Forward to ADR Ledger)

| ADR ID      | Decision                                                                 | Why We Chose It                                                                                                                                                                                         | Rejected Alternatives                                                                                        |
| ----------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **ADR-001** | **Zero-Login Mobile-Responsive Web App (NOW)**                           | Zero friction for Indian tenants receiving leases on WhatsApp or photographing hardcopies; fast to ship and share.                                                                                      | Full Auth/SaaS accounts (deferred to Future Horizon); WhatsApp bot / CLI (deferred to Future Horizon).       |
| **ADR-002** | **App-Side Stateless / Zero-Retention Processing (NOW)**                 | Lease files, extracted text, and PII are not persisted by Lease Lense; eliminates DB infra cost and application-side retention on Day 1. External provider handling is governed separately by ADR-030.  | Persistent scan vault / history database (deferred to Future Horizon).                                       |
| **ADR-003** | **Full Indian 11-Month Lease Rulebook + Missing-Clause Detection (NOW)** | Same scanning pipeline as Core 3, minimal extra complexity, significantly higher real-world utility for tenants.                                                                                        | Restricting MVP strictly to Core 3 clauses only.                                                             |
| **ADR-004** | **Detect & Warn for Handwritten Edits / Strikethroughs (NOW)**           | Prevents false confidence when landlords/brokers pen margin edits; warns with page reference and low-confidence flag.                                                                                   | Static "printed-only" disclaimer ignoring handwritten changes.                                               |
| **ADR-005** | **3-Layer Abuse & Cost Shield on Public Endpoint (NOW)**                 | Protects owner-funded API key from bot/junk-file credit drain without adding login friction.                                                                                                            | Unprotected public endpoint; mandatory user login on Day 1.                                                  |
| **ADR-006** | **English-Only (incl. e-Stamp Paper) Input for NOW**                     | Keeps OCR and clause-extraction accuracy high while shipping ASAP; regional/bilingual support preserved as a future seam.                                                                               | Day-1 Hindi/regional/bilingual OCR and legal extraction.                                                     |
| **ADR-007** | **Pure Risk Severity Scale: `High` / `Medium` / `Low` (NOW)**            | Ensures every finding represents a genuine risk or missing safeguard (`High` = dealbreaker/money trap, `Medium` = unfair skew/missing safeguard, `Low` = minor watch-out) without mixing neutral noise. | `High` / `Medium` / `Info` scale (fuzzy risk vs. neutral mixing); separate non-severity Lease Snapshot card. |
