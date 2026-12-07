# Changelog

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
