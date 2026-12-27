## Summary

<!-- Describe the change and its user impact. -->

## Verification

<!-- List the commands run and their results. -->

## Non-Negotiable Invariants Checklist

Before merging, verify all 8 invariants remain intact. If an item does not apply, explain why rather than silently skipping it. The canonical checklist is in `docs/06-extensibility-playbook.md` §6.

- [ ] **Product Red Lines Respected:** No legal advice claims, full binding lease generation, stamp duty/e-registration, or Aadhaar e-Sign (`docs/01-prd-and-horizon.md`).
- [ ] **Zero-Retention Default:** Anonymous scans do not write files, text, images, or PII to disk, DB, or logs (`ADR-002`, `ADR-011`).
- [ ] **ZDR Fail-Closed:** Outbound OpenRouter calls enforce `zdr: true` and `data_collection: "deny"` unless a future BYOK user explicitly opts out (`ADR-015`).
- [ ] **Hexagonal Purity:** `backend/packages/scanner-core` passes `backend/tests/test_architecture_boundaries.py` with zero web/bot/CLI framework imports (`ADR-012`, `ADR-026`).
- [ ] **Zero-PII Telemetry:** All new log events use the strict JSON allowlist and pass `backend/tests/test_zero_pii_log_leak.py` (`ADR-029`).
- [ ] **Contract Parity:** `backend/scripts/export_contracts.py --check` and frontend `Zod` golden tests pass with zero drift (`ADR-025`).
- [ ] **MIT License Hygiene:** Runtime dependency audit reports zero `AGPL`/`GPL`/`LGPL` packages (`ADR-013`, `ADR-026`).
- [ ] **Memory Headroom:** Any change touching PDF/image extraction passes `make stress-512m` with zero OOM kills and peak RSS below 380 MB (`ADR-029`).
