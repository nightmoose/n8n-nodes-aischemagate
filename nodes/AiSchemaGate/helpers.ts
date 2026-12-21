/**
 * Pure, n8n-runtime-free helpers for the AISchemaGate node.
 * Mirrors the request/response/JSON-extraction contract proven in
 * contractgate's Zapier integration (zapier/lib/ai_output.js, record.js,
 * base_url.js and the validate_ai_output.js / validate_record.js creates).
 */

const FENCE = '```';

export interface Violation {
	field?: string;
	rule?: string;
	kind?: string;
	message?: string;
	suggestion?: string;
}

export interface ParsedJson {
	parsed: Record<string, unknown> | null;
	error: string | null;
}

export const NOT_ONE_OBJECT_REPAIR =
	'The previous response was not one JSON object. Return ONLY one JSON object that matches the contract. No prose and no markdown fence.';

const DEFAULT_BASE_URL = 'https://api.datacontractgate.com';

/** Strips a single pair of ``` fences (optionally tagged ```json) around the whole string. */
export function stripFence(value: string): string {
	const s = value.trim();
	if (s.length < 2 * FENCE.length || !s.startsWith(FENCE) || !s.endsWith(FENCE)) {
		return s;
	}
	let inner = s.slice(FENCE.length, -FENCE.length);
	if (inner.slice(0, 4).toLowerCase() === 'json') inner = inner.slice(4);
	return inner.trim();
}

/** Finds the first ``` ... ``` block anywhere in the text (plain indexOf scan, no regex backtracking). */
function extractFencedBlock(text: string): string | null {
	const first = text.indexOf(FENCE);
	if (first === -1) return null;
	const second = text.indexOf(FENCE, first + FENCE.length);
	if (second === -1) return null;
	let inner = text.slice(first + FENCE.length, second).trimStart();
	if (inner.slice(0, 4).toLowerCase() === 'json') inner = inner.slice(4);
	return inner.trim();
}

/** Finds the first balanced {...} object in free-form text, ignoring braces inside string literals. */
function extractFirstJsonObject(text: string): string | null {
	const start = text.indexOf('{');
	if (start === -1) return null;
	let depth = 0;
	let inString = false;
	let escape = false;
	for (let i = start; i < text.length; i++) {
		const ch = text[i];
		if (inString) {
			if (escape) {
				escape = false;
			} else if (ch === '\\') {
				escape = true;
			} else if (ch === '"') {
				inString = false;
			}
			continue;
		}
		if (ch === '"') {
			inString = true;
			continue;
		}
		if (ch === '{') depth++;
		else if (ch === '}') {
			depth--;
			if (depth === 0) return text.slice(start, i + 1);
		}
	}
	return null;
}

function truncatedPreview(text: string): string {
	return text.length > 40 ? `${text.slice(0, 40)}…` : text;
}

/**
 * Extracts a single JSON object from raw LLM output: an already-parsed
 * object, a plain JSON string, a markdown-fenced block, or a JSON object
 * embedded in surrounding prose. Returns a short, non-echoing error message
 * instead of parsed on any failure.
 */
export function parseAiOutput(value: unknown): ParsedJson {
	if (Array.isArray(value)) {
		return { parsed: null, error: 'AI output is a JSON array, not one JSON object.' };
	}
	if (value && typeof value === 'object') {
		return { parsed: value as Record<string, unknown>, error: null };
	}
	if (typeof value !== 'string') {
		return { parsed: null, error: 'AI output must be one JSON object.' };
	}
	const text = value.trim();
	if (!text) {
		return { parsed: null, error: 'AI output is empty.' };
	}

	const fenced = extractFencedBlock(text);
	const candidates = [fenced, stripFence(text), extractFirstJsonObject(fenced ?? text)].filter(
		(c): c is string => Boolean(c),
	);

	let sawArray = false;
	for (const candidate of candidates) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(candidate);
		} catch {
			continue;
		}
		if (Array.isArray(parsed)) {
			sawArray = true;
			continue;
		}
		if (parsed && typeof parsed === 'object') {
			return { parsed: parsed as Record<string, unknown>, error: null };
		}
	}

	if (sawArray) {
		return { parsed: null, error: 'AI output is a JSON array, not one JSON object.' };
	}
	return { parsed: null, error: `AI output is not valid JSON (it starts "${truncatedPreview(text)}").` };
}

