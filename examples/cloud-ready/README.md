# Recover catch-all emails in Google Sheets with InboxFound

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
