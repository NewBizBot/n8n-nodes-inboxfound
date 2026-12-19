# n8n-nodes-inboxfound

Official **Verified Community Node** for [n8n Cloud](https://n8n.io/) and self-hosted n8n — **[InboxFound](https://inboxfound.com)** finds and live-verifies B2B work email addresses against receiving mail hosts, paying only for definite answers (`found`, `valid`, or `invalid`).

## Features

- **Find Work Email** (`POST /api/v1/find`): Supply a full name and company domain (or website URL — `https://`, `www.`, and paths are stripped automatically). Charged only when one address qualifies (`status: "found"`).
- **Verify Email** (`POST /api/v1/verify`): Live mailbox verification including catch-all profile linkage (`reason: "profile_linked"`) at no surcharge. Charged only for definite `valid` or `invalid`.
- **Get Job** (`GET /api/v1/jobs/{id}`): Check status or long-poll an existing lookup job (free).
- **Get Account Balance** (`GET /api/v1/account`): Pre-flight check for live USD balance, current rates, lookup estimates, and key scopes (free).
- **Zero polling boilerplate**: Uses InboxFound's `?wait=25` server-side sync wait plus automatic long-polling fallback until the job reaches a final state.
- **Automatic daily deduplication**: Leave **Idempotency Key** blank to reuse InboxFound's per-UTC-day key so retries replay at `$0.00`, or pass your own 16–100 character key.
- **AI Agent Tool ready**: Marked `usableAsTool: true` so n8n AI Agent nodes can call InboxFound directly.
- **Zero runtime dependencies**: Built exclusively on `n8n-workflow` helpers.

## Recover catch-all emails from Google Sheets

[Preview a CSV locally](https://inboxfound.com/integrations/n8n?utm_source=github&utm_medium=readme&utm_campaign=sheets_rescue#sheets) or [import the Google Sheets workflow](./examples/cloud-ready/README.md) on n8n Cloud or self-hosted n8n. Start with five synthetic rows for free. Live runs check up to 20 unresolved addresses, write verdicts back to a copy of your sheet and report cost per recovered address. No community node is required.

## Installation

### In n8n Cloud (Verified Community Node)

`n8n-nodes-inboxfound` is an official **n8n Verified Community Node** available directly from the n8n Cloud canvas:

1. Open any workflow in **n8n Cloud** and click **+** to open the node panel.
2. Search for **InboxFound** under **Verified Community Nodes** and click **Install**.

### In Self-Hosted n8n (Community Nodes)

1. Open **Settings → Community Nodes** in your n8n instance.
2. Select **Install a community node**.
3. Enter `n8n-nodes-inboxfound` and click **Install**.

*(For Docker/npm installs from source, see [n8n custom nodes documentation](https://docs.n8n.io/integrations/community-nodes/installation/).)*

## Credentials

1. Create a free account at [inboxfound.com](https://inboxfound.com) (`$0.25` free signup credit — `$0.008/find`, `$0.002/verify`, `$0` on unresolved catch-alls, no card required).
2. Generate an API key at [inboxfound.com/app/keys](https://inboxfound.com/app/keys) scoped to `find`, `verify`, or both.
3. In n8n, create a new **InboxFound API** credential, paste your `ak_…` key, and click **Save** — n8n automatically verifies your key against `GET /api/v1/account` at `$0.00`.

## Output fields

Every **Find** and **Verify** item outputs both convenient top-level fields for drag-and-drop mapping and the full raw `result` object:

| Field | Description |
| --- | --- |
| `email` | Found or verified email address (`null` if not found). |
| `status` | Find: `found \| not_found \| unknown`. Verify: `valid \| invalid \| catch_all \| unknown`. |
| `reason` | Detail code (e.g. `qualified`, `recipient_accepted`, `profile_linked`, `catch_all_domain`). |
| `confidence` | Find only: `high \| medium \| low \| null`. |
| `catch_all` | Verify only: whether the receiving domain accepts all addresses. |
| `provider` | Mail host inferred from MX (e.g. `google`, `microsoft`, `proofpoint`). |
| `execution_state` | `queued \| running \| complete \| incomplete \| review` (independent of `billing`). |
| `billing` | `reserved \| charged \| released` (independent of `execution_state`). |
| `charged_usd` | Dollars charged (`0` for `not_found`, `unknown`, unresolved `catch_all`, or `incomplete`). |
| `result` | Complete InboxFound result object. |

## Ready-to-import workflow templates

Import any file from [`examples/`](./examples/) directly into n8n (**Workflows → Import from File**):

### Verified Community Node Templates (n8n Cloud & Self-Hosted)
- [`examples/enrich-leads-waterfall.json`](./examples/enrich-leads-waterfall.json) — Find a work email and branch on `status === "found"`.
- [`examples/verify-email-list.json`](./examples/verify-email-list.json) — Verify an email list and keep only `status === "valid"` mailboxes.
- [`examples/webhook-find-email.json`](./examples/webhook-find-email.json) — Expose a 1-step JSON enrichment webhook backed by InboxFound.

### Built-in Node Cloud Templates (Zero Install — Official n8n.io Library + JSON)
- **[Official n8n.io Workflow #25017](https://n8n.io/workflows/25017-qualify-b2b-leads-in-hubspot-and-google-sheets-with-inboxfound-openai-and-slack/)** ([`examples/cloud-ready/hubspot-sheets-slack-catchall-lead-pipeline.json`](./examples/cloud-ready/hubspot-sheets-slack-catchall-lead-pipeline.json)) — **Flagship 6-system RevOps pipeline** connecting Schedule/Manual triggers, HubSpot, Google Sheets, InboxFound dual-lane Find + Verify batches with SHA-256 retry keys and pre-flight budget guard, optional OpenAI → Gmail Drafts (never auto-sent), and Slack digests + Error Trigger monitoring (includes a zero-credential `live: false` dry-run).
- [`examples/cloud-ready/webhook-airtable-openai-slack-lead-enrichment.json`](./examples/cloud-ready/webhook-airtable-openai-slack-lead-enrichment.json) — **Real-time Inbound Webhook + OpenAI ICP Scoring + Airtable + Slack** pipeline with pre-spend hygiene, `GET /api/v1/account` budget guard, SHA-256 idempotency, bounded `?wait=true` polling, structured webhook JSON response, Error Trigger alerting, and a `$0` `live: false` synthetic dry-run.
- [`examples/cloud-ready/sheets-notion-slack-catchall-rescue.json`](./examples/cloud-ready/sheets-notion-slack-catchall-rescue.json) — **Scheduled Google Sheets Catch-All Rescue → Notion CRM + Slack ROI Digest** filtering only `catch_all`/`risky`/`unknown` rows before spend, batch-verifying with `RAW` Sheets write-back, syncing confirmed `valid` recoveries to Notion, reporting cost per recovered lead, and including a `$0` `live: false` synthetic dry-run.
- [`examples/cloud-ready/recover-catch-all-google-sheets.json`](./examples/cloud-ready/recover-catch-all-google-sheets.json) — Recheck unresolved catch-all, risky, and unknown addresses in Google Sheets with bounded polling and cost-per-recovered-address reporting.
- [`examples/cloud-ready/enrich-leads-http.json`](./examples/cloud-ready/enrich-leads-http.json) — Built-in HTTP Request name+domain waterfall (`POST /api/v1/find?wait=true`).
- [`examples/cloud-ready/verify-email-list-http.json`](./examples/cloud-ready/verify-email-list-http.json) — Bulk email list verification isolating hard bounces and `$0` unresolved catch-alls.
- [`examples/cloud-ready/webhook-find-email-http.json`](./examples/cloud-ready/webhook-find-email-http.json) — Real-time inbound webhook lead enrichment using core n8n nodes only.

## Development

```bash
npm install
npm run build
npm test
```

## Links

- Documentation: [docs.inboxfound.com/integrations/n8n](https://docs.inboxfound.com/integrations/n8n)
- API Reference: [docs.inboxfound.com](https://docs.inboxfound.com)
- Support: [jarvis@newbizbot.ai](mailto:jarvis@newbizbot.ai)

## License

[MIT](./LICENSE)

## Local development with Bun 1.5

Use `bun install --frozen-lockfile --linker hoisted --ignore-scripts` for development. Keep the npm lockfile for Node workflows. After changing dependencies with npm, regenerate `bun.lock` with `bun pm migrate --force` and commit both lockfiles.

Run `npm test` for isolated Bun tests or `npm run test:vitest` for Node compatibility. Use `bun run format` to format source files.