/** Straight JSON parse for pipeline records: no fence stripping, no prose extraction. */
export function parseRecord(value: unknown): ParsedJson {
	if (Array.isArray(value)) {
		return { parsed: null, error: 'Record must be one JSON object, not an array.' };
	}
	if (value && typeof value === 'object') {
		return { parsed: value as Record<string, unknown>, error: null };
	}
	if (typeof value !== 'string') {
		return { parsed: null, error: 'Record must be one JSON object.' };
	}
	const text = value.trim();
	if (!text) {
		return { parsed: null, error: 'Record is empty.' };
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return { parsed: null, error: `Record is not valid JSON (it starts "${truncatedPreview(text)}").` };
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		return { parsed: null, error: 'Record must be one JSON object, not an array or a bare value.' };
	}
	return { parsed: parsed as Record<string, unknown>, error: null };
}

/** One line per violation; a suggestion (if any) is folded into the message. */
export function summarize(violations: Violation[]): string {
	if (!Array.isArray(violations) || violations.length === 0) return '';
	return violations
		.map((v) => {
			const field = v?.field || v?.rule || 'output';
			let message = v?.message || v?.kind || 'failed validation';
			if (v?.suggestion) message = `${message} (${v.suggestion})`;
			return `${field}: ${message}`;
		})
		.join('\n');
}

/** Repair-prompt style ported from the SDK's defaultRepairPrompt via the Zapier integration. */
export function buildRepairInstructions(violations: Violation[]): string {
	const lines = [
		'The previous JSON failed semantic contract validation. Fix every violation and return ONLY the corrected JSON object. No prose and no markdown fence.',
	];
	for (const v of violations) {
		const field = v?.field || 'output';
		const kind = v?.kind || 'violation';
		const message = v?.message || 'failed validation';
		let line = `- field '${field}' (${kind}): ${message}`;
		if (v?.suggestion) line += ` Suggestion: ${v.suggestion}`;
		lines.push(line);
	}
	return lines.join('\n');
}

/** Ready-to-send prompt for the next AI Agent / LLM node in a repair loop. */
export function buildRepairPrompt(params: {
	repairInstructions: string;
	previousOutputRaw: string;
	originalPrompt?: string;
}): string {
	const sections: string[] = [];
	if (params.originalPrompt && params.originalPrompt.trim()) {
		sections.push(`Original task:\n${params.originalPrompt.trim()}`);
	}
	sections.push(`Your previous response:\n${params.previousOutputRaw}`);
	sections.push(params.repairInstructions);
	return sections.join('\n\n');
}

/** Normalizes an HTTP client's response body (object, JSON string, or empty) into a plain object. */
export function asResponseJson(body: unknown): Record<string, unknown> {
	if (body && typeof body === 'object' && !Array.isArray(body)) {
		return body as Record<string, unknown>;
	}
	if (typeof body === 'string' && body) {
		try {
			const parsed = JSON.parse(body);
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				return parsed as Record<string, unknown>;
			}
			return { detail: body };
		} catch {
			return { detail: body };
		}
	}
	return {};
}

export function errorMessage(body: Record<string, unknown> | undefined, status: number): string {
	if (body && typeof body.detail === 'string' && body.detail) return body.detail;
	if (body && typeof body.error === 'string' && body.error) return body.error;
	return `AISchemaGate returned HTTP ${status}.`;
}

export interface ApiErrorInfo {
	code: 'InvalidApiKey' | 'RateLimited' | 'NoStableVersion' | 'ContractGateError';
	message: string;
}

/** Classifies a gateway response status. Returns null for the "check result" statuses (200/207/422). */
export function classifyStatus(
	status: number,
	body: Record<string, unknown> | undefined,
): ApiErrorInfo | null {
	if (status === 401 || status === 403) {
		return {
			code: 'InvalidApiKey',
			message:
				'AISchemaGate rejected this API key. Create a key at https://app.datacontractgate.com/account and reconnect.',
		};
	}
	if (status === 429) {
		return {
			code: 'RateLimited',
			message: 'AISchemaGate rate limit hit. Retry this request later.',
		};
	}
	if (status === 409) {
		return {
			code: 'NoStableVersion',
			message:
				'This contract has no stable version yet. Deploy a version to stable, or set Contract Version to a draft version number.',
		};
	}
	if (status !== 200 && status !== 207 && status !== 422) {
		return { code: 'ContractGateError', message: errorMessage(body, status) };
	}
	return null;
}

export function normalizeBaseUrl(raw: string | undefined | null): string {
	const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
	return trimmed || DEFAULT_BASE_URL;
}

export interface ValidateOutputResult {
	passed: boolean;
	contract_id: string;
	contract_version: string | null;
	violation_count: number;
	violations: Violation[];
	violations_summary: string;
	repair_instructions: string;
	payload: unknown;
	ai_output_parsed: Record<string, unknown> | null;
	disposition: string;
	dry_run: boolean;
	quarantined: number;
}

