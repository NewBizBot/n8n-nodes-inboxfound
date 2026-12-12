import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const file = 'examples/cloud-ready/recover-catch-all-google-sheets.json';
const workflow = JSON.parse(readFileSync(file, 'utf8'));
type Row = Record<string, unknown>;
type Node = { name: string; type: string; parameters: Record<string, any> };
const nodes: Node[] = workflow.nodes;
const params = (name: string) => nodes.find(n => n.name === name)!.parameters;
const setup = JSON.parse(params('Setup').jsonOutput);
const live = { ...setup, live: true, sheetId: 'synthetic' };

// Run the JS embedded in the distributed file with n8n's three data bindings.
function run(name: string, input: Row[], sources: Record<string, Row> = {}, index = 0): any[] {
  const all = () => input.map(json => ({ json }));
  const fn = new Function('$input', '$', '$runIndex', params(name).jsCode);
  return fn({ first: () => all()[0], all }, (step: string) => ({
    first: () => ({ json: sources[step] }),
  }), index).map((item: { json: Row }) => item.json);
}

const row = (i: number, status: string) => ({ email: 'row' + i + '@example.org', status });
const select = (rows: Row[], settings = live) => run('Choose unresolved rows', rows, { Setup: settings })[0];

describe('Google Sheets catch-all recovery', () => {
  it('imports inactive, uses native nodes, and never sends a message', () => {
    expect(workflow.active).toBe(false);
    expect(nodes.filter(n => n.type.endsWith('Trigger')).map(n => n.type)).toEqual(['n8n-nodes-base.manualTrigger']);
    expect(nodes.filter(n => n.type.endsWith('httpRequest')).map(n => {
      expect(n.parameters.genericAuthType).toBe('httpHeaderAuth');
      expect(n.parameters.options.redirect.redirect.followRedirects).toBe(false);
      return n.parameters.url;
    })).toEqual(['account', 'verify/batch', 'jobs/batch'].map(p => 'https://inboxfound.com/api/v1/' + p));
    const write = params('Update results by email');
    expect(write.operation).toBe('update');
    expect(write.options.cellFormat).toBe('RAW');
    expect(write.columns.matchingColumns).toEqual(['email']);
    expect(write.documentId).toEqual(params('Read leads').documentId);
    expect(write.sheetName).toEqual(params('Read leads').sheetName);
    expect(nodes.every(n => n.type.startsWith('n8n-nodes-base.') && !('credentials' in n))).toBe(true);
    const outputs = (name: string) => workflow.connections[name].main.map((port: Node[]) => port[0].node);
    expect(outputs('Run live checks?')).toEqual(['Check rate and scope', 'Preview only']);
    expect(outputs('Still working?')).toEqual(['Wait five seconds', 'Prepare sheet updates']);
    expect(outputs('Refresh job statuses')).toEqual(['Match jobs and check progress']);
  });

  it('starts with a free, private preview and blocks accidental live sample checks', () => {
    const demo = run('Try example rows', [setup]);
    const plan = select(demo, setup);
    const summary = run('Preview only', [plan])[0];
    expect(summary).toMatchObject({ live: false, total: 5, eligible: 3, max_verification_usd: 0.006, checks_submitted: 0 });
    expect(JSON.stringify(summary)).not.toContain('@');
    expect(() => run('Try example rows', [live])).toThrow(/Sheet ID/);
    expect(() => select([{}])).toThrow(/headers/);
    expect(select([row(1, 'valid')]).live).toBe(false);
    expect(() => select(demo, { ...live, live: 'true' })).toThrow(/true or false/);
  });

  it('skips duplicates even when one is decided, retains original matching cells, and caps spend', () => {
    const plan = select([
      row(0, 'valid'), row(0, 'risky'), row(1, 'invalid'), { email: '=bad', status: 'unknown' },
      { ...row(2, 'risky'), inboxfound_status: 'unknown' },
      { email: ' Row3@Example.org ', status: ' Accept_All ', inboxfound_status: 'pending' },
      ...Array.from({ length: 24 }, (_, i) => row(i + 4, 'catch all')),
    ]);
    expect(plan).toMatchObject({
      next_batch: 20, remaining: 5, max_verification_usd: 0.04,
      skipped: { duplicate: 1, invalid_input: 1, other_status: 2, already_checked: 1 },
    });
    expect(plan.selected[0]).toEqual({ original: ' Row3@Example.org ', email: 'row3@example.org' });
    const gate = (scopes: string[], verifyMicros: number) => run('Limit verification spend',
      [{ scopes, rates: { verifyMicros } }], { 'Choose unresolved rows': plan });
    expect(() => gate([], 2000)).toThrow(/scope/);
    expect(() => gate(['verify'], 3000)).toThrow(/rate/);
    expect(gate(['verify'], 2000)).toHaveLength(20);
    expect(params('Hash retry keys').value).toContain('runTag');
    expect(params('Hash retry keys').type).toBe('SHA256');
    const batch = run('Prepare batch', [{ ...plan.selected[0], key: 'a'.repeat(64), extra: 'private' }])[0];
    expect(batch.jobs).toEqual([{ email: 'row3@example.org', key: 'sheets_' + 'a'.repeat(64) }]);
  });

  it('matches by job ID, bounds polling and separates incomplete and review from verdicts', () => {
    const plan = select(Array.from({ length: 7 }, (_, i) => row(i, 'risky')));
    const jobs = plan.selected.map(({ email }: { email: string }, i: number) => ({ email, key: 'key' + i }));
    const results = jobs.map((j: Row, i: number) => i === 6 ? { ...j, error: 'job_capacity_limit', job: null } : {
      ...j, error: null, job: { id: 'id' + i, operation: 'verify', execution_state: 'queued', charged_micros: 0 },
    });
    const sources = { 'Prepare batch': { jobs }, 'Choose unresolved rows': plan, 'Submit checks': { results } };
    const match = (input: Row, index: number) => run('Match jobs and check progress', [input], sources, index)[0];
    const first = match({ results }, 0);
    expect(first.poll).toBe(true);
    expect(first.ids).toHaveLength(6);
    const queued = results.slice(0, 6).map((r: any) => r.job);
    expect(match({ jobs: queued }, 30).poll).toBe(false);
    expect(() => match({ jobs: [] }, 1)).toThrow(/identity/);
    const finalJobs = queued.map((job: Row, i: number) => ({
      ...job, execution_state: i === 4 ? 'incomplete' : i === 5 ? 'review' : 'complete',
      result: { status: ['valid', 'invalid', 'unknown', 'catch_all', 'valid', 'valid'][i], email: jobs[i].email },
      charged_micros: i < 2 ? 2000 : 0,
    })).reverse();
    const final = match({ jobs: finalJobs }, 2);
    expect(final.poll).toBe(false);
    const updates = run('Prepare sheet updates', [final]);
    expect(updates[0]).toEqual({ email: jobs[0].email, inboxfound_status: 'valid', inboxfound_usd: 0.002 });
    expect(updates.map(r => r.inboxfound_status)).toEqual(['valid', 'invalid', 'unknown', 'catch_all', 'incomplete', 'review', 'retry']);
    const summary = (rows: Row[]) => run('Cost per recovered address', rows, sources)[0];
    expect(summary(updates)).toMatchObject({ recovered: 1, job_cost_usd: 0.004, cost_per_recovered_usd: 0.004 });
    expect(summary(updates.slice(1)).cost_per_recovered_usd).toBeNull();
    finalJobs[0].result.email = 'other@example.org';
    expect(() => match({ jobs: finalJobs }, 2)).toThrow(/identity/);
  });
});
