import { describe, expect, it, vi } from 'vitest';
import type { IExecuteFunctions, INode } from 'n8n-workflow';
import {
	extractRetryAfterMs,
	formatAccountOutput,
	formatJobOutput,
	normalizeBaseUrl,
	normalizeDomain,
	shouldStopPolling,
} from '../nodes/InboxFound/helpers';
import { InboxFound } from '../nodes/InboxFound/InboxFound.node';

vi.mock('n8n-workflow', async () => {
	const actual = await vi.importActual<typeof import('n8n-workflow')>('n8n-workflow');
	return {
		...actual,
		sleep: vi.fn(async () => undefined),
	};
});

function createContext(
	params: Record<string, unknown>,
	responses: Array<unknown | Error>,
	options?: { continueOnFail?: boolean; itemCount?: number },
): {
	ctx: IExecuteFunctions;
	requests: Array<Record<string, unknown>>;
} {
	const requests: Array<Record<string, unknown>> = [];
	const queue = [...responses];
	const items = Array.from({ length: options?.itemCount ?? 1 }, () => ({ json: {} }));
	const node: INode = {
		id: 'node-1',
		name: 'InboxFound',
		type: 'n8n-nodes-inboxfound.inboxFound',
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
	};

	const ctx = {
		getInputData: () => items,
		getNode: () => node,
		getCredentials: async () => ({
			apiKey: 'ak_test_fixture_key',
			baseUrl: 'https://inboxfound.com/',
		}),
		getNodeParameter: (name: string, _index: number, fallback?: unknown) =>
			name in params ? params[name] : fallback,
		continueOnFail: () => options?.continueOnFail ?? false,
		helpers: {
			httpRequestWithAuthentication: async function (
				this: unknown,
				_credType: string,
				reqOptions: Record<string, unknown>,
			) {
				requests.push(reqOptions);
				const next = queue.shift();
				if (next instanceof Error) throw next;
				return next;
			},
		},
	} as unknown as IExecuteFunctions;

	return { ctx, requests };
}

describe('helpers', () => {
	it('normalizes domains and website URLs cleanly', () => {
		expect(normalizeDomain('https://www.Example.com/about?ref=1')).toBe('example.com');
		expect(normalizeDomain('http://WWW.ACME.IO:443/team#top')).toBe('acme.io');
		expect(normalizeDomain('  example.com.  ')).toBe('example.com');
		expect(normalizeDomain('user@sub.example.co.uk')).toBe('sub.example.co.uk');
		expect(normalizeDomain('')).toBe('');
	});

	it('normalizes base URL and terminal states', () => {
		expect(normalizeBaseUrl('https://inboxfound.com///')).toBe('https://inboxfound.com');
		expect(normalizeBaseUrl('')).toBe('https://inboxfound.com');
		expect(shouldStopPolling('complete')).toBe(true);
		expect(shouldStopPolling('incomplete')).toBe(true);
		expect(shouldStopPolling('review')).toBe(true);
		expect(shouldStopPolling('queued')).toBe(false);
		expect(shouldStopPolling('running')).toBe(false);
	});

	it('extracts Retry-After milliseconds only for HTTP 429', () => {
		expect(
			extractRetryAfterMs({
				statusCode: 429,
				response: { headers: { 'retry-after': '7' } },
			}),
		).toBe(7_000);
		expect(extractRetryAfterMs({ statusCode: 402 })).toBeNull();
	});

	it('formats account output with USD helper fields', () => {
		const out = formatAccountOutput({
			id: 'acct_1',
			currency: 'USD',
			availableMicros: 5_000_000,
			purchasedMicros: 4_000_000,
			reservedMicros: 16_000,
			rates: { findMicros: 8000, verifyMicros: 2000, findChargingEnabled: true },
		});
		expect(out.available_usd).toBe(5);
		expect(out.find_rate_usd).toBe(0.008);
		expect(out.verify_rate_usd).toBe(0.002);
	});

	it('formats job output with top-level email and status while preserving full result', () => {
		const out = formatJobOutput({
			id: 'job-1',
			operation: 'find',
			execution_state: 'complete',
			billing: 'charged',
			charged_micros: 8000,
			rate_micros: 8000,
			result: {
				operation: 'find',
				email: 'r.okafor@example.com',
				status: 'found',
				reason: 'qualified',
				confidence: 'high',
				mailbox: 'valid',
				provider: 'microsoft',
				domain: 'example.com',
				role: false,
				free: false,
				disposable: false,
			},
		});
		expect(out.email).toBe('r.okafor@example.com');
		expect(out.status).toBe('found');
		expect(out.confidence).toBe('high');
		expect(out.charged_usd).toBe(0.008);
		expect((out.result as { provider: string }).provider).toBe('microsoft');
	});
});

