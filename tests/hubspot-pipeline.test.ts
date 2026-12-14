import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const file = 'examples/cloud-ready/hubspot-sheets-slack-catchall-lead-pipeline.json';
const rawJson = readFileSync(file, 'utf8');
const workflow = JSON.parse(rawJson);

type Row = Record<string, unknown>;
type WorkflowNode = {
  id: string;
  name: string;
  type: string;
  typeVersion: number;
  position: [number, number];
  parameters: Record<string, any>;
};

const nodes: WorkflowNode[] = workflow.nodes;
const byName = (name: string) => {
  const found = nodes.find((n) => n.name === name);
  if (!found) throw new Error(`Missing node: ${name}`);
  return found;
};
const params = (name: string) => byName(name).parameters;
const setup = JSON.parse(params('Configure pipeline settings').jsonOutput);
const liveSettings = { ...setup, live: true, sheetId: 'synthetic-sheet-id' };

// Execute any embedded Code node with n8n's $input, $, and $runIndex bindings.
function runCode(
  name: string,
  input: Row[],
  sources: Record<string, Row | Row[]> = {},
  index = 0,
): any[] {
  const toItems = (rows: Row[]) => rows.map((json) => ({ json }));
  const all = () => toItems(input);
  const fn = new Function('$input', '$', '$runIndex', params(name).jsCode);
  return fn(
    { first: () => all()[0], all },
    (step: string) => {
      const value = sources[step];
      const list = Array.isArray(value) ? value : value !== undefined ? [value] : [];
      return {
        first: () => toItems(list)[0],
        all: () => toItems(list),
      };
    },
    index,
  ).map((item: { json: Row }) => item.json);
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

describe('Flagship HubSpot + Google Sheets + OpenAI + Gmail + Slack pipeline', () => {
  it('uses built-in Cloud-ready nodes only, zero credentials/secrets, safe defaults, and valid wiring', () => {
    expect(workflow.name).toBe(
      'Qualify HubSpot & Google Sheets Leads with Catch-All Verification, AI Drafts & Slack Alerts',
    );
    expect(workflow.active).toBe(false);

    // Built-in node allowlist & zero credentials embedded
    for (const node of nodes) {
      const isBuiltIn =
        node.type.startsWith('n8n-nodes-base.') ||
        node.type === '@n8n/n8n-nodes-langchain.openAi';
      expect(isBuiltIn, `Unexpected node type on ${node.name}: ${node.type}`).toBe(true);
      expect('credentials' in node, `Embedded credentials found on ${node.name}`).toBe(false);
    }

    // Zero hardcoded secrets, literal emails, or 10+ digit phone-like strings in static JSON
    expect(rawJson).not.toMatch(/\bak_[A-Za-z0-9]{12,}/);
    expect(rawJson).not.toMatch(/\bsk-[A-Za-z0-9]{12,}/);
    expect(rawJson).not.toMatch(/xox[baprs]-/i);
    expect(rawJson).not.toMatch(/\$4 free credit/i);
    expect(rawJson).not.toMatch(/up to 500 finds/i);
    expect(rawJson.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? []).toEqual([]);
    expect(rawJson.match(/\b\d{10,}\b/g) ?? []).toEqual([]);

    // Descriptive node naming (zero generic default names)
    const genericNameRe =
      /^(HTTP Request|Code|IF|If|Switch|Set|Wait|Merge|Slack|HubSpot|Gmail|Google Sheets)\d*$/i;
    const uniqueNames = new Set<string>();
    const uniqueIds = new Set<string>();
    for (const node of nodes) {
      expect(node.name).not.toMatch(genericNameRe);
      expect(uniqueNames.has(node.name), `Duplicate node name: ${node.name}`).toBe(false);
      expect(uniqueIds.has(node.id), `Duplicate node id: ${node.id}`).toBe(false);
      uniqueNames.add(node.name);
      uniqueIds.add(node.id);
    }

    // All connections reference valid existing nodes
    for (const [src, cfg] of Object.entries(workflow.connections as Record<string, any>)) {
      expect(uniqueNames.has(src), `Dangling connection source: ${src}`).toBe(true);
      for (const branch of cfg.main as Array<Array<{ node: string }>>) {
        for (const edge of branch) {
          expect(uniqueNames.has(edge.node), `Dangling connection target: ${edge.node}`).toBe(true);
        }
      }
    }

    // Verify all 6 popular systems + exact API/safety contracts
    expect(byName('Run on daily schedule').type).toBe('n8n-nodes-base.scheduleTrigger');
    expect(byName('Run on daily schedule').typeVersion).toBe(1.2);
    expect(byName('Run manually').type).toBe('n8n-nodes-base.manualTrigger');
    expect(byName('Capture workflow errors').type).toBe('n8n-nodes-base.errorTrigger');

    const httpNodes = nodes.filter((n) => n.type === 'n8n-nodes-base.httpRequest');
    expect(httpNodes.map((n) => n.parameters.url)).toEqual([
      'https://inboxfound.com/api/v1/account',
      'https://inboxfound.com/api/v1/find/batch',
      'https://inboxfound.com/api/v1/verify/batch',
      'https://inboxfound.com/api/v1/jobs/batch',
    ]);
    for (const http of httpNodes) {
      expect(http.typeVersion).toBe(4.2);
      expect(http.parameters.authentication).toBe('genericCredentialType');
      expect(http.parameters.genericAuthType).toBe('httpHeaderAuth');
      expect(http.parameters.options.redirect.redirect.followRedirects).toBe(false);
      expect(http.parameters.options.timeout).toBe(35000);
    }

    const hubspotNodes = nodes.filter((n) => n.type === 'n8n-nodes-base.hubspot');
    expect(hubspotNodes).toHaveLength(4);
    expect(hubspotNodes.every((n) => n.typeVersion === 2.1)).toBe(true);
    expect(params('Promote verified contact in HubSpot').additionalFields.lifeCycleStage).toBe(
      'marketingqualifiedlead',
    );

    const sheetsUpdate = params('Update verified rows in Google Sheets');
    expect(byName('Update verified rows in Google Sheets').typeVersion).toBe(4.7);
    expect(sheetsUpdate.operation).toBe('update');
    expect(sheetsUpdate.options.cellFormat).toBe('RAW');
    expect(sheetsUpdate.columns.matchingColumns).toEqual(['email']);
    expect(params('Append suppressed invalids to Sheet').operation).toBe('append');
    expect(params('Append $0 review queue to Sheet').operation).toBe('append');

    expect(byName('Draft personalized B2B intro with OpenAI').type).toBe(
      '@n8n/n8n-nodes-langchain.openAi',
    );
    expect(byName('Draft personalized B2B intro with OpenAI').typeVersion).toBe(1.8);

    const gmailNodes = nodes.filter((n) => n.type === 'n8n-nodes-base.gmail');
    expect(gmailNodes).toHaveLength(1);
    expect(gmailNodes[0]!.typeVersion).toBe(2.1);
    expect(gmailNodes[0]!.parameters.resource).toBe('draft');
    expect(gmailNodes[0]!.parameters.operation).toBe('create');

    const slackNodes = nodes.filter((n) => n.type === 'n8n-nodes-base.slack');
    expect(slackNodes).toHaveLength(3);
    expect(slackNodes.every((n) => n.typeVersion === 2.3)).toBe(true);

    expect(params('Hash deterministic retry keys').type).toBe('SHA256');
    expect(byName('Wait five seconds').typeVersion).toBe(1.1);
    expect(setup.live).toBe(false);
    expect(setup.maxLeadsPerRun).toBe(25);
    expect(setup.createGmailDrafts).toBe(false);
    expect(setup.slackChannelId).toBe('YOUR_SLACK_CHANNEL_ID');
  });

  it('passes n8n Creator Portal canvas geometry and sticky-note documentation checks', () => {
    const stickies = nodes.filter((n) => n.type === 'n8n-nodes-base.stickyNote');
    const functional = nodes.filter((n) => n.type !== 'n8n-nodes-base.stickyNote');

    // Stickies appear first so they render cleanly behind functional nodes
    const firstFuncIdx = nodes.findIndex((n) => n.type !== 'n8n-nodes-base.stickyNote');
    const lastStickyIdx = nodes.map((n) => n.type).lastIndexOf('n8n-nodes-base.stickyNote');
    expect(lastStickyIdx).toBeLessThan(firstFuncIdx);

    // 1 top-left default-yellow main overview + 18 neutral (color: 7) tight section stickies
    expect(stickies).toHaveLength(19);
    const master = stickies.find((s) => s.parameters.color === undefined)!;
    expect(master).toBeDefined();
    expect(master.name).toBe('Pipeline Overview & Setup Guide');
    expect(master.position[0]).toBeLessThan(0);
    expect(master.parameters.width).toBeGreaterThanOrEqual(540);
    expect(master.parameters.height).toBeGreaterThanOrEqual(880);

    const guide = String(master.parameters.content);
    const guideWordCount = guide.split(/\s+/).filter(Boolean).length;
    expect(guideWordCount).toBeGreaterThanOrEqual(100);
    expect(guideWordCount).toBeLessThanOrEqual(300);
    for (const heading of [
      '### How it works',
      '### Setup steps',
      '- [ ] ',
      '### Customization',
    ]) {
      expect(guide).toContain(heading);
    }
    expect(guide).toContain('$0.008/find');
    expect(guide).toContain('$0.002/verify');
    expect(guide).toContain('$0.25');
    expect(guide).toContain('$0');

    const sections = stickies.filter((s) => s !== master);
    expect(sections).toHaveLength(18);
    for (const section of sections) {
      expect(section.parameters.color).toBe(7);
      const words = String(section.parameters.content).split(/\s+/).filter(Boolean).length;
      expect(words, `Section sticky "${section.name}" exceeds 50 words (${words})`).toBeLessThanOrEqual(50);
    }

    // Zero sticky-note-to-sticky-note overlaps (enforcing >= 48px minimum gap)
    const MIN_STICKY_GAP = 48;
    for (let i = 0; i < stickies.length; i++) {
      for (let j = i + 1; j < stickies.length; j++) {
        const a = stickies[i]!;
        const b = stickies[j]!;
        const ax1 = a.position[0];
        const ay1 = a.position[1];
        const ax2 = ax1 + a.parameters.width;
        const ay2 = ay1 + a.parameters.height;
        const bx1 = b.position[0];
        const by1 = b.position[1];
        const bx2 = bx1 + b.parameters.width;
        const by2 = by1 + b.parameters.height;
        const tooClose = !(
          ax2 + MIN_STICKY_GAP <= bx1 ||
          bx2 + MIN_STICKY_GAP <= ax1 ||
          ay2 + MIN_STICKY_GAP <= by1 ||
          by2 + MIN_STICKY_GAP <= ay1
        );
        expect(tooClose, `Sticky overlap or tight gap between "${a.name}" and "${b.name}"`).toBe(false);
      }
    }

    // Zero node-to-node collisions
    for (let i = 0; i < functional.length; i++) {
      for (let j = i + 1; j < functional.length; j++) {
        const a = functional[i]!;
        const b = functional[j]!;
        const dx = Math.abs(a.position[0] - b.position[0]);
        const dy = Math.abs(a.position[1] - b.position[1]);
        const collides = dx < 180 && dy < 150;
        expect(
          collides,
          `Node collision between "${a.name}" (${a.position}) and "${b.name}" (${b.position})`,
        ).toBe(false);
      }
    }

    // Every functional node is framed inside exactly 1 section sticky below its header text
    const mx1 = master.position[0];
    const my1 = master.position[1];
    const mx2 = mx1 + master.parameters.width;
    const my2 = my1 + master.parameters.height;
    for (const node of functional) {
      const [nx, ny] = node.position;
      const nw = 96;
      const nh = node.type === 'n8n-nodes-base.switch' ? 128 : 96;
      const inMaster = nx + nw + 48 > mx1 && nx < mx2 + 48 && ny + nh + 48 > my1 && ny < my2 + 48;
      expect(inMaster, `Node "${node.name}" overlaps master sticky note`).toBe(false);
      const enclosing = sections.filter(
        (p) =>
          nx >= p.position[0] + 48 &&
          nx + nw <= p.position[0] + p.parameters.width - 48 &&
          ny >= p.position[1] + 128 &&
          ny + nh <= p.position[1] + p.parameters.height - 64,
      );
      expect(
        enclosing,
        `Node "${node.name}" must be cleanly framed in exactly 1 section sticky`,
      ).toHaveLength(1);
    }
  });

  it('runs safe dry-run mode end-to-end with hygiene filtering, dual lanes, and PII-free summary', () => {
    const synthetic = runCode('Load dry-run synthetic leads', [setup]);
    expect(synthetic).toHaveLength(8);
    expect(() => runCode('Load dry-run synthetic leads', [liveSettings])).toThrow(/live is false/);

    const plan = runCode('Normalize, deduplicate & filter leads', synthetic, {
      'Configure pipeline settings': setup,
    })[0];

    expect(plan).toMatchObject({
      live: false,
      dry_run: true,
      total_input: 8,
      eligible_total: 4,
      selected_total: 4,
      remaining_backlog: 0,
      find_count: 1,
      verify_count: 3,
      hygiene_skipped_count: 4,
      skipped: {
        duplicate: 1,
        syntax_error: 1,
        disposable_domain: 1,
        consumer_domain: 0,
        role_address: 1,
        already_checked: 0,
        other_status: 0,
      },
      max_spend_micros: 14000,
      max_spend_usd: 0.014,
    });
    expect(plan.findJobs[0].domain).toBe('vanguard.example.com');
    expect(plan.verifyJobs[0].domain).toBe('northstar.example.com');

    const dryRun = runCode('Simulate dry-run pipeline outcomes', [plan])[0];
    expect(dryRun).toMatchObject({
      dry_run: true,
      api_calls_made: 0,
      crm_updated: false,
      sheets_updated: false,
      gmail_drafts_created: 0,
      slack_posted: false,
      verdicts: {
        verified: 2,
        found: 1,
        catch_all_recovered: 1,
        invalid: 1,
        unresolved_catch_all: 1,
        hygiene_skipped: 4,
      },
      estimated_max_spend_usd: 0.014,
      simulated_spend_usd: 0.012,
      cost_per_qualified_lead_usd: 0.006,
    });
    // Strictly PII-free dry-run report
    expect(JSON.stringify(dryRun)).not.toContain('@');
    expect(JSON.stringify(dryRun)).not.toContain('Elena');
    expect(JSON.stringify(dryRun)).not.toContain('Kowalski');
  });

  it('normalizes HubSpot & Sheets inputs, enforces maxLeadsPerRun cap, and guards scopes/rates/balance', () => {
    const taggedHubSpot = runCode('Tag HubSpot leads', [
      {
        vid: 901,
        properties: {
          email: { value: 'casey@example.com' },
          firstname: { value: 'Casey' },
          lastname: { value: 'Morgan' },
          company: { value: 'Orbit Corp' },
          website: { value: 'https://www.orbit.example.com/contact' },
          hs_lead_status: { value: 'catch_all' },
        },
      },
    ]);
    expect(taggedHubSpot[0]).toMatchObject({
      source: 'hubspot',
      hubspot_id: '901',
      full_name: 'Casey Morgan',
      email: 'casey@example.com',
      status: 'catch_all',
    });
    expect(runCode('Tag HubSpot leads', [{}])).toEqual([{ _skip_source: true, source: 'hubspot' }]);

    const taggedSheets = runCode('Tag Google Sheets leads', [
      {
        email: '  Alex@Example.org ',
        first_name: 'Alex',
        last_name: 'Kim',
        company: 'North Co',
        domain: 'north.example.org',
        status: 'risky',
      },
    ]);
    expect(taggedSheets[0]).toMatchObject({
      source: 'google_sheets',
      email: '  Alex@Example.org ',
      full_name: 'Alex Kim',
    });
    expect(runCode('Tag Google Sheets leads', [{}])).toEqual([
      { _skip_source: true, source: 'google_sheets' },
    ]);

    // Settings validation & consumer-domain find filtering + 25-lead cap
    expect(() =>
      runCode('Normalize, deduplicate & filter leads', [], {
        'Configure pipeline settings': { ...liveSettings, live: 'yes' },
      }),
    ).toThrow(/boolean/);
    expect(() =>
      runCode('Normalize, deduplicate & filter leads', [], {
        'Configure pipeline settings': { ...liveSettings, runTag: 'bad tag!' },
      }),
    ).toThrow(/runTag/);

    const bulkRows: Row[] = [
      { _skip_source: true, source: 'hubspot' },
      { source: 'hubspot', full_name: 'Consumer User', domain: 'gmail.com', email: '' },
      ...Array.from({ length: 10 }, (_, i) => ({
        source: 'hubspot',
        full_name: `Find Person ${i}`,
        domain: `https://www.find${i}.example.com/team`,
        email: '',
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        source: 'google_sheets',
        full_name: `Verify Person ${i}`,
        email: `verify${i}@example.org`,
        status: 'catch_all',
      })),
    ];

    const plan = runCode('Normalize, deduplicate & filter leads', bulkRows, {
      'Configure pipeline settings': liveSettings,
    })[0];
    expect(plan).toMatchObject({
      live: true,
      eligible_total: 30,
      selected_total: 25,
      remaining_backlog: 5,
      find_count: 10,
      verify_count: 15,
      max_spend_micros: 10 * 8000 + 15 * 2000,
      max_spend_usd: 0.11,
    });
    expect(plan.skipped.consumer_domain).toBe(1);

    // Pre-flight scope, rate, and budget guard
    const checkBudget = (account: Row) =>
      runCode('Verify scopes, rates & budget', [account], {
        'Normalize, deduplicate & filter leads': plan,
      })[0];

    expect(() =>
      checkBudget({ scopes: ['verify'], rates: { findMicros: 8000, verifyMicros: 2000 }, availableMicros: 500000 }),
    ).toThrow(/find scope/);
    expect(() =>
      checkBudget({ scopes: ['find'], rates: { findMicros: 8000, verifyMicros: 2000 }, availableMicros: 500000 }),
    ).toThrow(/verify scope/);
    expect(() =>
      checkBudget({ scopes: ['find', 'verify'], rates: { findMicros: 9000, verifyMicros: 2000 }, availableMicros: 500000 }),
    ).toThrow(/find rate/);
    expect(() =>
      checkBudget({ scopes: ['find', 'verify'], rates: { findMicros: 8000, verifyMicros: 3000 }, availableMicros: 500000 }),
    ).toThrow(/verify rate/);

    // Insufficient balance routes cleanly to Slack low-balance alert without throwing or spending
    const lowBalance = checkBudget({
      scopes: ['find', 'verify'],
      rates: { findMicros: 8000, verifyMicros: 2000 },
      availableMicros: 50000,
    });
    expect(lowBalance).toMatchObject({
      sufficient_balance: false,
      available_usd: 0.05,
      max_spend_usd: 0.11,
      shortfall_usd: 0.06,
    });
    expect(lowBalance.low_balance_slack_text).toContain('Low Balance');
    expect(lowBalance.low_balance_slack_text).not.toContain('@');

    // Sufficient balance passes
    const okBalance = checkBudget({
      scopes: ['find', 'verify'],
      rates: { findMicros: 8000, verifyMicros: 2000 },
      availableMicros: 250000,
    });
    expect(okBalance.sufficient_balance).toBe(true);
    expect(okBalance.shortfall_usd).toBe(0);
  });

  it('builds deterministic dual-lane batches, chunks polling <=20 IDs, bounds at 30 rounds, and checks identity', () => {
    // 25 leads (5 find + 20 verify) to prove polling chunks 25 IDs into [20, 5] for POST /api/v1/jobs/batch
    const leads: Row[] = [
      ...Array.from({ length: 5 }, (_, i) => ({
        source: 'hubspot',
        first_name: 'Find',
        last_name: `User${i}`,
        full_name: `Find User${i}`,
        company: `FindCo ${i}`,
        domain: `find${i}.example.com`,
        email: '',
      })),
      ...Array.from({ length: 20 }, (_, i) => ({
        source: 'google_sheets',
        first_name: 'Verify',
        last_name: `User${i}`,
        full_name: `Verify User${i}`,
        company: `VerifyCo ${i}`,
        domain: 'example.org',
        email: `v${i}@example.org`,
        status: 'catch_all',
      })),
    ];

    const plan = runCode('Normalize, deduplicate & filter leads', leads, {
      'Configure pipeline settings': liveSettings,
    })[0];

    const expanded = runCode('Expand leads for key hashing', [{}], {
      'Normalize, deduplicate & filter leads': plan,
    });
    expect(expanded).toHaveLength(25);

    const hashed = expanded.map((row) => ({ ...row, idempotency_hash: sha256(row.hash_input) }));
    const batches = runCode('Build Find & Verify batches', hashed)[0];
    expect(batches.has_find).toBe(true);
    expect(batches.has_verify).toBe(true);
    expect(batches.findRequests).toHaveLength(5);
    expect(batches.verifyRequests).toHaveLength(20);
    // Strict API shapes (no extra keys)
    expect(Object.keys(batches.findRequests[0]).sort()).toEqual(['domain', 'key', 'name']);
    expect(Object.keys(batches.verifyRequests[0]).sort()).toEqual(['email', 'key']);
    expect(batches.findRequests[0].key).toMatch(/^find_[a-f0-9]{64}$/);
    expect(batches.verifyRequests[0].key).toMatch(/^verify_[a-f0-9]{64}$/);

    // Simulate admission responses (including 1 capacity retry on verify index 19)
    const findResults = batches.findRequests.map((req: any, i: number) => ({
      ...req,
      error: null,
      job: {
        id: `find-job-${i}`,
        operation: 'find',
        execution_state: 'queued',
        charged_micros: 0,
        result: null,
      },
    }));
    const verifyResults = batches.verifyRequests.map((req: any, i: number) =>
      i === 19
        ? { ...req, error: 'job_capacity_limit', job: null }
        : {
            ...req,
            error: null,
            job: {
              id: `verify-job-${i}`,
              operation: 'verify',
              execution_state: 'queued',
              charged_micros: 0,
              result: null,
            },
          },
    );

    const afterFind = runCode('Record find batch response', [{ results: findResults }], {
      'Build Find & Verify batches': batches,
    })[0];
    expect(afterFind.findResults).toHaveLength(5);
    expect(afterFind.has_verify).toBe(true);

    // Also test Skip empty find batch path
    const skippedFind = runCode('Skip empty find batch', [
      { has_verify: true, verifyRequests: batches.verifyRequests },
    ])[0];
    expect(skippedFind.findResults).toEqual([]);

    // Also test find-only batch manifest (has_verify === false)
    const findOnlyManifest = runCode(
      'Store admitted batch manifest',
      [{ findResults, has_verify: false, verifyRequests: [] }],
      {
        'Build Find & Verify batches': { ...batches, has_find: true, has_verify: false },
        'Record find batch response': { findResults },
      },
    )[0];
    expect(findOnlyManifest.findResults).toHaveLength(5);
    expect(findOnlyManifest.verifyResults).toEqual([]);

    // Also test verify-only batch manifest (has_find === false)
    const verifyOnlyManifest = runCode(
      'Store admitted batch manifest',
      [{ results: verifyResults }],
      {
        'Build Find & Verify batches': { ...batches, has_find: false, has_verify: true },
      },
    )[0];
    expect(verifyOnlyManifest.findResults).toEqual([]);
    expect(verifyOnlyManifest.verifyResults).toHaveLength(20);

    const manifest = runCode('Store admitted batch manifest', [{ results: verifyResults }], {
      'Build Find & Verify batches': batches,
      'Record find batch response': afterFind,
    })[0];
    expect(manifest.findResults).toHaveLength(5);
    expect(manifest.verifyResults).toHaveLength(20);

    const pollSources = {
      'Build Find & Verify batches': batches,
      'Store admitted batch manifest': manifest,
    };

    // Round 0: 24 admitted jobs -> chunked into [20, 4] for POST /api/v1/jobs/batch!
    const round0 = runCode('Match jobs & check progress', [manifest], pollSources, 0);
    expect(round0).toHaveLength(2);
    expect(round0[0].poll).toBe(true);
    expect(round0[0].ids).toHaveLength(20);
    expect(round0[1].ids).toHaveLength(4);

    // Round 30 cap: stops polling even if still queued
    const allQueuedJobs = [
      ...findResults.map((r: any) => r.job),
      ...verifyResults.filter((r: any) => r.job).map((r: any) => r.job),
    ];
    const round30 = runCode(
      'Match jobs & check progress',
      [{ jobs: allQueuedJobs.slice(0, 20) }, { jobs: allQueuedJobs.slice(20) }],
      pollSources,
      30,
    );
    expect(round30).toHaveLength(1);
    expect(round30[0].poll).toBe(false);

    // Identity mismatch detection: missing job ID throws
    expect(() =>
      runCode('Match jobs & check progress', [{ jobs: [] }], pollSources, 1),
    ).toThrow(/identity mismatch/i);

    // Settle all 24 admitted jobs across all verdict types
    const settledFindJobs = findResults.map((r: any, i: number) => ({
      ...r.job,
      execution_state: i === 4 ? 'incomplete' : 'complete',
      charged_micros: i < 2 ? 8000 : 0,
      result: {
        operation: 'find',
        status: ['found', 'found', 'not_found', 'unknown', 'found'][i],
        email: i < 2 ? `f.user${i}@find${i}.example.com` : null,
        domain: r.domain,
        reason: i < 2 ? 'qualified' : i === 2 ? 'all_rejected' : 'unconfirmed',
        confidence: i < 2 ? 'high' : null,
        provider: 'google',
      },
    }));
    const settledVerifyJobs = verifyResults
      .filter((r: any) => r.job)
      .map((r: any, i: number) => ({
        ...r.job,
        execution_state: i === 18 ? 'review' : 'complete',
        charged_micros: i < 10 ? 2000 : 0,
        result: {
          operation: 'verify',
          status: i < 6 ? 'valid' : i < 10 ? 'invalid' : i < 15 ? 'catch_all' : 'unknown',
          email: r.email,
          reason: i < 6 ? 'profile_linked' : i < 10 ? 'recipient_rejected' : 'catch_all_domain',
          provider: 'microsoft',
        },
      }));

    // Identity mismatch detection: tampered verify email throws
    const tamperedVerify = settledVerifyJobs.map((j: any) => ({ ...j, result: { ...j.result } }));
    tamperedVerify[0].result.email = 'spoofed@example.org';
    expect(() =>
      runCode(
        'Match jobs & check progress',
        [{ jobs: settledFindJobs }, { jobs: tamperedVerify }],
        pollSources,
        2,
      ),
    ).toThrow(/identity mismatch/i);

    // Identity mismatch detection: tampered find domain throws
    const tamperedFind = settledFindJobs.map((j: any) => ({ ...j, result: { ...j.result } }));
    tamperedFind[0].result.domain = 'other.example.com';
    expect(() =>
      runCode(
        'Match jobs & check progress',
        [{ jobs: tamperedFind }, { jobs: settledVerifyJobs }],
        pollSources,
        2,
      ),
    ).toThrow(/identity mismatch/i);

    // Clean final settlement across 2 polled chunks
    const settled = runCode(
      'Match jobs & check progress',
      [{ jobs: [...settledFindJobs, ...settledVerifyJobs.slice(0, 15)] }, { jobs: settledVerifyJobs.slice(15) }],
      pollSources,
      2,
    );
    expect(settled).toHaveLength(1);
    expect(settled[0].poll).toBe(false);
    expect(settled[0].records).toHaveLength(25);

    // 4-way verdict classification
    const classified = runCode('Classify 4-way verdicts', settled, {
      'Configure pipeline settings': liveSettings,
    });
    const byCategory = (cat: string) => classified.filter((r) => r.verdict_category === cat);
    expect(byCategory('verified')).toHaveLength(8); // 2 found + 6 valid
    expect(byCategory('invalid')).toHaveLength(5); // 1 not_found + 4 invalid
    expect(byCategory('unresolved_catch_all')).toHaveLength(9); // 1 find unknown + 5 catch_all + 3 verify unknown
    expect(byCategory('retry')).toHaveLength(3); // 1 incomplete + 1 review + 1 job_capacity_limit retry

    // Prepare verified Sheet updates
    const sheetUpdates = runCode('Prepare verified Sheet updates', byCategory('verified'), {
      'Configure pipeline settings': liveSettings,
    });
    expect(sheetUpdates).toHaveLength(8);
    expect(sheetUpdates[0]).toHaveProperty('inboxfound_status');
    expect(
      runCode('Prepare verified Sheet updates', byCategory('verified'), {
        'Configure pipeline settings': { ...liveSettings, useGoogleSheets: false },
      }),
    ).toEqual([]);

    // Format Gmail draft payload (handles markdown-fenced JSON & plain text fallback)
    const verifiedTwo = byCategory('verified').slice(0, 2);
    const formattedDrafts = runCode(
      'Format Gmail draft payload',
      [
        { message: { content: '```json\n{"subject":"Quick hello","body":"Hi there, short intro."}\n```' } },
        { message: { content: 'Plain text draft body for review.' } },
      ],
      {
        'Classify 4-way verdicts': verifiedTwo,
        'Configure pipeline settings': liveSettings,
      },
    );
    expect(formattedDrafts[0]).toMatchObject({
      to_email: verifiedTwo[0].email,
      subject: 'Quick hello',
      body: 'Hi there, short intro.',
    });
    expect(formattedDrafts[1].to_email).toBe(verifiedTwo[1].email);
    expect(formattedDrafts[1].body).toBe('Plain text draft body for review.');
    expect(() =>
      runCode(
        'Format Gmail draft payload',
        [{ message: { content: '{"subject":"Hi","body":"Hello"}' } }],
        {
          'Classify 4-way verdicts': [{ verdict_category: 'verified', email: '' }],
          'Configure pipeline settings': liveSettings,
        },
      ),
    ).toThrow(/recipient email/);

    // Log pending & retry jobs (PII-free)
    const retryLog = runCode('Log pending & retry jobs', byCategory('retry'), {
      'Configure pipeline settings': liveSettings,
    })[0];
    expect(retryLog).toMatchObject({
      retry_queue_total: 3,
      counts: { pending: 0, incomplete: 1, review: 1, retry: 1, check_input: 0 },
    });
    expect(JSON.stringify(retryLog)).not.toContain('@');

    // Build RevOps summary digest (exact spend & PII-free Slack text)
    const digest = runCode('Build RevOps summary digest', classified, {
      'Normalize, deduplicate & filter leads': plan,
    })[0];
    // Spend: 2 finds * $0.008 ($0.016) + 10 verifies * $0.002 ($0.020) = $0.036; 8 qualified -> $0.0045/lead
    expect(digest).toMatchObject({
      batch_size: 25,
      verified_total: 8,
      found_count: 2,
      catch_all_recovered_count: 6,
      invalid_bounces_prevented: 5,
      unresolved_catch_all_count: 9,
      retry_or_incomplete_count: 3,
      total_spend_micros: 36000,
      total_spend_usd: 0.036,
      cost_per_qualified_lead_usd: 0.0045,
    });
    expect(digest.slack_text).toContain('Qualified & Verified');
    expect(digest.slack_text).not.toContain('@');
    const zeroQualifiedDigest = runCode(
      'Build RevOps summary digest',
      byCategory('invalid'),
      { 'Normalize, deduplicate & filter leads': plan },
    )[0];
    expect(zeroQualifiedDigest.cost_per_qualified_lead_usd).toBeNull();

    // Error alert formatter redacts emails and Bearer tokens
    const errorAlert = runCode('Format workflow error alert', [
      {
        workflow: { name: workflow.name },
        execution: {
          id: 'exec-42',
          lastNodeExecuted: 'Submit catch-all verify batch',
          error: {
            message: 'HTTP 401 with Bearer ak_live_secret123456 for user@example.org',
          },
        },
      },
    ])[0];
    expect(errorAlert.sanitized_error).not.toContain('ak_live_secret123456');
    expect(errorAlert.sanitized_error).not.toContain('user@example.org');
    expect(errorAlert.slack_error_text).toContain('Bearer [redacted]');
    expect(errorAlert.slack_error_text).toContain('[redacted-email]');
  });

  it('never references multi-output IF/Switch nodes via $() and sets explicit Slack/OpenAI resource+operation', () => {
    const typeByName = new Map(nodes.map((n) => [n.name, n.type]));
    for (const node of nodes) {
      const serialized = JSON.stringify(node.parameters || {});
      for (const match of serialized.matchAll(/\$\((?:\\"|')([^'"\\]+)(?:\\"|')\)/g)) {
        const refType = typeByName.get(match[1]);
        expect(refType, `Dangling ref $('${match[1]}') in ${node.name}`).toBeTruthy();
        expect(
          refType !== 'n8n-nodes-base.if' && refType !== 'n8n-nodes-base.switch',
          `Node "${node.name}" must not call $('${match[1]}') on multi-output node (${refType})`,
        ).toBe(true);
      }
      if (node.type === 'n8n-nodes-base.slack') {
        expect(node.parameters.resource).toBe('message');
        expect(node.parameters.operation).toBe('post');
      }
      if (node.type === '@n8n/n8n-nodes-langchain.openAi') {
        expect(node.parameters.resource).toBe('text');
        expect(node.parameters.operation).toBe('message');
      }
    }
    const overview = nodes.find((n) => n.name === 'Pipeline Overview & Setup Guide')!;
    expect(overview.parameters.height).toBeGreaterThanOrEqual(880);
  });
});
