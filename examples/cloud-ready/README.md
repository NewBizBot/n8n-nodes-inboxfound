# n8n Cloud-Ready InboxFound Workflow Templates

Zero-install workflows built exclusively with built-in n8n nodes (`n8n-nodes-base.*` and `@n8n/n8n-nodes-langchain.openAi`) — compatible with both **n8n Cloud** and **self-hosted n8n**, with zero embedded credentials.

---

## Flagship: Qualify HubSpot & Google Sheets Leads with Catch-All Verification, AI Drafts & Slack Alerts

[Use on n8n.io (#25017)](https://n8n.io/workflows/25017-qualify-b2b-leads-in-hubspot-and-google-sheets-with-inboxfound-openai-and-slack/) · [View the JSON](./hubspot-sheets-slack-catchall-lead-pipeline.json)

A production multi-system RevOps pipeline integrating **6 popular systems** — **Daily Schedule + Manual Triggers**, **HubSpot**, **Google Sheets**, **InboxFound REST API**, **OpenAI + Gmail Drafts**, and **Slack + Error Trigger**:

1. **Multi-source ingestion & pre-spend hygiene:** Pulls unverified/catch-all leads from HubSpot and Google Sheets, normalizes URLs/domains, deduplicates across sources, and filters malformed syntax, disposable domains (`mailinator.com`), and generic role addresses (`info@`) *before* spending.
2. **Pre-flight account & budget guard:** Verifies key scopes (`find`, `verify`), current rates (`$0.008/find`, `$0.002/verify`), and available balance via `GET /api/v1/account`. Routes low-balance runs to a Slack alert without submitting paid jobs.
3. **Dual-lane batch execution & bounded polling:** Hashes deterministic SHA-256 retry keys (`runTag`), submits Lane A (`POST /api/v1/find/batch`) for leads missing email and Lane B (`POST /api/v1/verify/batch`) for catch-all/risky/unknown addresses, then polls `POST /api/v1/jobs/batch` (max 20 IDs/call, up to 30 rounds) with strict job-ID and identity verification.
4. **4-way CRM & Sheet sync + optional AI Gmail drafts:** Promotes verified/found leads to HubSpot MQLs, updates Google Sheets rows (`RAW` matching on `email`), suppresses definite invalids, queues `$0` unresolved catch-alls for manual review, and optionally drafts personalized B2B intros with OpenAI saved strictly as **Gmail Drafts** (never auto-sent).
5. **RevOps Slack digest & ops error monitoring:** Posts a PII-free summary (verified/found count, bounces prevented, `$0` unresolved queued, hygiene skips, exact USD spend, cost per qualified lead) and captures workflow errors via an isolated Error Trigger lane with email/token redaction.

### Try the flagship dry-run (0 credentials, $0.00)

Import `hubspot-sheets-slack-catchall-lead-pipeline.json` (**Import from File**) and click **Execute workflow** with the default `live: false`. Eight synthetic RFC 2606 leads run through hygiene filtering and simulate all 4 verdict categories with zero external requests. To go live, sign up at [inboxfound.com](https://inboxfound.com) (`$0.25` free signup credit — `$0.008/find`, `$0.002/verify`, `$0` on unresolved catch-alls, no card required), attach a **Header Auth** credential (`Authorization: Bearer YOUR_API_KEY`) to all 4 InboxFound HTTP Request nodes, connect HubSpot/Google Sheets/Slack (and optional OpenAI + Gmail), update **Configure pipeline settings**, and set `live: true`.

---

## Real-Time Inbound Webhook → InboxFound + OpenAI ICP Scoring → Airtable & Slack

[View the JSON](./webhook-airtable-openai-slack-lead-enrichment.json)

Accepts live form/CRM webhook payloads (`POST /webhook/inboxfound-lead-intake`) or runs an instant zero-credential 5-lead dry-run (`live: false`). Normalizes URLs, strips disposable/role/consumer domains before spend, verifies account scope & balance via `GET /api/v1/account`, hashes SHA-256 idempotency keys, runs Find (`POST /api/v1/find?wait=true`) or Catch-All Verify (`POST /api/v1/verify?wait=true`) with bounded polling, optionally scores ICP fit with OpenAI, upserts into Airtable, posts PII-free Slack alerts (plus Error Trigger redaction), and responds to the webhook caller with structured JSON.

---

## Scheduled Google Sheets Catch-All Rescue → Notion CRM & Slack ROI Digest

[View the JSON](./sheets-notion-slack-catchall-rescue.json)

Runs on a schedule or manually (with a built-in zero-credential 8-row dry-run when `live: false`). Reads a Google Sheet of prior verifier results, filters **only** `catch_all`, `accept_all`, `risky`, or `unknown` rows (skipping decided rows, duplicates, disposable domains, and role inboxes locally at `$0.00`), verifies up to 20 rows via `POST /api/v1/verify/batch` + bounded `POST /api/v1/jobs/batch` polling, writes verdicts back to Sheets with `cellFormat: RAW`, syncs confirmed `valid` recoveries into Notion CRM, and posts a PII-free Slack ROI digest with exact USD spend and cost per recovered address.

---

## Recover catch-all emails in Google Sheets with InboxFound

[Download the workflow](https://inboxfound.com/inboxfound-n8n-rescue.json) · [Preview your CSV locally](https://inboxfound.com/integrations/n8n?utm_source=github&utm_medium=template&utm_campaign=sheets_rescue#sheets) · [View the JSON](./recover-catch-all-google-sheets.json)

If a previous verifier left catch-all, accept-all, risky or unknown addresses, run a second check on just those rows. The workflow keeps your original verdicts and reports how much each recovered address cost. It uses built-in n8n nodes and sends no messages.

## Try the example

Import the JSON in n8n using **Import from File**. Select **Execute workflow** and open **Preview only**. Five synthetic rows include three candidates, with a maximum verification cost of $0.006. This preview needs no credentials and makes no external requests.

## Connect your own list

1. Use a private copy of the sheet. In row 1, put `email`, `status`, `inboxfound_status` and `inboxfound_usd` in columns A through D. Keep the last two columns blank for new checks. Use one address per row. The workflow skips every occurrence of a duplicate address.
2. Select the same Google Sheets credential in **Read leads** and **Update results by email**. In **Setup**, set `sheetId` to the ID between `/d/` and `/edit` in the spreadsheet URL and `tab` to the tab name. Run again with `live` set to `false` to check eligibility and the price ceiling. Sheet contents are processed by your n8n instance.
3. Create a [verify-only key](https://inboxfound.com/sign-up?returnTo=/app/keys&utm_source=github&utm_medium=template&utm_campaign=sheets_rescue). Save it in one **Header Auth** credential named `Authorization` with value `Bearer YOUR_API_KEY`. Use that credential on **Check rate and scope**, **Submit checks** and **Refresh job statuses**. Keep credentials out of the workflow JSON.
4. Set `live` to `true` and execute manually. Keep the tab unchanged during execution. At most 20 eligible addresses and their hashed retry keys go to InboxFound per run. Each definite valid or invalid verdict costs $0.002. Unresolved checks are free. The maximum verification cost per batch is $0.04.

## Read the results

Only `valid` counts as recovered. The final node divides all returned job charges, including invalid results, by recovered addresses. A null value means none were recovered. Replays show the original job cost, so the report does not measure new wallet deductions.

The workflow polls the same jobs at five-second intervals for up to 30 rounds. Run again for the next batch or to resume `pending` and `retry` rows. Keep the same **runTag** so each address reuses its job, including after a failed sheet write. Check funds, key scope and API limits if retries persist. Leave `review` rows alone. Only clear the output cells and change **runTag** when intentionally buying a new check.

Do not share an execution or a workflow containing pinned customer data. Configure execution retention to match your data-handling requirements.
