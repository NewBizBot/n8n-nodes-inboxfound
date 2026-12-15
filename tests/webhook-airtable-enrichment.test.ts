import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const file = 'examples/cloud-ready/webhook-airtable-openai-slack-lead-enrichment.json';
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
const setup = JSON.parse(params('Configure enrichment settings').jsonOutput);
const liveSettings = { ...setup, live: true, _triggerSource: 'webhook' };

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

// Verbatim n8n #13868 estimateStickyTextHeight helper to guarantee node placement below sticky text.
function estimateStickyTextHeight(content: string, stickyWidth: number): number {
  const lines = content.split('\n').filter((l) => l.trim().length > 0);
  const titleLine = lines[0] ?? '';
  const descText = lines.slice(1).join(' ').trim();
  const charsPerLine = Math.max(1, Math.floor(stickyWidth / 9));
  let height = 24;
  height += Math.ceil(titleLine.length / charsPerLine) * 36;
  if (descText) {
    height += 12;
    height += Math.ceil(descText.length / charsPerLine) * 22;
  }
  height += 20;
  return Math.max(80, height);
}

// Verbatim n8n #13868 Collision Detector (Pass 1: sticky-to-sticky GAP=32; Pass 2: foreign node NODE_GAP=16).
function runN8nCollisionDetector(wf: { nodes: WorkflowNode[] }) {
  const GRID = 16;
  const GAP = 32;
  const NODE_GAP = 16;
  const MAX_FIX_PASSES = 10;

  const clone = JSON.parse(JSON.stringify(wf)) as { nodes: WorkflowNode[] };
  const snapToGrid = (val: number) => Math.round(val / GRID) * GRID;

  const stickies: WorkflowNode[] = [];
  const regularNodes: WorkflowNode[] = [];
  for (const node of clone.nodes) {
    if (node.type === 'n8n-nodes-base.stickyNote') stickies.push(node);
    else regularNodes.push(node);
  }

  const stickyRect = (s: WorkflowNode) => ({
    id: s.id,
    x: s.position[0],
    y: s.position[1],
    w: Number(s.parameters.width || 240),
    h: Number(s.parameters.height || 180),
    right() {
      return this.x + this.w;
    },
    bottom() {
      return this.y + this.h;
    },
  });

  const nodeRect = (n: WorkflowNode) => ({
    id: n.id,
    x: n.position[0],
    y: n.position[1],
    w: 96,
    h: 96,
    right() {
      return this.x + this.w;
    },
    bottom() {
      return this.y + this.h;
    },
  });

  const rectsOverlap = (
    a: { x: number; y: number; right(): number; bottom(): number },
    b: { x: number; y: number; right(): number; bottom(): number },
    gap: number,
  ) =>
    !(
      a.right() + gap <= b.x ||
      b.right() + gap <= a.x ||
      a.bottom() + gap <= b.y ||
      b.bottom() + gap <= a.y
    );

  const nodeInsideSticky = (
    nodeR: ReturnType<typeof nodeRect>,
    stickyR: ReturnType<typeof stickyRect>,
  ) =>
    nodeR.x >= stickyR.x &&
    nodeR.y >= stickyR.y &&
    nodeR.right() <= stickyR.right() &&
    nodeR.bottom() <= stickyR.bottom();

  const stickyOwnership: Record<string, Set<string>> = {};
  for (const s of stickies) {
    const sr = stickyRect(s);
    stickyOwnership[s.id] = new Set();
    for (const n of regularNodes) {
      if (nodeInsideSticky(nodeRect(n), sr)) {
        stickyOwnership[s.id]!.add(n.id);
      }
    }
  }

  let collisionsFound = 0;

  const sortedStickies = [...stickies].sort((a, b) => {
    const aIsMain = !a.parameters.color;
    const bIsMain = !b.parameters.color;
    if (aIsMain && !bIsMain) return -1;
    if (!aIsMain && bIsMain) return 1;
    if (a.position[0] !== b.position[0]) return a.position[0] - b.position[0];
    return a.position[1] - b.position[1];
  });

  for (let pass = 0; pass < MAX_FIX_PASSES; pass++) {
    let fixedAny = false;
    for (let i = 0; i < sortedStickies.length; i++) {
      for (let j = i + 1; j < sortedStickies.length; j++) {
        const a = stickyRect(sortedStickies[i]!);
        const b = stickyRect(sortedStickies[j]!);
        if (!rectsOverlap(a, b, GAP)) continue;
        collisionsFound++;
        fixedAny = true;
        const overX = Math.min(a.right(), b.right()) - Math.max(a.x, b.x) + GAP;
        const overY = Math.min(a.bottom(), b.bottom()) - Math.max(a.y, b.y) + GAP;
        let dx = 0;
        let dy = 0;
        if (overX <= overY) {
          dx = overX;
          if (b.x + b.w / 2 < a.x + a.w / 2) dx = -dx;
        } else {
          dy = overY;
          if (b.y + b.h / 2 < a.y + a.h / 2) dy = -dy;
        }
        dx = snapToGrid(dx);
        dy = snapToGrid(dy);
        sortedStickies[j]!.position[0] += dx;
        sortedStickies[j]!.position[1] += dy;
        const ownedIds = stickyOwnership[sortedStickies[j]!.id] || new Set();
        for (const node of regularNodes) {
          if (ownedIds.has(node.id)) {
            node.position[0] = snapToGrid(node.position[0] + dx);
            node.position[1] = snapToGrid(node.position[1] + dy);
          }
        }
      }
    }
    if (!fixedAny) break;
  }

  for (let pass = 0; pass < MAX_FIX_PASSES; pass++) {
    let fixedAny = false;
    for (const s of stickies) {
      const sr = stickyRect(s);
      const owned = stickyOwnership[s.id] || new Set();
      for (const n of regularNodes) {
        if (owned.has(n.id)) continue;
        const nr = nodeRect(n);
        if (!rectsOverlap(sr, nr, NODE_GAP)) continue;
        const overlapArea =
          Math.max(0, Math.min(sr.right(), nr.right()) - Math.max(sr.x, nr.x)) *
          Math.max(0, Math.min(sr.bottom(), nr.bottom()) - Math.max(sr.y, nr.y));
        if (overlapArea > 0) {
          collisionsFound++;
          fixedAny = true;
        }
      }
    }
    if (!fixedAny) break;
  }

  return { collisionsFound, hasCollisions: collisionsFound > 0 };
}