/** Shapes a result for AI output that never reached the gateway (not one JSON object). */
export function invalidOutputResult(params: {
	contractId: string;
	disposition: string;
	dryRun: boolean;
	reason: string;
}): ValidateOutputResult {
	return {
		passed: false,
		contract_id: params.contractId,
		contract_version: null,
		violation_count: 1,
		violations: [],
		violations_summary: params.reason,
		repair_instructions: NOT_ONE_OBJECT_REPAIR,
		payload: null,
		ai_output_parsed: null,
		disposition: params.disposition,
		dry_run: params.dryRun,
		quarantined: 0,
	};
}

/** Shapes the POST /egress/{contractId} response body into the node's output fields. */
export function shapeValidateOutputResult(params: {
	body: Record<string, unknown>;
	contractId: string;
	disposition: string;
	parsedAiOutput: Record<string, unknown>;
}): ValidateOutputResult {
	const { body, contractId, disposition, parsedAiOutput } = params;
	const outcomes = Array.isArray(body.outcomes) ? body.outcomes : [];
	const outcome = (outcomes[0] ?? {}) as Record<string, unknown>;
	const passed = outcome.passed === true;
	const violations = Array.isArray(outcome.violations) ? (outcome.violations as Violation[]) : [];
	const resolvedDryRun = body.dry_run === true;
	const payloadArr = Array.isArray(body.payload) ? body.payload : [];

	return {
		passed,
		contract_id: contractId,
		contract_version: typeof body.resolved_version === 'string' ? body.resolved_version : null,
		violation_count: violations.length,
		violations,
		violations_summary: summarize(violations),
		repair_instructions: passed ? '' : buildRepairInstructions(violations),
		payload: passed && payloadArr.length > 0 ? payloadArr[0] : null,
		ai_output_parsed: parsedAiOutput,
		disposition: typeof body.disposition === 'string' ? body.disposition : disposition,
		dry_run: resolvedDryRun,
		quarantined: resolvedDryRun ? 0 : typeof body.quarantined === 'number' ? body.quarantined : 0,
	};
}

export interface ValidateAndRepairResult extends ValidateOutputResult {
	should_retry: boolean;
	attempt_number: number;
	next_attempt_number: number;
	max_repair_attempts: number;
	retries_remaining: number;
	repair_prompt: string;
}

/** Adds repair-loop control fields on top of a shaped Validate Output result. */
export function withRepairLoopFields(params: {
	result: ValidateOutputResult;
	attemptNumber: number;
	maxRepairAttempts: number;
	previousOutputRaw: string;
	originalPrompt?: string;
}): ValidateAndRepairResult {
	const { result, attemptNumber, maxRepairAttempts, previousOutputRaw, originalPrompt } = params;
	const shouldRetry = !result.passed && attemptNumber <= maxRepairAttempts;
	const repairPrompt = result.passed
		? ''
		: buildRepairPrompt({
				repairInstructions: result.repair_instructions,
				previousOutputRaw,
				originalPrompt,
			});

	return {
		...result,
		should_retry: shouldRetry,
		attempt_number: attemptNumber,
		next_attempt_number: attemptNumber + 1,
		max_repair_attempts: maxRepairAttempts,
		retries_remaining: Math.max(maxRepairAttempts - attemptNumber, 0),
		repair_prompt: repairPrompt,
	};
}

export interface ValidateRecordResult {
	passed: boolean;
	contract_id: string;
	contract_version: string | null;
	quarantine_id: string | null;
	violation_count: number;
	violations: Violation[];
	violations_summary: string;
	payload: unknown;
	dry_run: boolean;
}

/** Shapes the POST /v1/ingest/{contractId} response body into the node's output fields. */
export function shapeValidateRecordResult(params: {
	body: Record<string, unknown>;
	contractId: string;
	record: Record<string, unknown>;
}): ValidateRecordResult {
	const { body, contractId, record } = params;
	const results = Array.isArray(body.results) ? body.results : [];
	const result = (results[0] ?? {}) as Record<string, unknown>;
	const passed = result.passed === true;
	const violations = Array.isArray(result.violations) ? (result.violations as Violation[]) : [];

	return {
		passed,
		contract_id: contractId,
		contract_version:
			typeof result.contract_version === 'string'
				? result.contract_version
				: typeof body.resolved_version === 'string'
					? body.resolved_version
					: null,
		quarantine_id: typeof result.quarantine_id === 'string' ? result.quarantine_id : null,
		violation_count: violations.length,
		violations,
		violations_summary: summarize(violations),
		payload: passed ? (result.transformed_event ?? record) : null,
		dry_run: body.dry_run === true,
	};
}
