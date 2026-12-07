import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError, sleep } from 'n8n-workflow';
import {
	IDEMPOTENCY_KEY_RE,
	extractRetryAfterMs,
	formatAccountOutput,
	formatJobOutput,
	normalizeBaseUrl,
	normalizeDomain,
	shouldStopPolling,
	type InboxFoundAccount,
	type InboxFoundJob,
} from './helpers';

const SERVER_MAX_WAIT_SECONDS = 25;
const MIN_POLL_PAUSE_MS = 2_000;
const MAX_RATE_LIMIT_RETRIES = 3;

async function requestWithRateLimitRetry<T>(
	ctx: IExecuteFunctions,
	options: IHttpRequestOptions,
): Promise<T> {
	let attempts = 0;
	while (true) {
		try {
			return (await ctx.helpers.httpRequestWithAuthentication.call(
				ctx,
				'inboxFoundApi',
				options,
			)) as T;
		} catch (error) {
			const retryMs = extractRetryAfterMs(error);
			if (retryMs !== null && attempts < MAX_RATE_LIMIT_RETRIES) {
				attempts++;
				await sleep(retryMs);
				continue;
			}
			throw new NodeApiError(ctx.getNode(), error as JsonObject);
		}
	}
}

async function pollUntilSettled(
	ctx: IExecuteFunctions,
	baseUrl: string,
	initialJob: InboxFoundJob,
	deadlineMs: number,
): Promise<InboxFoundJob> {
	let job = initialJob;
	while (!shouldStopPolling(job.execution_state)) {
		const remainingMs = deadlineMs - Date.now();
		if (remainingMs <= 0) break;

		const waitSeconds = Math.max(
			1,
			Math.min(SERVER_MAX_WAIT_SECONDS, Math.ceil(remainingMs / 1000)),
		);
		const startedAt = Date.now();
		job = await requestWithRateLimitRetry<InboxFoundJob>(ctx, {
			method: 'GET',
			url: `${baseUrl}/api/v1/jobs/${encodeURIComponent(job.id)}`,
			qs: { wait: waitSeconds },
			json: true,
		});

		if (shouldStopPolling(job.execution_state)) break;
		// Guard against tight loops if a server responds before the wait window elapses.
		const elapsed = Date.now() - startedAt;
		if (elapsed < MIN_POLL_PAUSE_MS && Date.now() < deadlineMs) {
			await sleep(Math.min(MIN_POLL_PAUSE_MS - elapsed, Math.max(0, deadlineMs - Date.now())));
		}
	}
	return job;
}

