import type { IDataObject } from 'n8n-workflow';

export interface InboxFoundFindResult {
	operation: 'find';
	email: string | null;
	status: 'found' | 'not_found' | 'unknown';
	reason: string;
	confidence: 'high' | 'medium' | 'low' | null;
	mailbox: string;
	provider: string | null;
	domain: string | null;
	role: boolean;
	free: boolean;
	disposable: boolean;
}

export interface InboxFoundVerifyResult {
	operation: 'verify';
	email: string | null;
	status: 'valid' | 'invalid' | 'catch_all' | 'unknown';
	reason: string;
	provider: string | null;
	domain: string | null;
	catch_all: boolean | null;
	role: boolean;
	free: boolean;
	disposable: boolean;
	retryable: boolean;
	checked_at: string | null;
}

export interface InboxFoundJob {
	id: string;
	operation: 'find' | 'verify';
	execution_state: 'queued' | 'running' | 'complete' | 'incomplete' | 'review';
	billing: 'reserved' | 'charged' | 'released';
	charged_micros: number;
	rate_micros: number;
	result: InboxFoundFindResult | InboxFoundVerifyResult | null;
}

export interface InboxFoundAccount {
	id: string;
	currency: string;
	availableMicros: number;
	purchasedMicros: number;
	reservedMicros: number;
	estimates?: {
		finds?: number;
		verifies?: number;
	};
	rates?: {
		findMicros?: number;
		verifyMicros?: number;
		findChargingEnabled?: boolean;
	};
	scopes?: string[];
	autoTopUpEnabled?: boolean;
	checkedAt?: string;
}

export const IDEMPOTENCY_KEY_RE = /^[a-zA-Z0-9_-]{16,100}$/;

/**
 * Normalize a company domain or website URL into a bare lowercase domain.
 *
 * Examples:
 *   "https://www.Example.com/about?ref=1" -> "example.com"
 *   "WWW.ACME.IO." -> "acme.io"
 *   "example.com" -> "example.com"
 */
export function normalizeDomain(raw: string): string {
	let value = raw.trim();
	if (!value) return '';
	if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) {
		try {
			value = new URL(value).hostname;
		} catch {
			value = value.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');
		}
	}
	// Strip path, query, fragment, userinfo, and port if given without scheme
	value = value.split(/[/?#]/, 1)[0] ?? '';
	const atIndex = value.lastIndexOf('@');
	if (atIndex !== -1) value = value.slice(atIndex + 1);
	value = value.replace(/:\d+$/, '');
	value = value.toLowerCase().replace(/^www\./, '').replace(/\.+$/, '');
	return value;
}

export function normalizeBaseUrl(raw: string | undefined): string {
	const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
	return trimmed || 'https://inboxfound.com';
}

export function shouldStopPolling(executionState: string): boolean {
	return (
		executionState === 'complete' ||
		executionState === 'incomplete' ||
		executionState === 'review'
	);
}

export function microsToUsd(micros: number): number {
	return Math.round(micros) / 1_000_000;
}

export function formatJobOutput(job: InboxFoundJob): IDataObject {
	const result = job.result;
	const base: IDataObject = {
		id: job.id,
		operation: job.operation,
		execution_state: job.execution_state,
		billing: job.billing,
		charged_micros: job.charged_micros,
		charged_usd: microsToUsd(job.charged_micros),
		rate_micros: job.rate_micros,
		email: result?.email ?? null,
		status: result?.status ?? null,
		reason: result?.reason ?? null,
		provider: result?.provider ?? null,
		domain: result?.domain ?? null,
		role: result?.role ?? null,
		free: result?.free ?? null,
		disposable: result?.disposable ?? null,
	};

	if (result && result.operation === 'find') {
		base.confidence = result.confidence;
		base.mailbox = result.mailbox;
	} else if (result && result.operation === 'verify') {
		base.catch_all = result.catch_all;
		base.retryable = result.retryable;
		base.checked_at = result.checked_at;
	}

	base.result = (result as unknown as IDataObject) ?? null;
	return base;
}

export function formatAccountOutput(account: InboxFoundAccount): IDataObject {
	return {
		...(account as unknown as IDataObject),
		available_usd: microsToUsd(account.availableMicros ?? 0),
		purchased_usd: microsToUsd(account.purchasedMicros ?? 0),
		reserved_usd: microsToUsd(account.reservedMicros ?? 0),
		find_rate_usd: microsToUsd(account.rates?.findMicros ?? 0),
		verify_rate_usd: microsToUsd(account.rates?.verifyMicros ?? 0),
	};
}

export function extractRetryAfterMs(error: unknown): number | null {
	if (!error || typeof error !== 'object') return null;
	const err = error as {
		statusCode?: number;
		httpCode?: string;
		response?: { status?: number; headers?: Record<string, string | undefined> };
	};
	const status = err.statusCode ?? err.response?.status ?? Number(err.httpCode);
	if (status !== 429) return null;
	const raw =
		err.response?.headers?.['retry-after'] ?? err.response?.headers?.['Retry-After'];
	const seconds = raw ? Number.parseInt(raw, 10) : 5;
	if (!Number.isFinite(seconds) || seconds <= 0) return 5_000;
	return Math.min(seconds, 60) * 1_000;
}
