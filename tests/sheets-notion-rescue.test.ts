import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const file = 'examples/cloud-ready/sheets-notion-slack-catchall-rescue.json';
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
const setup = JSON.parse(params('Configure rescue settings').jsonOutput);
const liveSettings = {
  ...setup,
  live: true,
  sheetId: 'synthetic-sheet-id-123',
  notionDatabaseId: 'synthetic-notion-db-456',
  slackChannelId: 'C_SYNTHETIC_OPS',
};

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

// Verbatim n8n Creator Portal #13868 Collision Detector check
function runN8n13868CollisionDetector(wf: { nodes: WorkflowNode[] }) {
  const GRID = 16;
  const GAP = 32;
  const NODE_GAP = 16;
  const MAX_FIX_PASSES = 10;

  const clone = JSON.parse(JSON.stringify(wf)) as { nodes: WorkflowNode[] };
  const stickies: WorkflowNode[] = [];
  const regularNodes: WorkflowNode[] = [];

  for (const node of clone.nodes) {
    if (node.type === 'n8n-nodes-base.stickyNote') stickies.push(node);
    else regularNodes.push(node);
  }

  const snapToGrid = (val: number) => Math.round(val / GRID) * GRID;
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
  const rectsOverlap = (a: ReturnType<typeof stickyRect>, b: ReturnType<typeof stickyRect>, gap: number) =>
    !(a.right() + gap <= b.x || b.right() + gap <= a.x || a.bottom() + gap <= b.y || b.bottom() + gap <= a.y);
  const nodeInsideSticky = (nr: ReturnType<typeof nodeRect>, sr: ReturnType<typeof stickyRect>) =>
    nr.x >= sr.x && nr.y >= sr.y && nr.right() <= sr.right() && nr.bottom() <= sr.bottom();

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

  // Pass 1: Sticky-to-sticky collisions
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

  // Pass 2: Foreign nodes overlapping stickies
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

describe('Google Sheets -> InboxFound -> Notion CRM & Slack Catch-All Rescue template', () => {
  it('uses built-in n8n-nodes-base.* nodes only, zero credentials/secrets/PII/competitors, and valid contracts', () => {
    expect(workflow.name).toBe(
      'Rescue Catch-All Emails from Google Sheets to Notion CRM with InboxFound & Slack Digest',
    );
    expect(workflow.active).toBe(false);

    // Built-in n8n-nodes-base.* allowlist & zero embedded credentials
    for (const node of nodes) {
      expect(
        node.type.startsWith('n8n-nodes-base.'),
        `Unexpected node type on ${node.name}: ${node.type}`,
      ).toBe(true);
      expect('credentials' in node, `Embedded credentials found on ${node.name}`).toBe(false);
    }

    // Zero hardcoded secrets, literal emails, 10+ digit numbers, stale pricing, or competitor brands
    expect(rawJson).not.toMatch(/ak_/i);
    expect(rawJson).not.toMatch(/\bsk-/i);
    expect(rawJson).not.toMatch(/xox/i);
    expect(rawJson).not.toMatch(/\$4\b/);
    expect(rawJson).not.toMatch(/500 finds/i);
    expect(rawJson).not.toMatch(
      /\b(neverbounce|zerobounce|hunter\.io|apollo\.io|findymail|anymailfinder|millionverifier|emailable|clearout|bouncer|kickbox|snov\.io|lusha|rocketreach|zoominfo|scrubby|bounceban)\b/i,
    );
    expect(rawJson.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? []).toEqual([]);
    expect(rawJson.match(/\b\d{10,}\b/g) ?? []).toEqual([]);

    // Descriptive node names (zero generic default names) & unique IDs/names
    const genericNameRe =
      /^(HTTP Request|Code|IF|If|Switch|Set|Wait|Merge|Slack|Google Sheets|Notion|Crypto|Manual Trigger|Schedule Trigger|Error Trigger)\d*$/i;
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

    // Verify dual triggers + Error Trigger
    expect(byName('Run on daily schedule').type).toBe('n8n-nodes-base.scheduleTrigger');
    expect(byName('Run on daily schedule').typeVersion).toBe(1.2);
    expect(byName('Run manually').type).toBe('n8n-nodes-base.manualTrigger');
    expect(byName('Run manually').typeVersion).toBe(1);
    expect(byName('Capture workflow errors').type).toBe('n8n-nodes-base.errorTrigger');
    expect(byName('Capture workflow errors').typeVersion).toBe(1);

    // Verify Configure rescue settings defaults
    expect(byName('Configure rescue settings').type).toBe('n8n-nodes-base.set');
    expect(byName('Configure rescue settings').typeVersion).toBe(3.4);
    expect(params('Configure rescue settings').mode).toBe('raw');
    expect(setup).toMatchObject({
      live: false,
      sheetId: 'YOUR_GOOGLE_SHEET_ID',
      sheetTab: 'CatchAllLeads',
      notionDatabaseId: 'YOUR_NOTION_DATABASE_ID',
      slackChannelId: 'YOUR_SLACK_CHANNEL_ID',
      runTag: 'rescue-v1',
      maxRowsPerRun: 20,
      maxPollRounds: 30,
    });

    // Verify InboxFound HTTP Request contracts
    const httpNodes = nodes.filter((n) => n.type === 'n8n-nodes-base.httpRequest');
    expect(httpNodes.map((n) => n.parameters.url)).toEqual([
      'https://inboxfound.com/api/v1/account',
      'https://inboxfound.com/api/v1/verify/batch',
      'https://inboxfound.com/api/v1/jobs/batch',
    ]);
    for (const http of httpNodes) {
      expect(http.typeVersion).toBe(4.2);
      expect(http.parameters.authentication).toBe('genericCredentialType');
      expect(http.parameters.genericAuthType).toBe('httpHeaderAuth');
      expect(http.parameters.options.timeout).toBe(35000);
      expect(http.parameters.options.redirect.redirect.followRedirects).toBe(false);
    }

    // Verify Crypto & Wait nodes
    expect(byName('Hash deterministic retry keys').type).toBe('n8n-nodes-base.crypto');
    expect(byName('Hash deterministic retry keys').typeVersion).toBe(1);
    expect(params('Hash deterministic retry keys').type).toBe('SHA256');
    expect(byName('Wait five seconds').type).toBe('n8n-nodes-base.wait');
    expect(byName('Wait five seconds').typeVersion).toBe(1.1);
    expect(params('Wait five seconds').amount).toBe(5);
    expect(params('Wait five seconds').unit).toBe('seconds');

    // Verify Google Sheets read, RAW update, and suppression/review appends
    expect(byName('Read catch-all Sheet rows').typeVersion).toBe(4.7);
    expect(params('Read catch-all Sheet rows').operation).toBe('read');

    const sheetsUpdate = params('Update verdicts in Google Sheets');
    expect(byName('Update verdicts in Google Sheets').typeVersion).toBe(4.7);
    expect(sheetsUpdate.operation).toBe('update');
    expect(sheetsUpdate.options.cellFormat).toBe('RAW');
    expect(sheetsUpdate.columns.matchingColumns).toEqual(['email']);
    expect(sheetsUpdate.documentId).toEqual(params('Read catch-all Sheet rows').documentId);
    expect(sheetsUpdate.sheetName).toEqual(params('Read catch-all Sheet rows').sheetName);

    expect(params('Append invalids to suppression tab').operation).toBe('append');
    expect(params('Append invalids to suppression tab').options.cellFormat).toBe('RAW');
    expect(params('Append $0 catch-alls to review tab').operation).toBe('append');
    expect(params('Append $0 catch-alls to review tab').options.cellFormat).toBe('RAW');

    // Verify Switch + Notion CRM contract
    expect(byName('Route 3-way rescue verdicts').type).toBe('n8n-nodes-base.switch');
    expect(byName('Route 3-way rescue verdicts').typeVersion).toBe(3.2);
    const switchTargets = workflow.connections['Route 3-way rescue verdicts'].main.map(
      (branch: Array<{ node: string }>) => branch.map((e) => e.node),
    );
    expect(switchTargets).toEqual([
      ['Sync rescued lead to Notion CRM'],
      ['Prepare suppression bucket'],
      ['Prepare manual-review bucket'],
      ['Log pending & retry summary'],
    ]);

    const notionNode = byName('Sync rescued lead to Notion CRM');
    expect(notionNode.type).toBe('n8n-nodes-base.notion');
    expect(notionNode.typeVersion).toBe(2.2);
    expect(notionNode.parameters.resource).toBe('databasePage');
    expect(notionNode.parameters.operation).toBe('create');
    expect(notionNode.parameters.databaseId.value).toBe(
      "={{ $('Configure rescue settings').first().json.notionDatabaseId }}",
    );

    // Verify all Slack nodes set explicit resource + operation + typeVersion 2.3
    const slackNodes = nodes.filter((n) => n.type === 'n8n-nodes-base.slack');
    expect(slackNodes).toHaveLength(3);
    for (const slack of slackNodes) {
      expect(slack.typeVersion).toBe(2.3);
      expect(slack.parameters.resource).toBe('message');
      expect(slack.parameters.operation).toBe('post');
    }
  });

  it('passes n8n Creator Portal #13868 sticky-note, geometry, and verbatim Collision Detector checks', () => {
    const stickies = nodes.filter((n) => n.type === 'n8n-nodes-base.stickyNote');
    const functional = nodes.filter((n) => n.type !== 'n8n-nodes-base.stickyNote');

    expect(stickies).toHaveLength(16);
    expect(functional).toHaveLength(37);

    // Stickies appear FIRST in nodes[] so they render cleanly behind functional nodes
    const firstFuncIdx = nodes.findIndex((n) => n.type !== 'n8n-nodes-base.stickyNote');
    const lastStickyIdx = nodes.map((n) => n.type).lastIndexOf('n8n-nodes-base.stickyNote');
    expect(lastStickyIdx).toBeLessThan(firstFuncIdx);

    // 1 top-left default-yellow Overview & Setup Guide sticky
    const master = stickies.find((s) => s.parameters.color === undefined)!;
    expect(master).toBeDefined();
    expect(master.name).toBe('Workflow Overview & Setup Guide');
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
      '$0.002/verify',
      '$0.008/find',
      '$0.25',
      '$0',
    ]) {
      expect(guide, `Master overview sticky missing "${required}"`).toContain(required);
    }

    // 15 neutral (color: 7) tight section stickies (<= 50 words each)
    const sections = stickies.filter((s) => s !== master);
    expect(sections).toHaveLength(15);
    for (const section of sections) {
      expect(section.parameters.color).toBe(7);
      const words = String(section.parameters.content).split(/\s+/).filter(Boolean).length;
      expect(words, `Section sticky "${section.name}" exceeds 50 words (${words})`).toBeLessThanOrEqual(50);
    }

    // Zero sticky-to-sticky overlaps (enforcing >= 48px minimum gap)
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

    // Zero node-to-node collisions (dx < 180 && dy < 150 forbidden)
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

    // Every functional node cleanly framed in exactly 1 section sticky below header text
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

    // Verbatim n8n #13868 Collision Detector passes with 0 collisions
    const collisionResult = runN8n13868CollisionDetector(workflow);
    expect(collisionResult).toEqual({ collisionsFound: 0, hasCollisions: false });
  });

  it('runs safe dry-run mode end-to-end with 8 synthetic rows, catch-all hygiene, and PII-free ROI summary', () => {
    const synthetic = runCode('Load synthetic sample rows', [setup]);
    expect(synthetic).toHaveLength(8);
    expect(() => runCode('Load synthetic sample rows', [liveSettings])).toThrow(/live is false/);

    const plan = runCode('Filter catch-all candidates', synthetic, {
      'Configure rescue settings': setup,
    })[0];

    expect(plan).toMatchObject({
      live: false,
      dry_run: true,
      run_tag: 'rescue-v1',
      batch_cap: 20,
      max_poll_rounds: 30,
      total_rows_scanned: 8,
      eligible_total: 4,
      candidates_selected: 4,
      remaining_backlog: 0,
      pre_spend_skipped_count: 4,
      skipped: {
        other_status: 1,
        already_checked: 1,
        duplicate: 0,
        syntax_error: 0,
        disposable_domain: 1,
        role_address: 1,
      },
      max_spend_micros: 8000,
      max_spend_usd: 0.008,
    });
    expect(plan.selected).toHaveLength(4);
    expect(plan.selected[0].domain).toBe('northstar.example.com');

    const dryRun = runCode('Simulate dry-run rescue outcomes', [plan])[0];
    expect(dryRun).toMatchObject({
      dry_run: true,
      api_calls_made: 0,
      sheets_updated: false,
      notion_pages_created: 0,
      slack_posted: false,
      total_rows_scanned: 8,
      candidates_selected: 4,
      pre_spend_skipped_count: 4,
      verdicts: {
        recovered_valid: 2,
        profile_linked: 1,
        invalid_bounces_prevented: 1,
        unresolved_zero_cost: 1,
      },
      estimated_max_spend_usd: 0.008,
      simulated_spend_usd: 0.006,
      cost_per_recovered_usd: 0.003,
    });

    // Strictly PII-free dry-run report
    expect(JSON.stringify(dryRun)).not.toContain('@');
    expect(dryRun.slack_digest_preview).toContain('profile_linked');

    // Zero recovered yields null cost_per_recovered_usd
    const zeroRecovered = runCode('Simulate dry-run rescue outcomes', [
      { ...plan, selected: [plan.selected[2], plan.selected[3]] },
    ])[0];
    expect(zeroRecovered.verdicts.recovered_valid).toBe(0);
    expect(zeroRecovered.cost_per_recovered_usd).toBeNull();
  });

  it('enforces live settings guard, catch-all-only hygiene, Math.min(maxRowsPerRun, 20) cap, and pre-flight Slack routing', () => {
    // Live settings validation blocks placeholder IDs before touching Google Sheets
    expect(() =>
      runCode('Validate live sheet settings', [setup], { 'Configure rescue settings': setup }),
    ).toThrow(/live is true/);
    expect(() =>
      runCode('Validate live sheet settings', [{}], {
        'Configure rescue settings': { ...setup, live: true },
      }),
    ).toThrow(/sheetId/);
    expect(() =>
      runCode('Validate live sheet settings', [{}], {
        'Configure rescue settings': { ...setup, live: true, sheetId: 'sheet-123' },
      }),
    ).toThrow(/notionDatabaseId/);
    expect(
      runCode('Validate live sheet settings', [{}], {
        'Configure rescue settings': liveSettings,
      })[0].sheetId,
    ).toBe('synthetic-sheet-id-123');

    // Filter validation errors
    expect(() =>
      runCode('Filter catch-all candidates', [], {
        'Configure rescue settings': { ...liveSettings, live: 'yes' },
      }),
    ).toThrow(/boolean/);
    expect(() =>
      runCode('Filter catch-all candidates', [], {
        'Configure rescue settings': { ...liveSettings, runTag: 'bad tag!' },
      }),
    ).toThrow(/runTag/);
    expect(() =>
      runCode('Filter catch-all candidates', [], {
        'Configure rescue settings': { ...liveSettings, maxRowsPerRun: 0 },
      }),
    ).toThrow(/maxRowsPerRun/);
    expect(() =>
      runCode('Filter catch-all candidates', [], {
        'Configure rescue settings': { ...liveSettings, maxPollRounds: 99 },
      }),
    ).toThrow(/maxPollRounds/);
    expect(() =>
      runCode('Filter catch-all candidates', [{ wrong_col: 'abc' }], {
        'Configure rescue settings': liveSettings,
      }),
    ).toThrow(/email and status/);

    // Empty sheet returns safe live: false plan without crashing
    const emptyPlan = runCode('Filter catch-all candidates', [{}], {
      'Configure rescue settings': liveSettings,
    })[0];
    expect(emptyPlan).toMatchObject({ live: false, total_rows_scanned: 0, candidates_selected: 0 });

    // Comprehensive pre-spend hygiene + ambiguous duplicate rejection + cap at min(maxRowsPerRun, 20)
    const rows: Row[] = [
      // Already-decided upstream statuses skipped at $0.00
      { email: 'decided1@example.org', status: 'valid', inboxfound_status: '' },
      { email: 'decided2@example.org', status: 'invalid', inboxfound_status: '' },
      // Terminal inboxfound_status rows skipped at $0.00
      { email: 'term1@example.org', status: 'catch_all', inboxfound_status: 'valid' },
      { email: 'term2@example.org', status: 'catch-all', inboxfound_status: 'invalid' },
      { email: 'term3@example.org', status: 'accept-all', inboxfound_status: 'catch_all' },
      { email: 'term4@example.org', status: 'accept_all', inboxfound_status: 'unknown' },
      { email: 'term5@example.org', status: 'risky', inboxfound_status: 'review' },
      // Ambiguous duplicates: both a valid+risky pair AND a catch_all+catch_all pair skipped!
      { email: 'dup-pair@example.org', status: 'valid', inboxfound_status: '' },
      { email: 'DUP-PAIR@EXAMPLE.ORG', status: 'risky', inboxfound_status: '' },
      { email: 'dup-both@example.org', status: 'catch_all', inboxfound_status: '' },
      { email: 'dup-both@example.org', status: 'unknown', inboxfound_status: '' },
      // Malformed syntax & spreadsheet formula injection attempt
      { email: '=HYPERLINK("https://example.org")', status: 'risky', inboxfound_status: '' },
      { email: 'broken@@example.org', status: 'catch_all', inboxfound_status: '' },
      // Disposable domain & generic role addresses
      { email: 'temp@yopmail.com', status: 'unknown', inboxfound_status: '' },
      { email: 'support@example.org', status: 'catch_all', inboxfound_status: '' },
      { email: 'noreply@example.org', status: 'risky', inboxfound_status: '' },
      // Retriable pending & retry rows + preserved original cell spacing/casing
      { email: '  Lead0@Example.ORG ', status: ' Accept_All ', inboxfound_status: 'pending', full_name: 'Lead Zero', company: 'Zero Co' },
      { email: 'lead1@example.org', status: 'catch-all', inboxfound_status: 'retry', full_name: 'Lead One', company: 'One Co' },
      // 23 more eligible rows -> total 25 eligible, capped at min(50, 20) = 20!
      ...Array.from({ length: 23 }, (_, i) => ({
        email: `candidate${i + 2}@example.org`,
        status: ['catch_all', 'accept-all', 'risky', 'unknown'][i % 4],
        inboxfound_status: '',
        full_name: `Candidate ${i + 2}`,
        company: `Company ${i + 2}`,
      })),
    ];

    const plan = runCode('Filter catch-all candidates', rows, {
      'Configure rescue settings': { ...liveSettings, maxRowsPerRun: 50 },
    })[0];

    expect(plan).toMatchObject({
      live: true,
      batch_cap: 20,
      total_rows_scanned: rows.length,
      eligible_total: 25,
      candidates_selected: 20,
      remaining_backlog: 5,
      skipped: {
        other_status: 3, // decided1, decided2, dup-pair(valid)
        already_checked: 5, // term1..term5
        duplicate: 3, // DUP-PAIR(risky), dup-both x2
        syntax_error: 2, // formula + broken@@
        disposable_domain: 1, // yopmail
        role_address: 2, // support + noreply
      },
      pre_spend_skipped_count: 16,
      max_spend_micros: 40000,
      max_spend_usd: 0.04,
    });
    // Exact original email preserved for Google Sheets matchingColumns:["email"], normalized email for API
    expect(plan.selected[0]).toMatchObject({
      original_email: '  Lead0@Example.ORG ',
      email: 'lead0@example.org',
    });

    // Respects smaller maxRowsPerRun (e.g. 5)
    const smallPlan = runCode('Filter catch-all candidates', rows, {
      'Configure rescue settings': { ...liveSettings, maxRowsPerRun: 5 },
    })[0];
    expect(smallPlan.batch_cap).toBe(5);
    expect(smallPlan.candidates_selected).toBe(5);
    expect(smallPlan.remaining_backlog).toBe(20);

    // Pre-flight guard routes scope errors, rate mismatches, and low balances to Slack warning (can_proceed: false)
    const checkPreflight = (account: Row) =>
      runCode('Validate verify scope & budget', [account], {
        'Filter catch-all candidates': plan,
      })[0];

    const missingScope = checkPreflight({
      scopes: ['find'],
      rates: { verifyMicros: 2000 },
      availableMicros: 250000,
    });
    expect(missingScope.can_proceed).toBe(false);
    expect(missingScope.has_verify_scope).toBe(false);
    expect(missingScope.preflight_warning_slack_text).toContain('Missing Verify Scope');
    expect(missingScope.preflight_warning_slack_text).not.toContain('@');

    const badRate = checkPreflight({
      scopes: ['verify'],
      rates: { verifyMicros: 3000 },
      availableMicros: 250000,
    });
    expect(badRate.can_proceed).toBe(false);
    expect(badRate.rate_matches_expected).toBe(false);
    expect(badRate.preflight_warning_slack_text).toContain('Verify Rate Mismatch');

    const lowBalance = checkPreflight({
      scopes: ['verify'],
      rates: { verifyMicros: 2000 },
      availableMicros: 15000,
    });
    expect(lowBalance).toMatchObject({
      can_proceed: false,
      sufficient_balance: false,
      available_usd: 0.015,
      worst_case_usd: 0.04,
      shortfall_usd: 0.025,
    });
    expect(lowBalance.preflight_warning_slack_text).toContain('Low Credit Balance');
    expect(lowBalance.preflight_warning_slack_text).not.toContain('@');

    const okPreflight = checkPreflight({
      scopes: ['verify'],
      rates: { verifyMicros: 2000 },
      availableMicros: 250000,
    });
    expect(okPreflight).toMatchObject({
      can_proceed: true,
      has_verify_scope: true,
      rate_matches_expected: true,
      sufficient_balance: true,
      shortfall_usd: 0,
    });
  });

  it('hashes runTag:email:verify keys, bounds polling at maxPollRounds, verifies identity, writes RAW sheets, routes 3-way verdicts, and builds PII-free ROI & error alerts', () => {
    const rows: Row[] = Array.from({ length: 8 }, (_, i) => ({
      email: i === 0 ? '  Lead0@Example.ORG ' : `lead${i}@example.org`,
      status: 'catch_all',
      inboxfound_status: '',
      full_name: `Lead ${i}`,
      company: `Acme ${i}`,
      domain: 'example.org',
    }));

    const plan = runCode('Filter catch-all candidates', rows, {
      'Configure rescue settings': liveSettings,
    })[0];

    const expanded = runCode('Expand candidates for key hashing', [{}], {
      'Filter catch-all candidates': plan,
    });
    expect(expanded).toHaveLength(8);
    expect(expanded[0].hash_input).toBe('rescue-v1:lead0@example.org:verify');

    const hashed = expanded.map((r) => ({ ...r, idempotency_hash: sha256(r.hash_input) }));
    const batch = runCode('Build verify batch payload', hashed)[0];
    expect(batch.jobs).toHaveLength(8);
    // Strict API shape — only email & key sent to InboxFound
    expect(Object.keys(batch.jobs[0]).sort()).toEqual(['email', 'key']);
    expect(batch.jobs[0].key).toBe('rescue_' + sha256('rescue-v1:lead0@example.org:verify'));

    // Missing hash fails fast
    expect(() => runCode('Build verify batch payload', [{ email: 'x@example.org' }])).toThrow(
      /SHA-256/,
    );

    // Admission response: 6 queued jobs + 1 job_capacity_limit + 1 invalid_email
    const admittedResults = batch.jobs.map((req: any, i: number) => {
      if (i === 6) return { ...req, error: 'job_capacity_limit', job: null };
      if (i === 7) return { ...req, error: 'invalid_email', job: null };
      return {
        ...req,
        error: null,
        job: {
          id: `verify-job-${i}`,
          operation: 'verify',
          execution_state: 'queued',
          charged_micros: 0,
          result: null,
        },
      };
    });

    const pollSources = {
      'Configure rescue settings': liveSettings,
      'Build verify batch payload': batch,
      'Submit catch-all verify batch': { results: admittedResults },
    };

    // Round 0: emits single batch of 6 job IDs and poll: true
    const round0 = runCode('Match jobs & check poll status', [{ results: admittedResults }], pollSources, 0)[0];
    expect(round0.poll).toBe(true);
    expect(round0.ids).toHaveLength(6);

    // Round 30 (maxPollRounds): stops polling even when still queued
    const queuedJobs = admittedResults.slice(0, 6).map((r: any) => r.job);
    const round30 = runCode('Match jobs & check poll status', [{ jobs: queuedJobs }], pollSources, 30)[0];
    expect(round30.poll).toBe(false);

    // Alignment mismatch throws
    expect(() =>
      runCode(
        'Match jobs & check poll status',
        [{ jobs: queuedJobs }],
        { ...pollSources, 'Submit catch-all verify batch': { results: admittedResults.slice(0, 2) } },
        1,
      ),
    ).toThrow(/alignment/i);

    // Missing job ID in poll response throws identity mismatch
    expect(() =>
      runCode('Match jobs & check poll status', [{ jobs: [] }], pollSources, 1),
    ).toThrow(/identity mismatch/i);

    // Settle all 6 admitted jobs across valid (profile_linked & smtp_accepted), invalid, catch_all, incomplete, review
    const settledJobs = [
      {
        id: 'verify-job-0',
        operation: 'verify',
        execution_state: 'complete',
        charged_micros: 2000,
        result: { status: 'valid', email: 'LEAD0@EXAMPLE.ORG', reason: 'profile_linked', provider: 'google' },
      },
      {
        id: 'verify-job-1',
        operation: 'verify',
        execution_state: 'complete',
        charged_micros: 2000,
        result: { status: 'valid', email: 'lead1@example.org', reason: '=smtp_accepted', provider: 'microsoft' },
      },
      {
        id: 'verify-job-2',
        operation: 'verify',
        execution_state: 'complete',
        charged_micros: 2000,
        result: { status: 'invalid', email: 'lead2@example.org', reason: 'recipient_rejected', provider: 'google' },
      },
      {
        id: 'verify-job-3',
        operation: 'verify',
        execution_state: 'complete',
        charged_micros: 0,
        result: { status: 'catch_all', email: 'lead3@example.org', reason: 'catch_all_domain', provider: 'microsoft' },
      },
      {
        id: 'verify-job-4',
        operation: 'verify',
        execution_state: 'incomplete',
        charged_micros: 0,
        result: { status: 'valid', email: 'lead4@example.org', reason: 'timeout', provider: 'other' },
      },
      {
        id: 'verify-job-5',
        operation: 'verify',
        execution_state: 'review',
        charged_micros: 0,
        result: { status: 'valid', email: 'lead5@example.org', reason: 'manual_review', provider: 'other' },
      },
    ];

    // Identity mismatch detection on tampered normalized email
    const tampered = settledJobs.map((j) => ({ ...j, result: { ...j.result } }));
    tampered[0]!.result.email = 'spoofed@example.org';
    expect(() =>
      runCode('Match jobs & check poll status', [{ jobs: tampered }], pollSources, 2),
    ).toThrow(/identity mismatch/i);

    // Clean final settlement (reverse order to verify Map matching by job ID!)
    const settled = runCode(
      'Match jobs & check poll status',
      [{ jobs: [...settledJobs].reverse() }],
      pollSources,
      2,
    );
    expect(settled[0].poll).toBe(false);
    expect(settled[0].records).toHaveLength(8);
    expect(settled[0].records.map((r: any) => r.inboxfound_status)).toEqual([
      'valid',
      'valid',
      'invalid',
      'catch_all',
      'incomplete',
      'review',
      'retry',
      'check_input',
    ]);

    // Classify 3-way verdicts + formula sanitization defense-in-depth
    const classified = runCode('Classify rescue verdicts', settled, {
      'Configure rescue settings': liveSettings,
    });
    expect(classified.map((r) => r.route_bucket)).toEqual([
      'recovered_valid',
      'recovered_valid',
      'invalid_suppression',
      'unresolved_review',
      'retry_pending',
      'retry_pending',
      'retry_pending',
      'retry_pending',
    ]);
    // Leading '=' sanitized from inboxfound_reason
    expect(classified[1].inboxfound_reason).toBe('smtp_accepted');

    // Prepare Sheet RAW write-back retains exact original_email & writes exact 5 columns
    const sheetUpdates = runCode('Prepare Sheet RAW write-back', classified);
    expect(sheetUpdates).toHaveLength(8);
    expect(sheetUpdates[0]).toEqual({
      email: '  Lead0@Example.ORG ',
      inboxfound_status: 'valid',
      inboxfound_reason: 'profile_linked',
      inboxfound_provider: 'google',
      inboxfound_usd: 0.002,
    });
    expect(Object.keys(sheetUpdates[0]).sort()).toEqual([
      'email',
      'inboxfound_provider',
      'inboxfound_reason',
      'inboxfound_status',
      'inboxfound_usd',
    ]);

    // Suppression, manual-review, and PII-free retry buckets
    const suppressed = runCode(
      'Prepare suppression bucket',
      classified.filter((r) => r.route_bucket === 'invalid_suppression'),
    );
    expect(suppressed).toHaveLength(1);
    expect(suppressed[0].inboxfound_status).toBe('invalid');

    const reviewBucket = runCode(
      'Prepare manual-review bucket',
      classified.filter((r) => r.route_bucket === 'unresolved_review'),
    );
    expect(reviewBucket).toHaveLength(1);
    expect(reviewBucket[0].inboxfound_usd).toBe(0);

    const retrySummary = runCode(
      'Log pending & retry summary',
      classified.filter((r) => r.route_bucket === 'retry_pending'),
      { 'Configure rescue settings': liveSettings },
    )[0];
    expect(retrySummary).toMatchObject({
      retry_queue_total: 4,
      counts: { pending: 0, incomplete: 1, review: 1, retry: 1, check_input: 1 },
    });
    expect(JSON.stringify(retrySummary)).not.toContain('@');

    // PII-free Slack ROI digest
    const digest = runCode('Build Slack ROI digest', classified, {
      'Filter catch-all candidates': plan,
    })[0];
    // Spend: 2 valid + 1 invalid = 3 * $0.002 = $0.006; 2 recovered -> $0.003/recovered
    expect(digest).toMatchObject({
      total_rows_scanned: 8,
      candidates_selected: 8,
      recovered_valid_count: 2,
      profile_linked_count: 1,
      invalid_bounces_prevented: 1,
      unresolved_zero_cost_count: 1,
      retry_or_pending_count: 4,
      total_spend_micros: 6000,
      total_spend_usd: 0.006,
      cost_per_recovered_usd: 0.003,
    });
    expect(digest.slack_text).toContain('profile_linked');
    expect(digest.slack_text).toContain('$0.0030');
    expect(digest.slack_text).not.toContain('@');
    expect(digest.slack_text).not.toContain('Lead 0');

    // Zero recovered -> cost_per_recovered_usd: null
    const zeroDigest = runCode(
      'Build Slack ROI digest',
      classified.filter((r) => r.route_bucket !== 'recovered_valid'),
      { 'Filter catch-all candidates': plan },
    )[0];
    expect(zeroDigest.cost_per_recovered_usd).toBeNull();
    expect(zeroDigest.slack_text).toContain('N/A');

    // Error Trigger redacts emails, Bearer tokens, and API keys
    const errAlert = runCode('Redact error payload for Slack', [
      {
        workflow: { name: workflow.name },
        execution: {
          id: 'exec-99',
          lastNodeExecuted: 'Submit catch-all verify batch',
          error: {
            message:
              'Auth failed: Bearer tok_abc123456 and ak_live_999999999999 and xoxb-secret-token and ntn_secret123 for alice@example.org',
          },
        },
      },
    ])[0];
    expect(errAlert.sanitized_error).not.toContain('tok_abc123456');
    expect(errAlert.sanitized_error).not.toContain('ak_live_999999999999');
    expect(errAlert.sanitized_error).not.toContain('xoxb-secret-token');
    expect(errAlert.sanitized_error).not.toContain('ntn_secret123');
    expect(errAlert.sanitized_error).not.toContain('alice@example.org');
    expect(errAlert.slack_error_text).toContain('Bearer [redacted]');
    expect(errAlert.slack_error_text).toContain('[redacted-token]');
    expect(errAlert.slack_error_text).toContain('[redacted-email]');
  });
});