export class InboxFound implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'InboxFound',
		name: 'inboxFound',
		icon: {
			light: 'file:inboxfound.svg',
			dark: 'file:inboxfound.dark.svg',
		},
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description:
			'Find and live-verify B2B work email addresses against receiving mail hosts (pay only for definite answers)',
		defaults: {
			name: 'InboxFound',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				name: 'inboxFoundApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Email',
						value: 'email',
					},
					{
						name: 'Job',
						value: 'job',
					},
					{
						name: 'Account',
						value: 'account',
					},
				],
				default: 'email',
			},
			// Email operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['email'],
					},
				},
				options: [
					{
						name: 'Find',
						value: 'find',
						description:
							'Find and live-verify a B2B work email from full name and company domain (charged only when status is found)',
						action: 'Find a work email',
					},
					{
						name: 'Verify',
						value: 'verify',
						description:
							'Verify whether an email mailbox is real, including catch-all profile linkage (charged only for valid or invalid)',
						action: 'Verify an email address',
					},
				],
				default: 'find',
			},
			// Job operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['job'],
					},
				},
				options: [
					{
						name: 'Get',
						value: 'get',
						description: 'Read a lookup job status and result by ID (free)',
						action: 'Get a lookup job',
					},
				],
				default: 'get',
			},
			// Account operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['account'],
					},
				},
				options: [
					{
						name: 'Get Balance',
						value: 'getBalance',
						description: 'Read live wallet balance, rates, lookup estimates, and API key scopes (free)',
						action: 'Get account balance',
					},
				],
				default: 'getBalance',
			},
			// Find fields
			{
				displayName: 'Full Name',
				name: 'name',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'Rachel Okafor',
				description: "The person's full name as the company would write it",
				displayOptions: {
					show: {
						resource: ['email'],
						operation: ['find'],
					},
				},
			},
			{
				displayName: 'Company Domain',
				name: 'domain',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'example.com',
				description:
					'Company domain (or website URL — scheme, www., and path are stripped automatically). Consumer domains like gmail.com are not supported for find.',
				displayOptions: {
					show: {
						resource: ['email'],
						operation: ['find'],
					},
				},
			},
			// Verify fields
			{
				displayName: 'Email Address',
				name: 'email',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'r.okafor@example.com',
				description: 'The email address to verify live against the receiving mail host',
				displayOptions: {
					show: {
						resource: ['email'],
						operation: ['verify'],
					},
				},
			},
			// Job Get fields
			{
				displayName: 'Job ID',
				name: 'jobId',
				type: 'string',
				required: true,
				default: '',
				placeholder: '3f6b1c2e-8d47-4a0b-9e21-6c5d4b3a2f10',
				description: 'The UUID returned by an earlier Find or Verify submission',
				displayOptions: {
					show: {
						resource: ['job'],
						operation: ['get'],
					},
				},
			},
			// Options for Find / Verify
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						resource: ['email'],
						operation: ['find', 'verify'],
					},
				},
				options: [
					{
						displayName: 'Wait for Result',
						name: 'waitForResult',
						type: 'boolean',
						default: true,
						description:
							'Whether to wait until the lookup reaches a final state before outputting the item. Disable to return the job ID immediately.',
					},
					{
						displayName: 'Max Wait Seconds',
						name: 'maxWaitSeconds',
						type: 'number',
						typeOptions: {
							minValue: 5,
							maxValue: 300,
						},
						default: 120,
						description:
							'Maximum total seconds to wait for a result before returning the in-flight job',
					},
					{
						displayName: 'Idempotency Key',
						name: 'idempotencyKey',
						type: 'string',
						default: '',
						placeholder: 'Leave blank for automatic daily deduplication',
						description:
							'Optional 16–100 character key (letters, digits, _, -). Leave blank to let InboxFound derive a per-UTC-day key so retries replay at $0.00.',
					},
				],
			},
			// Options for Job Get
			{
				displayName: 'Options',
				name: 'jobOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						resource: ['job'],
						operation: ['get'],
					},
				},
				options: [
					{
						displayName: 'Wait for Result',
						name: 'waitForResult',
						type: 'boolean',
						default: false,
						description:
							'Whether to long-poll until the job settles (up to Max Wait Seconds) instead of returning immediately',
					},
					{
						displayName: 'Max Wait Seconds',
						name: 'maxWaitSeconds',
						type: 'number',
						typeOptions: {
							minValue: 5,
							maxValue: 300,
						},
						default: 60,
						description: 'Maximum total seconds to wait when Wait for Result is enabled',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		const credentials = (await this.getCredentials('inboxFoundApi')) as {
			baseUrl?: string;
		};
		const baseUrl = normalizeBaseUrl(credentials.baseUrl);

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;

				if (resource === 'account' && operation === 'getBalance') {
					const account = await requestWithRateLimitRetry<InboxFoundAccount>(this, {
						method: 'GET',
						url: `${baseUrl}/api/v1/account`,
						json: true,
					});
					returnData.push({
						json: formatAccountOutput(account),
						pairedItem: { item: i },
					});
					continue;
				}

				if (resource === 'job' && operation === 'get') {
					const jobId = (this.getNodeParameter('jobId', i) as string).trim();
					if (!jobId) {
						throw new NodeOperationError(this.getNode(), 'Job ID is required', {
							itemIndex: i,
						});
					}
					const jobOptions = this.getNodeParameter('jobOptions', i, {}) as {
						waitForResult?: boolean;
						maxWaitSeconds?: number;
					};
					const waitForResult = jobOptions.waitForResult === true;
					const maxWaitSeconds = Math.max(
						5,
						Math.min(300, Number(jobOptions.maxWaitSeconds ?? 60)),
					);
					const deadlineMs = Date.now() + maxWaitSeconds * 1000;
					const initialWait = waitForResult
						? Math.min(SERVER_MAX_WAIT_SECONDS, maxWaitSeconds)
						: 0;

					let job = await requestWithRateLimitRetry<InboxFoundJob>(this, {
						method: 'GET',
						url: `${baseUrl}/api/v1/jobs/${encodeURIComponent(jobId)}`,
						qs: initialWait > 0 ? { wait: initialWait } : {},
						json: true,
					});
					if (waitForResult && !shouldStopPolling(job.execution_state)) {
						job = await pollUntilSettled(this, baseUrl, job, deadlineMs);
					}
					returnData.push({
						json: formatJobOutput(job),
						pairedItem: { item: i },
					});
					continue;
				}

				if (resource === 'email' && (operation === 'find' || operation === 'verify')) {
					const options = this.getNodeParameter('options', i, {}) as {
						waitForResult?: boolean;
						maxWaitSeconds?: number;
						idempotencyKey?: string;
					};
					const waitForResult = options.waitForResult !== false;
					const maxWaitSeconds = Math.max(
						5,
						Math.min(300, Number(options.maxWaitSeconds ?? 120)),
					);
					const rawKey = (options.idempotencyKey ?? '').trim();
					if (rawKey && !IDEMPOTENCY_KEY_RE.test(rawKey)) {
						throw new NodeOperationError(
							this.getNode(),
							'Idempotency Key must be 16–100 characters using only letters, digits, underscores, and hyphens (or leave blank for automatic daily deduplication).',
							{ itemIndex: i },
						);
					}

					let body: IDataObject;
					if (operation === 'find') {
						const name = (this.getNodeParameter('name', i) as string).trim();
						const rawDomain = this.getNodeParameter('domain', i) as string;
						const domain = normalizeDomain(rawDomain);
						if (!name || name.length < 2) {
							throw new NodeOperationError(
								this.getNode(),
								'Full Name must be at least 2 characters.',
								{ itemIndex: i },
							);
						}
						if (!domain || !domain.includes('.')) {
							throw new NodeOperationError(
								this.getNode(),
								`Company Domain "${rawDomain}" is not a valid domain (expected e.g. example.com).`,
								{ itemIndex: i },
							);
						}
						body = { name, domain };
					} else {
						const email = (this.getNodeParameter('email', i) as string).trim();
						if (!email || !email.includes('@')) {
							throw new NodeOperationError(
								this.getNode(),
								`Email Address "${email}" is not valid.`,
								{ itemIndex: i },
							);
						}
						body = { email };
					}

					const headers: IDataObject = {
						'Content-Type': 'application/json',
					};
					if (rawKey) {
						headers['Idempotency-Key'] = rawKey;
					}

					const deadlineMs = Date.now() + maxWaitSeconds * 1000;
					const initialWait = waitForResult
						? Math.min(SERVER_MAX_WAIT_SECONDS, maxWaitSeconds)
						: 0;

					let job = await requestWithRateLimitRetry<InboxFoundJob>(this, {
						method: 'POST',
						url: `${baseUrl}/api/v1/${operation}`,
						headers,
						qs: initialWait > 0 ? { wait: initialWait } : {},
						body,
						json: true,
					});

					if (waitForResult && !shouldStopPolling(job.execution_state)) {
						job = await pollUntilSettled(this, baseUrl, job, deadlineMs);
					}

					returnData.push({
						json: formatJobOutput(job),
						pairedItem: { item: i },
					});
					continue;
				}

				throw new NodeOperationError(
					this.getNode(),
					`Unsupported resource/operation: ${resource}/${operation}`,
					{ itemIndex: i },
				);
			} catch (error) {
				if (this.continueOnFail()) {
					const errObj = error as { message?: string; description?: string };
					returnData.push({
						json: {
							error: errObj?.message ?? String(error),
							...(errObj?.description ? { description: errObj.description } : {}),
						},
						pairedItem: { item: i },
					});
					continue;
				}
				if (error instanceof NodeOperationError) {
					throw new NodeOperationError(this.getNode(), error, { itemIndex: i });
				}
				throw new NodeApiError(this.getNode(), error as JsonObject, { itemIndex: i });
			}
		}

		return [returnData];
	}
}