describe('Webhook + InboxFound + OpenAI ICP Scoring + Airtable + Slack enrichment template', () => {
  it('uses built-in Cloud-ready nodes only, zero credentials/secrets/PII/competitors, and exact API contracts', () => {
    expect(workflow.name).toBe(
      'Enrich Inbound Webhook Leads with InboxFound, OpenAI ICP Scoring, Airtable & Slack',
    );
    expect(workflow.active).toBe(false);

    // Built-in node allowlist & zero embedded credentials
    for (const node of nodes) {
      const isBuiltIn =
        node.type.startsWith('n8n-nodes-base.') ||
        node.type === '@n8n/n8n-nodes-langchain.openAi';
      expect(isBuiltIn, `Unexpected node type on ${node.name}: ${node.type}`).toBe(true);
      expect('credentials' in node, `Embedded credentials found on ${node.name}`).toBe(false);
    }

    // Zero hardcoded secrets, literal emails, 10+ digit numbers, stale pricing, or competitor brands
    expect(rawJson).not.toMatch(/\bak_[A-Za-z0-9]{12,}/);
    expect(rawJson).not.toMatch(/\bsk-[A-Za-z0-9]{12,}/);
    expect(rawJson).not.toMatch(/xox[baprs]-/i);
    expect(rawJson).not.toMatch(/\$4\b/);
    expect(rawJson).not.toMatch(/500 finds/i);
    expect(rawJson).not.toMatch(
      /\b(findymail|anymailfinder|zerobounce|neverbounce|hunter\.io|apollo\.io|clearbit|zoominfo|lusha|dropcontact|snov\.io|rocketreach|millionverifier|usebouncer)\b/i,
    );
    expect(rawJson.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? []).toEqual([]);
    expect(rawJson.match(/\b\d{10,}\b/g) ?? []).toEqual([]);

    // Descriptive unique node names (zero generic default names) & unique IDs
    const genericNameRe =
      /^(HTTP Request|Code|IF|If|Switch|Set|Wait|Merge|Slack|Airtable|Webhook|Crypto|OpenAI)\d*$/i;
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

    // Never reference multi-output IF/Switch nodes via $()
    const typeByName = new Map(nodes.map((n) => [n.name, n.type]));
    for (const node of nodes) {
      const serialized = JSON.stringify(node.parameters || {});
      for (const match of serialized.matchAll(/\$\((?:\\"|')([^'"\\]+)(?:\\"|')\)/g)) {
        const refType = typeByName.get(match[1]!);
        expect(refType, `Dangling ref $('${match[1]}') in ${node.name}`).toBeTruthy();
        expect(
          refType !== 'n8n-nodes-base.if' && refType !== 'n8n-nodes-base.switch',
          `Node "${node.name}" must not call $('${match[1]}') on multi-output node (${refType})`,
        ).toBe(true);
      }
    }

    // Verify all 6 popular systems & exact node typeVersions/contracts
    const webhook = byName('Receive inbound lead webhook');
    expect(webhook.type).toBe('n8n-nodes-base.webhook');
    expect(webhook.typeVersion).toBe(2);
    expect(webhook.parameters.httpMethod).toBe('POST');
    expect(webhook.parameters.path).toBe('inboxfound-lead-intake');
    expect(webhook.parameters.responseMode).toBe('responseNode');

    const manual = byName('Run manual dry-run');
    expect(manual.type).toBe('n8n-nodes-base.manualTrigger');
    expect(manual.typeVersion).toBe(1);

    const errTrig = byName('Capture workflow errors');
    expect(errTrig.type).toBe('n8n-nodes-base.errorTrigger');
    expect(errTrig.typeVersion).toBe(1);

    const settingsNode = byName('Configure enrichment settings');
    expect(settingsNode.type).toBe('n8n-nodes-base.set');
    expect(settingsNode.typeVersion).toBe(3.4);
    expect(settingsNode.parameters.mode).toBe('raw');
    expect(setup).toMatchObject({
      live: false,
      enableOpenAiScoring: false,
      airtableBaseId: 'YOUR_AIRTABLE_BASE_ID',
      airtableTableId: 'YOUR_AIRTABLE_TABLE_ID',
      slackChannelId: 'YOUR_SLACK_CHANNEL_ID',
      runTag: 'inbound-v1',
      maxPollRounds: 20,
    });

    // All 4 InboxFound HTTP Request nodes
    const httpNodes = nodes.filter((n) => n.type === 'n8n-nodes-base.httpRequest');
    expect(httpNodes.map((n) => n.parameters.url)).toEqual([
      'https://inboxfound.com/api/v1/account',
      'https://inboxfound.com/api/v1/find?wait=true',
      'https://inboxfound.com/api/v1/verify?wait=true',
      '=https://inboxfound.com/api/v1/jobs/{{ $json.id }}?wait=true',
    ]);
    for (const http of httpNodes) {
      expect(http.typeVersion).toBe(4.2);
      expect(http.parameters.authentication).toBe('genericCredentialType');
      expect(http.parameters.genericAuthType).toBe('httpHeaderAuth');
      expect(http.parameters.options.timeout).toBe(35000);
      expect(http.parameters.options.redirect.redirect.followRedirects).toBe(false);
    }
    // Find & Verify send Idempotency-Key header
    for (const name of ['Find work email (InboxFound)', 'Verify email mailbox (InboxFound)']) {
      const p = params(name);
      expect(p.sendHeaders).toBe(true);
      expect(p.headerParameters.parameters).toEqual([
        { name: 'Idempotency-Key', value: '={{ $json.idempotency_key }}' },
      ]);
    }

    // Crypto SHA-256 & Wait 5s
    const crypto = byName('Hash SHA-256 idempotency keys');
    expect(crypto.type).toBe('n8n-nodes-base.crypto');
    expect(crypto.typeVersion).toBe(1);
    expect(crypto.parameters.type).toBe('SHA256');

    const wait = byName('Wait five seconds');
    expect(wait.type).toBe('n8n-nodes-base.wait');
    expect(wait.typeVersion).toBe(1.1);
    expect(wait.parameters.amount).toBe(5);
    expect(wait.parameters.unit).toBe('seconds');

    // OpenAI ICP Scoring node
    const openAi = byName('Score verified lead ICP with OpenAI');
    expect(openAi.type).toBe('@n8n/n8n-nodes-langchain.openAi');
    expect(openAi.typeVersion).toBe(1.8);
    expect(openAi.parameters.resource).toBe('text');
    expect(openAi.parameters.operation).toBe('message');

    // Airtable v2.1 upsert nodes
    const airtableNodes = nodes.filter((n) => n.type === 'n8n-nodes-base.airtable');
    expect(airtableNodes).toHaveLength(3);
    for (const at of airtableNodes) {
      expect(at.typeVersion).toBe(2.1);
      expect(at.parameters.resource).toBe('record');
      expect(at.parameters.operation).toBe('upsert');
      expect(at.parameters.base.value).toContain('YOUR_AIRTABLE_BASE_ID');
      expect(at.parameters.table.value).toContain('YOUR_AIRTABLE_TABLE_ID');
      expect(at.parameters.columns.matchingColumns).toEqual(['lead_key']);
    }

    // Slack v2.3 nodes
    const slackNodes = nodes.filter((n) => n.type === 'n8n-nodes-base.slack');
    expect(slackNodes).toHaveLength(3);
    for (const slack of slackNodes) {
      expect(slack.typeVersion).toBe(2.3);
      expect(slack.parameters.resource).toBe('message');
      expect(slack.parameters.operation).toBe('post');
    }

    // Respond to Webhook v1.1 nodes
    const respondNodes = nodes.filter((n) => n.type === 'n8n-nodes-base.respondToWebhook');
    expect(respondNodes).toHaveLength(3);
    expect(respondNodes.every((n) => n.typeVersion === 1.1)).toBe(true);
  });

  it('passes n8n Creator Portal #13868 geometry, sticky-note docs, and verbatim Collision Detector checks', () => {
    const stickies = nodes.filter((n) => n.type === 'n8n-nodes-base.stickyNote');
    const functional = nodes.filter((n) => n.type !== 'n8n-nodes-base.stickyNote');

    // Stickies appear FIRST in nodes[] so they render behind functional nodes
    const firstFuncIdx = nodes.findIndex((n) => n.type !== 'n8n-nodes-base.stickyNote');
    const lastStickyIdx = nodes.map((n) => n.type).lastIndexOf('n8n-nodes-base.stickyNote');
    expect(lastStickyIdx).toBeLessThan(firstFuncIdx);

    // 1 top-left yellow Overview & Setup Guide + 14 neutral (color: 7) section stickies
    expect(stickies).toHaveLength(15);
    const master = stickies.find((s) => s.parameters.color === undefined)!;
    expect(master).toBeDefined();
    expect(master.name).toBe('Enrichment Overview & Setup Guide');
    expect(master.position[0]).toBeLessThan(0);
    expect(master.parameters.width).toBeGreaterThanOrEqual(540);
    expect(master.parameters.height).toBeGreaterThanOrEqual(880);

    const guide = String(master.parameters.content);
    const guideWordCount = guide.split(/\s+/).filter(Boolean).length;
    expect(guideWordCount).toBeGreaterThanOrEqual(120);
    expect(guideWordCount).toBeLessThanOrEqual(280);
    for (const required of [
      '### How it works',
      '### Setup steps',
      '- [ ] ',
      '### Customization',
      'HTTP Request',
      'n8n-nodes-inboxfound',
      'n8n Cloud',
      '$0.008/find',
      '$0.002/verify',
      '$0.25',
      '$0',
    ]) {
      expect(guide).toContain(required);
    }

    const sections = stickies.filter((s) => s !== master);
    expect(sections).toHaveLength(14);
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

    // Zero functional node-to-node collisions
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

    // Every functional node framed inside exactly 1 section sticky strictly below header text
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

      const enclosing = sections.filter((p) => {
        const minTopPad = Math.max(
          128,
          estimateStickyTextHeight(String(p.parameters.content), p.parameters.width),
        );
        return (
          nx >= p.position[0] + 48 &&
          nx + nw <= p.position[0] + p.parameters.width - 48 &&
          ny >= p.position[1] + minTopPad &&
          ny + nh <= p.position[1] + p.parameters.height - 64
        );
      });
      expect(
        enclosing,
        `Node "${node.name}" must be cleanly framed in exactly 1 section sticky below header text`,
      ).toHaveLength(1);
    }

    // Verbatim n8n #13868 Collision Detector must report 0 collisions
    const collisionResult = runN8nCollisionDetector(workflow);
    expect(collisionResult).toEqual({ collisionsFound: 0, hasCollisions: false });
  });

  it('runs $0.00 manual dry-run end-to-end with 5 synthetic RFC 2606 leads, hygiene filtering, and all verdict classes', () => {
    const manualEnvelope = { ...setup, _triggerSource: 'manual', _webhookLeads: [] };
    const synthetic = runCode('Resolve intake or synthetic leads', [manualEnvelope]);
    expect(synthetic).toHaveLength(5);

    // Live mode with empty webhook payload throws cleanly instead of spending on fixtures
    expect(() =>
      runCode('Resolve intake or synthetic leads', [{ ...liveSettings, _webhookLeads: [] }]),
    ).toThrow(/webhook POST body/i);

    const plan = runCode('Normalize, sanitize & route leads', synthetic, {
      'Configure enrichment settings': manualEnvelope,
    })[0];

    expect(plan).toMatchObject({
      live: false,
      dry_run: true,
      _triggerSource: 'manual',
      run_tag: 'inbound-v1',
      max_poll_rounds: 20,
      total_input: 5,
      eligible_total: 2,
      find_count: 1,
      verify_count: 1,
      hygiene_skipped_count: 3,
      skipped: {
        duplicate: 0,
        syntax_error: 0,
        disposable_domain: 1,
        consumer_domain: 1,
        role_address: 1,
      },
      max_spend_micros: 10000,
      max_spend_usd: 0.01,
    });
    expect(plan.findLeads[0].domain).toBe('northstar.example.com');
    expect(plan.verifyLeads[0].domain).toBe('harbor.example.org');

    const dryRun = runCode('Simulate dry-run enrichment outcomes', [plan])[0];
    expect(dryRun).toMatchObject({
      ok: true,
      dry_run: true,
      _triggerSource: 'manual',
      api_calls_made: 0,
      airtable_updated: false,
      openai_calls_made: 0,
      slack_posted: false,
      verdicts: {
        verified: 2,
        found: 1,
        valid_profile_linked: 1,
        invalid: 0,
        unresolved_catch_all: 0,
        hygiene_skipped: 3,
      },
      estimated_max_spend_usd: 0.01,
      simulated_spend_usd: 0.01,
      cost_per_qualified_lead_usd: 0.005,
    });
    expect(dryRun.simulated_outcomes).toHaveLength(5);
    expect(JSON.stringify(dryRun)).not.toContain('@');

    // Verify dry-run simulator also handles invalid ($0.002) and $0 unresolved catch_all outcomes
    const expandedPlan = runCode(
      'Normalize, sanitize & route leads',
      [
        ...synthetic,
        {
          lead_id: 'demo-06',
          full_name: 'Sample Risky',
          company: 'Risky Demo Co',
          email: 'sample.risky@risky.example.com',
          status: 'risky',
        },
        {
          lead_id: 'demo-07',
          full_name: 'Sample Unresolved',
          company: 'Catchall Demo Co',
          email: 'sample.unknown@catchall.example.org',
          status: 'unknown',
        },
        {
          lead_id: 'demo-08',
          full_name: 'Sample NotFound',
          company: 'NoMatch Demo Co',
          website: 'https://nomatch.example.net/team',
          email: '',
          status: 'not_found',
        },
      ],
      { 'Configure enrichment settings': manualEnvelope },
    )[0];

    const expandedDryRun = runCode('Simulate dry-run enrichment outcomes', [expandedPlan])[0];
    expect(expandedDryRun.verdicts).toEqual({
      verified: 2,
      found: 1,
      valid_profile_linked: 1,
      invalid: 2, // 1 risky verify ($0.002) + 1 not_found find ($0.000)
      unresolved_catch_all: 1, // $0.000
      hygiene_skipped: 3,
    });
    expect(expandedDryRun.simulated_spend_usd).toBe(0.012);
    expect(expandedDryRun.cost_per_qualified_lead_usd).toBe(0.006);
  });

  it('normalizes webhook intake, enforces pre-spend hygiene, and routes pre-flight warnings cleanly to Slack without throwing', () => {
    // Webhook normalization across single object, { leads: [...] }, array, and empty body
    expect(
      runCode('Normalize webhook intake', [
        { body: { full_name: 'Casey Morgan', website: 'https://www.orbit.example.com/about' } },
      ])[0],
    ).toMatchObject({
      _triggerSource: 'webhook',
      _webhookLeads: [{ full_name: 'Casey Morgan', website: 'https://www.orbit.example.com/about' }],
    });

    expect(
      runCode('Normalize webhook intake', [
        { body: { leads: [{ email: 'a@example.com' }, { email: 'b@example.org' }] } },
      ])[0]._webhookLeads,
    ).toHaveLength(2);

    expect(runCode('Normalize webhook intake', [{ body: {} }])[0]._webhookLeads).toEqual([]);

    // Settings validation errors
    expect(() =>
      runCode('Normalize, sanitize & route leads', [], {
        'Configure enrichment settings': { ...liveSettings, live: 'yes' },
      }),
    ).toThrow(/boolean/);
    expect(() =>
      runCode('Normalize, sanitize & route leads', [], {
        'Configure enrichment settings': { ...liveSettings, runTag: 'bad tag!' },
      }),
    ).toThrow(/runTag/);
    expect(() =>
      runCode('Normalize, sanitize & route leads', [], {
        'Configure enrichment settings': { ...liveSettings, maxPollRounds: 99 },
      }),
    ).toThrow(/maxPollRounds/);

    // Hygiene filters URLs, syntax errors, duplicates, disposable, role, and consumer webmail on Find
    const mixedLeads: Row[] = [
      {
        lead_id: 'l1',
        full_name: 'Alex Rivera',
        website: 'HTTPS://WWW.Acme.Example.Com:8443/pricing?ref=ad#top',
        email: '',
      },
      {
        lead_id: 'l1-dup',
        full_name: 'Alex   Rivera',
        website: 'acme.example.com',
        email: '',
      },
      {
        lead_id: 'l2',
        full_name: 'Jordan Lee',
        email: '  Jordan.Lee@Harbor.Example.Org ',
        status: 'catch_all',
      },
      {
        lead_id: 'l2-dup',
        full_name: 'Jordan Lee',
        email: 'jordan.lee@harbor.example.org',
      },
      { lead_id: 'l3', full_name: 'Bad Email', email: 'broken@@example..com' },
      { lead_id: 'l4', full_name: 'Disposable Verify', email: 'temp@guerrillamail.com' },
      { lead_id: 'l5', full_name: 'Disposable Find', website: 'https://yopmail.com', email: '' },
      { lead_id: 'l6', full_name: 'Role Support', email: 'support@harbor.example.org' },
      { lead_id: 'l7', full_name: 'Consumer Find', website: 'outlook.com', email: '' },
      { lead_id: 'l8', full_name: 'X', website: 'acme.example.com', email: '' },
    ];

    const plan = runCode('Normalize, sanitize & route leads', mixedLeads, {
      'Configure enrichment settings': liveSettings,
    })[0];
    expect(plan).toMatchObject({
      live: true,
      eligible_total: 2,
      find_count: 1,
      verify_count: 1,
      hygiene_skipped_count: 8,
      skipped: {
        duplicate: 2,
        syntax_error: 2,
        disposable_domain: 2,
        consumer_domain: 1,
        role_address: 1,
      },
      max_spend_micros: 10000,
      max_spend_usd: 0.01,
    });
    expect(plan.findLeads[0].domain).toBe('acme.example.com');
    expect(plan.verifyLeads[0].email).toBe('jordan.lee@harbor.example.org');

    // Pre-flight guard routes missing scopes, rate mismatches, and low balance cleanly without throwing
    const preflight = (account: Row) =>
      runCode('Validate scopes, rates & balance', [account], {
        'Normalize, sanitize & route leads': plan,
      })[0];

    const missingFind = preflight({
      scopes: ['verify'],
      rates: { findMicros: 8000, verifyMicros: 2000 },
      availableMicros: 250000,
    });
    expect(missingFind).toMatchObject({
      preflight_ok: false,
      preflight_reason: 'missing_scope',
      missing_scopes: ['find'],
    });
    expect(missingFind.warning_slack_text).toContain('missing_scope');
    expect(missingFind.warning_slack_text).not.toContain('@');

    const missingVerify = preflight({
      scopes: ['find'],
      rates: { findMicros: 8000, verifyMicros: 2000 },
      availableMicros: 250000,
    });
    expect(missingVerify).toMatchObject({
      preflight_ok: false,
      preflight_reason: 'missing_scope',
      missing_scopes: ['verify'],
    });

    const rateMismatch = preflight({
      scopes: ['find', 'verify'],
      rates: { findMicros: 9500, verifyMicros: 2000 },
      availableMicros: 250000,
    });
    expect(rateMismatch).toMatchObject({
      preflight_ok: false,
      preflight_reason: 'rate_mismatch',
    });

    const lowBalance = preflight({
      scopes: ['find', 'verify'],
      rates: { findMicros: 8000, verifyMicros: 2000 },
      availableMicros: 4000,
    });
    expect(lowBalance).toMatchObject({
      preflight_ok: false,
      preflight_reason: 'insufficient_balance',
      sufficient_balance: false,
      available_usd: 0.004,
      max_spend_usd: 0.01,
      shortfall_usd: 0.006,
    });
    expect(lowBalance.webhook_response).toMatchObject({
      ok: false,
      status: 'paused_preflight',
      credits_charged_usd: 0,
    });

    const okPreflight = preflight({
      scopes: ['find', 'verify'],
      rates: { findMicros: 8000, verifyMicros: 2000 },
      availableMicros: 250000,
    });
    expect(okPreflight).toMatchObject({
      preflight_ok: true,
      preflight_reason: 'ok',
      sufficient_balance: true,
      shortfall_usd: 0,
    });
  });

  it('hashes deterministic SHA-256 keys, pairs dual lanes, bounds polling at maxPollRounds=20, scores ICP, and redacts errors', () => {
    const leads: Row[] = [
      {
        lead_id: 'l-find-1',
        full_name: 'Morgan Chen',
        title: 'VP of RevOps',
        company: 'Northstar Co',
        website: 'https://www.northstar.example.com/about',
        email: '',
      },
      {
        lead_id: 'l-verify-1',
        full_name: 'Taylor Patel',
        title: 'Head of Growth',
        company: 'Harbor Co',
        website: 'harbor.example.org',
        email: 'taylor.patel@harbor.example.org',
        status: 'catch_all',
      },
      {
        lead_id: 'l-verify-2',
        full_name: 'Sam Ortiz',
        title: 'AE',
        company: 'Invalid Co',
        email: 'sam.ortiz@invalid.example.net',
        status: 'risky',
      },
      {
        lead_id: 'l-verify-3',
        full_name: 'Riley Kim',
        title: 'Director',
        company: 'Catchall Co',
        email: 'riley.kim@catchall.example.com',
        status: 'unknown',
      },
      {
        lead_id: 'l-verify-4',
        full_name: 'Jamie Park',
        title: 'Manager',
        company: 'Slow Co',
        email: 'jamie.park@slow.example.org',
        status: 'unknown',
      },
      {
        lead_id: 'l-skip-1',
        full_name: 'Role Skip',
        email: 'info@northstar.example.com',
      },
    ];

    const plan = runCode('Normalize, sanitize & route leads', leads, {
      'Configure enrichment settings': liveSettings,
    })[0];
    expect(plan.find_count).toBe(1);
    expect(plan.verify_count).toBe(4);
    expect(plan.hygiene_skipped_count).toBe(1);

    // Deterministic runTag:leadKey:operation hashing & Idempotency-Key header formatting
    const expanded = runCode('Expand eligible leads for hashing', [{}], {
      'Normalize, sanitize & route leads': plan,
    });
    expect(expanded).toHaveLength(5);
    expect(expanded[0].hash_input).toBe('inbound-v1:morgan chen|northstar.example.com:find');
    expect(expanded[1].hash_input).toBe('inbound-v1:taylor.patel@harbor.example.org:verify');

    const hashed = expanded.map((row) => ({ ...row, idempotency_hash: sha256(row.hash_input) }));
    const withKeys = runCode('Attach Idempotency-Key header', hashed);
    expect(withKeys[0].idempotency_key).toMatch(/^find_[a-f0-9]{64}$/);
    expect(withKeys[1].idempotency_key).toMatch(/^verify_[a-f0-9]{64}$/);
    expect(() => runCode('Attach Idempotency-Key header', [{ operation: 'find', idempotency_hash: 'bad' }])).toThrow(
      /SHA-256/,
    );

    // Pair Find & Verify API responses with lead metadata (+ identity checks)
    const findApiResp = [
      {
        id: 'job-find-1',
        operation: 'find',
        execution_state: 'queued',
        billing: 'reserved',
        charged_micros: 0,
        rate_micros: 8000,
        result: null,
      },
    ];
    const verifyApiResp = [
      {
        id: 'job-verify-1',
        operation: 'verify',
        execution_state: 'complete',
        billing: 'charged',
        charged_micros: 2000,
        rate_micros: 2000,
        result: {
          operation: 'verify',
          email: 'taylor.patel@harbor.example.org',
          status: 'valid',
          reason: 'profile_linked',
          provider: 'google',
        },
      },
      {
        id: 'job-verify-2',
        operation: 'verify',
        execution_state: 'complete',
        billing: 'charged',
        charged_micros: 2000,
        rate_micros: 2000,
        result: {
          operation: 'verify',
          email: 'sam.ortiz@invalid.example.net',
          status: 'invalid',
          reason: 'recipient_rejected',
          provider: 'microsoft',
        },
      },
      {
        id: 'job-verify-3',
        operation: 'verify',
        execution_state: 'complete',
        billing: 'released',
        charged_micros: 0,
        rate_micros: 2000,
        result: {
          operation: 'verify',
          email: 'riley.kim@catchall.example.com',
          status: 'catch_all',
          reason: 'catch_all_domain',
          provider: 'google',
        },
      },
      {
        id: 'job-verify-4',
        operation: 'verify',
        execution_state: 'review',
        billing: 'released',
        charged_micros: 0,
        rate_micros: 2000,
        result: null,
      },
    ];

    const pairedFind = runCode('Pair Find jobs with leads', findApiResp, {
      'Attach Idempotency-Key header': withKeys,
    });
    const pairedVerify = runCode('Pair Verify jobs with leads', verifyApiResp, {
      'Attach Idempotency-Key header': withKeys,
    });
    const combined = [...pairedFind, ...pairedVerify];
    expect(combined).toHaveLength(5);

    // Identity mismatch detection during pairing
    expect(() =>
      runCode(
        'Pair Find jobs with leads',
        [{ ...findApiResp[0], result: { domain: 'spoof.example.com' } }],
        { 'Attach Idempotency-Key header': withKeys },
      ),
    ).toThrow(/identity mismatch/i);
    expect(() =>
      runCode(
        'Pair Verify jobs with leads',
        [
          { ...verifyApiResp[0], result: { email: 'spoof@example.org' } },
          ...verifyApiResp.slice(1),
        ],
        { 'Attach Idempotency-Key header': withKeys },
      ),
    ).toThrow(/identity mismatch/i);

    // Track job poll state & bounded polling IF condition
    const pollSources = {
      'Configure enrichment settings': liveSettings,
      'Combine Find & Verify jobs': combined,
    };
    const round0 = runCode('Track job poll state', combined, pollSources, 0);
    expect(round0[0]).toMatchObject({ id: 'job-find-1', execution_state: 'queued', poll_round: 0, max_poll_rounds: 20 });

    const shouldContinuePoll = (item: any) =>
      (item.execution_state === 'queued' || item.execution_state === 'running') &&
      Number(item.poll_round ?? 0) < Number(item.max_poll_rounds ?? 20);

    expect(shouldContinuePoll(round0[0])).toBe(true); // queued, round 0 < 20
    expect(shouldContinuePoll(round0[1])).toBe(false); // complete -> immediate stop
    expect(shouldContinuePoll(round0[4])).toBe(false); // review -> immediate stop

    // Poll round 20 cap stops immediately even if still running
    const round20 = runCode(
      'Track job poll state',
      [{ ...findApiResp[0], execution_state: 'running' }],
      pollSources,
      20,
    );
    expect(round20[0].poll_round).toBe(20);
    expect(shouldContinuePoll(round20[0])).toBe(false);

    // Identity & cost guards during polling
    expect(() =>
      runCode('Track job poll state', [{ id: 'unknown-job', operation: 'find', execution_state: 'complete' }], pollSources, 1),
    ).toThrow(/identity mismatch/i);
    expect(() =>
      runCode(
        'Track job poll state',
        [{ ...findApiResp[0], execution_state: 'complete', charged_micros: 99999 }],
        pollSources,
        1,
      ),
    ).toThrow(/cost/i);

    // Settle Find job on poll round 1
    const settledFind = runCode(
      'Track job poll state',
      [
        {
          id: 'job-find-1',
          operation: 'find',
          execution_state: 'complete',
          billing: 'charged',
          charged_micros: 8000,
          rate_micros: 8000,
          result: {
            operation: 'find',
            email: 'morgan.chen@northstar.example.com',
            status: 'found',
            reason: 'qualified',
            confidence: 'high',
            provider: 'google',
            domain: 'northstar.example.com',
          },
        },
      ],
      pollSources,
      1,
    );
    expect(shouldContinuePoll(settledFind[0])).toBe(false);

    // Classify all 5 settled jobs into 4 verdict categories
    const allSettled = [settledFind[0], ...round0.slice(1)];
    const classified = runCode('Classify enrichment verdicts', allSettled, {
      'Configure enrichment settings': liveSettings,
    });
    const byCat = (c: string) => classified.filter((r) => r.verdict_category === c);
    expect(byCat('verified')).toHaveLength(2); // 1 found + 1 valid (profile_linked)
    expect(byCat('invalid')).toHaveLength(1);
    expect(byCat('unresolved_catch_all')).toHaveLength(1);
    expect(byCat('retry')).toHaveLength(1); // review state
    expect(byCat('verified')[0]).toMatchObject({
      email: 'morgan.chen@northstar.example.com',
      airtable_stage: 'Verified MQL',
      inboxfound_usd: 0.008,
    });

    // OpenAI ICP scoring merge (markdown-fenced JSON + clamping + unscored fallback)
    const scored = runCode(
      'Merge OpenAI ICP score with lead',
      [
        {
          message: {
            content:
              '```json\n{"icp_tier":"a","icp_score":94.6,"icp_reason":"VP RevOps at B2B target account with verified Google mailbox."}\n```',
          },
        },
        { message: { content: 'Not valid json fallback sentence.' } },
      ],
      { 'Classify enrichment verdicts': classified },
    );
    expect(scored[0]).toMatchObject({
      icp_tier: 'A',
      icp_score: 95,
      email: 'morgan.chen@northstar.example.com',
    });
    expect(scored[1]).toMatchObject({
      icp_tier: 'B',
      icp_score: 60,
      icp_reason: 'Not valid json fallback sentence.',
    });

    const unscored = runCode('Prepare unscored verified record', byCat('verified'));
    expect(unscored[0]).toMatchObject({
      icp_tier: 'Unscored',
      icp_score: null,
    });

    // Retry queue log is PII-free
    const retryLog = runCode('Log retry & incomplete queue', byCat('retry'), {
      'Configure enrichment settings': liveSettings,
    })[0];
    expect(retryLog).toMatchObject({
      retry_queue_total: 1,
      counts: { pending: 0, incomplete: 0, review: 1, retry: 0 },
    });
    expect(JSON.stringify(retryLog)).not.toContain('@');

    // Summary digest & webhook JSON response (exact spend: $0.008 + $0.002 + $0.002 = $0.012 / 2 qualified = $0.006)
    const digest = runCode('Build enrichment summary & response', classified, {
      'Normalize, sanitize & route leads': plan,
      'Configure enrichment settings': liveSettings,
    })[0];
    expect(digest).toMatchObject({
      _triggerSource: 'webhook',
      verified_total: 2,
      found_count: 1,
      valid_profile_linked_count: 1,
      invalid_bounces_prevented: 1,
      unresolved_catch_all_count: 1,
      retry_or_incomplete_count: 1,
      hygiene_skipped_count: 1,
      total_spend_micros: 12000,
      total_spend_usd: 0.012,
      cost_per_qualified_lead_usd: 0.006,
    });
    expect(digest.slack_text).not.toContain('@');
    expect(digest.slack_text).not.toContain('Morgan');
    expect(digest.webhook_response.ok).toBe(true);
    expect(digest.webhook_response.results).toHaveLength(6); // 5 processed + 1 hygiene skip

    // Error alert formatter redacts emails, Bearer tokens, ak_ keys, sk- keys, pat keys, and xoxb- tokens
    const errorAlert = runCode('Redact secrets & format error alert', [
      {
        workflow: { name: workflow.name },
        execution: {
          id: 'exec-99',
          lastNodeExecuted: 'Find work email (InboxFound)',
          error: {
            message:
              'Auth failed: Bearer secretTok123 ak_live_abc123456789 sk-proj_xyz987654321 patAbCdEfGhIjKl xoxb-12345-abcde for lead.user@example.org',
          },
        },
      },
    ])[0];
    expect(errorAlert.sanitized_error).not.toContain('secretTok123');
    expect(errorAlert.sanitized_error).not.toContain('ak_live_abc123456789');
    expect(errorAlert.sanitized_error).not.toContain('sk-proj_xyz987654321');
    expect(errorAlert.sanitized_error).not.toContain('patAbCdEfGhIjKl');
    expect(errorAlert.sanitized_error).not.toContain('xoxb-12345-abcde');
    expect(errorAlert.sanitized_error).not.toContain('lead.user@example.org');
    expect(errorAlert.slack_error_text).toContain('Bearer [redacted]');
    expect(errorAlert.slack_error_text).toContain('[redacted-email]');
  });
});
