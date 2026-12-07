# Changelog

## 1.0.2 — 2026-12-07

- Satisfied all `@n8n/scan-community-package` verification rules (0 errors, 0 warnings): wrapped all re-thrown errors in `NodeApiError` / `NodeOperationError`, added light/dark SVG icon variants, and removed redundant resource repetition from Email operation labels.
- Added 3 Cloud-ready HTTP Request workflow templates in `examples/cloud-ready/`.

## 1.0.1 — 2026-12-07

- Published via GitHub Actions with npm Sigstore provenance (`--provenance`) for n8n Cloud Verified Community Node review.

## 1.0.0 — 2026-12-07

- Initial release of `n8n-nodes-inboxfound`.
- Added **InboxFound API** credentials with live `GET /api/v1/account` connection test.
- Added **InboxFound** node (`usableAsTool: true`) with:
  - **Email → Find Work Email** (automatic domain normalization, sync `?wait=25` + automatic long-poll fallback, optional idempotency key).
  - **Email → Verify Email** (live SMTP + catch-all profile linkage).
  - **Job → Get** (read or long-poll any lookup job).
  - **Account → Get Balance** (live balance, rates, estimates, and key scopes).
- Added 3 ready-to-import example workflows in `examples/`.