describe('InboxFound node execute', () => {
	const node = new InboxFound();

	it('finds a work email in one sync call (?wait=25) and strips website URL scheme/www', async () => {
		const { ctx, requests } = createContext(
			{
				resource: 'email',
				operation: 'find',
				name: 'Rachel Okafor',
				domain: 'https://www.Example.com/about',
				options: { waitForResult: true, maxWaitSeconds: 60 },
			},
			[
				{
					id: 'b7d2e9a4-1c3f-4e8a-a5b6-2d9f0c1e7a34',
					operation: 'find',
					execution_state: 'complete',
					billing: 'charged',
					charged_micros: 8000,
					rate_micros: 8000,
					result: {
						operation: 'find',
						email: 'r.okafor@example.com',
						status: 'found',
						reason: 'qualified',
						confidence: 'high',
						mailbox: 'valid',
						provider: 'google',
						domain: 'example.com',
						role: false,
						free: false,
						disposable: false,
					},
				},
			],
		);

		const [output] = await node.execute.call(ctx);
		expect(requests).toHaveLength(1);
		expect(requests[0].url).toBe('https://inboxfound.com/api/v1/find');
		expect(requests[0].qs).toEqual({ wait: 25 });
		expect(requests[0].body).toEqual({ name: 'Rachel Okafor', domain: 'example.com' });
		expect(output[0].json.email).toBe('r.okafor@example.com');
		expect(output[0].json.status).toBe('found');
		expect(output[0].json.charged_usd).toBe(0.008);
	});

	it('long-polls GET /api/v1/jobs/{id}?wait=... when initial POST stays running', async () => {
		const { ctx, requests } = createContext(
			{
				resource: 'email',
				operation: 'verify',
				email: 'r.okafor@example.com',
				options: {
					waitForResult: true,
					maxWaitSeconds: 60,
					idempotencyKey: 'n8n-verify-key-0001',
				},
			},
			[
				{
					id: '3f6b1c2e-8d47-4a0b-9e21-6c5d4b3a2f10',
					operation: 'verify',
					execution_state: 'running',
					billing: 'reserved',
					charged_micros: 0,
					rate_micros: 2000,
					result: null,
				},
				{
					id: '3f6b1c2e-8d47-4a0b-9e21-6c5d4b3a2f10',
					operation: 'verify',
					execution_state: 'complete',
					billing: 'charged',
					charged_micros: 2000,
					rate_micros: 2000,
					result: {
						operation: 'verify',
						email: 'r.okafor@example.com',
						status: 'valid',
						reason: 'profile_linked',
						provider: 'microsoft',
						domain: 'example.com',
						catch_all: true,
						role: false,
						free: false,
						disposable: false,
						retryable: false,
						checked_at: '2026-12-07T17:00:00.000Z',
					},
				},
			],
		);

		const [output] = await node.execute.call(ctx);
		expect(requests).toHaveLength(2);
		expect(requests[0].headers).toMatchObject({ 'Idempotency-Key': 'n8n-verify-key-0001' });
		expect(requests[1].method).toBe('GET');
		expect(requests[1].url).toBe(
			'https://inboxfound.com/api/v1/jobs/3f6b1c2e-8d47-4a0b-9e21-6c5d4b3a2f10',
		);
		expect(output[0].json.status).toBe('valid');
		expect(output[0].json.reason).toBe('profile_linked');
		expect(output[0].json.catch_all).toBe(true);
	});

	it('stops immediately on review state without polling again', async () => {
		const { ctx, requests } = createContext(
			{
				resource: 'email',
				operation: 'verify',
				email: 'r.okafor@example.com',
				options: { waitForResult: true },
			},
			[
				{
					id: '3f6b1c2e-8d47-4a0b-9e21-6c5d4b3a2f10',
					operation: 'verify',
					execution_state: 'review',
					billing: 'reserved',
					charged_micros: 0,
					rate_micros: 2000,
					result: null,
				},
			],
		);

		const [output] = await node.execute.call(ctx);
		expect(requests).toHaveLength(1);
		expect(output[0].json.execution_state).toBe('review');
	});

	it('reads account balance with USD conversion', async () => {
		const { ctx, requests } = createContext(
			{
				resource: 'account',
				operation: 'getBalance',
			},
			[
				{
					id: 'acct_123',
					currency: 'USD',
					availableMicros: 25_000_000,
					purchasedMicros: 25_000_000,
					reservedMicros: 0,
					rates: { findMicros: 8000, verifyMicros: 2000, findChargingEnabled: true },
					scopes: ['find', 'verify'],
				},
			],
		);

		const [output] = await node.execute.call(ctx);
		expect(requests).toHaveLength(1);
		expect(requests[0].url).toBe('https://inboxfound.com/api/v1/account');
		expect(output[0].json.available_usd).toBe(25);
	});

	it('retries HTTP 429 with Retry-After and supports continueOnFail', async () => {
		const rateLimitError = Object.assign(new Error('Too Many Requests'), {
			statusCode: 429,
			response: { status: 429, headers: { 'retry-after': '1' } },
		});
		const { ctx, requests } = createContext(
			{
				resource: 'account',
				operation: 'getBalance',
			},
			[
				rateLimitError,
				{
					id: 'acct_123',
					currency: 'USD',
					availableMicros: 1_000_000,
					purchasedMicros: 0,
					reservedMicros: 0,
				},
			],
		);
		const [output] = await node.execute.call(ctx);
		expect(requests).toHaveLength(2);
		expect(output[0].json.available_usd).toBe(1);

		const failCtx = createContext(
			{
				resource: 'email',
				operation: 'find',
				name: 'Rachel Okafor',
				domain: 'not-a-domain',
				options: {},
			},
			[],
			{ continueOnFail: true },
		);
		const [errOut] = await node.execute.call(failCtx.ctx);
		expect(errOut[0].json.error).toContain('not a valid domain');
	});
});
