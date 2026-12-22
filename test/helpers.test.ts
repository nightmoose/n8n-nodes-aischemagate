import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
	asResponseJson,
	buildRepairInstructions,
	buildRepairPrompt,
	classifyStatus,
	errorMessage,
	invalidOutputResult,
	normalizeBaseUrl,
	parseAiOutput,
	parseRecord,
	shapeValidateOutputResult,
	shapeValidateRecordResult,
	summarize,
	withRepairLoopFields,
	type Violation,
} from '../nodes/AiSchemaGate/helpers';

describe('parseAiOutput', () => {
	test('accepts an already-parsed object', () => {
		const { parsed, error } = parseAiOutput({ summary: 'ok', amount: 1 });
		assert.equal(error, null);
		assert.deepEqual(parsed, { summary: 'ok', amount: 1 });
	});

	test('parses a plain JSON string', () => {
		const { parsed, error } = parseAiOutput('{"summary":"ok","amount":2}');
		assert.equal(error, null);
		assert.deepEqual(parsed, { summary: 'ok', amount: 2 });
	});

	test('strips a ```json fenced block', () => {
		const text = '```json\n{"summary":"ok"}\n```';
		const { parsed, error } = parseAiOutput(text);
		assert.equal(error, null);
		assert.deepEqual(parsed, { summary: 'ok' });
	});

	test('strips a bare ``` fenced block (no json tag)', () => {
		const text = '```\n{"summary":"ok"}\n```';
		const { parsed, error } = parseAiOutput(text);
		assert.equal(error, null);
		assert.deepEqual(parsed, { summary: 'ok' });
	});

	test('extracts a JSON object embedded in surrounding prose', () => {
		const text = 'Sure, here is the result:\n{"summary":"ok","amount":3}\nLet me know if you need more.';
		const { parsed, error } = parseAiOutput(text);
		assert.equal(error, null);
		assert.deepEqual(parsed, { summary: 'ok', amount: 3 });
	});

	test('extracts a fenced block embedded in surrounding prose', () => {
		const text = 'Here you go:\n```json\n{"summary":"ok","amount":4}\n```\nHope that helps!';
		const { parsed, error } = parseAiOutput(text);
		assert.equal(error, null);
		assert.deepEqual(parsed, { summary: 'ok', amount: 4 });
	});

	test('rejects invalid, non-JSON text', () => {
		const { parsed, error } = parseAiOutput('The answer is definitely maybe.');
		assert.equal(parsed, null);
		assert.match(error ?? '', /not valid JSON/);
	});

	test('rejects a JSON array', () => {
		const { parsed, error } = parseAiOutput([{ a: 1 }]);
		assert.equal(parsed, null);
		assert.match(error ?? '', /JSON array/);
	});

	test('rejects a JSON array given as a string', () => {
		const { parsed, error } = parseAiOutput('[1,2,3]');
		assert.equal(parsed, null);
		assert.match(error ?? '', /JSON array/);
	});

	test('rejects empty input', () => {
		const { parsed, error } = parseAiOutput('   ');
		assert.equal(parsed, null);
		assert.match(error ?? '', /empty/);
	});

	test('truncates long error previews to 40 characters', () => {
		const text = 'x'.repeat(100);
		const { error } = parseAiOutput(text);
		assert.ok(error);
		assert.ok(error.includes('x'.repeat(40)));
		assert.ok(!error.includes('x'.repeat(41)));
	});
});

describe('parseRecord', () => {
	test('accepts an already-parsed object', () => {
		const { parsed, error } = parseRecord({ email: 'a@example.com' });
		assert.equal(error, null);
		assert.deepEqual(parsed, { email: 'a@example.com' });
	});

	test('parses a plain JSON string', () => {
		const { parsed, error } = parseRecord('{"email":"a@example.com"}');
		assert.equal(error, null);
		assert.deepEqual(parsed, { email: 'a@example.com' });
	});

	test('does not strip markdown fences (records are not LLM prose)', () => {
		const { parsed, error } = parseRecord('```json\n{"a":1}\n```');
		assert.equal(parsed, null);
		assert.match(error ?? '', /not valid JSON/);
	});

	test('rejects an array', () => {
		const { parsed, error } = parseRecord([1, 2]);
		assert.equal(parsed, null);
		assert.match(error ?? '', /array/);
	});

	test('rejects empty input', () => {
		const { parsed, error } = parseRecord('');
		assert.equal(parsed, null);
		assert.match(error ?? '', /empty/);
	});
});

describe('summarize', () => {
	test('returns an empty string for no violations', () => {
		assert.equal(summarize([]), '');
	});

	test('folds the suggestion into the message', () => {
		const violations: Violation[] = [
			{ field: 'amount', message: 'must be positive', suggestion: 'use 42.5 instead' },
		];
		assert.equal(summarize(violations), 'amount: must be positive (use 42.5 instead)');
	});

	test('joins multiple violations with newlines', () => {
		const violations: Violation[] = [
			{ field: 'a', message: 'bad a' },
			{ rule: 'b-rule', kind: 'missing' },
		];
		assert.equal(summarize(violations), 'a: bad a\nb-rule: missing');
	});
});

describe('buildRepairInstructions', () => {
	test('formats one line per violation with field, kind and suggestion', () => {
		const violations: Violation[] = [
			{ field: 'amount', kind: 'range', message: 'must be positive', suggestion: 'use 42.5' },
			{ field: 'summary', kind: 'type', message: 'must be a string' },
		];
		const result = buildRepairInstructions(violations);
		const lines = result.split('\n');
		assert.equal(
			lines[0],
			'The previous JSON failed semantic contract validation. Fix every violation and return ONLY the corrected JSON object. No prose and no markdown fence.',
		);
		assert.equal(lines[1], "- field 'amount' (range): must be positive Suggestion: use 42.5");
		assert.equal(lines[2], "- field 'summary' (type): must be a string");
	});
});

describe('buildRepairPrompt', () => {
	test('includes the original prompt when provided', () => {
		const prompt = buildRepairPrompt({
			repairInstructions: 'Fix it.',
			previousOutputRaw: '{"a":1}',
			originalPrompt: 'Summarize the ticket.',
		});
		assert.equal(
			prompt,
			'Original task:\nSummarize the ticket.\n\nYour previous response:\n{"a":1}\n\nFix it.',
		);
	});

	test('omits the original task section when not provided', () => {
		const prompt = buildRepairPrompt({ repairInstructions: 'Fix it.', previousOutputRaw: '{"a":1}' });
		assert.equal(prompt, 'Your previous response:\n{"a":1}\n\nFix it.');
	});
});

describe('classifyStatus', () => {
	test('treats 200, 207 and 422 as check results (no error)', () => {
		assert.equal(classifyStatus(200, {}), null);
		assert.equal(classifyStatus(207, {}), null);
		assert.equal(classifyStatus(422, {}), null);
	});

	test('401 and 403 report an invalid API key', () => {
		for (const status of [401, 403]) {
			const info = classifyStatus(status, {});
			assert.equal(info?.code, 'InvalidApiKey');
			assert.match(info?.message ?? '', /API key/);
		}
	});

	test('409 reports no stable contract version', () => {
		const info = classifyStatus(409, {});
		assert.equal(info?.code, 'NoStableVersion');
		assert.match(info?.message ?? '', /stable version/);
	});

	test('429 reports rate limiting', () => {
		const info = classifyStatus(429, {});
		assert.equal(info?.code, 'RateLimited');
		assert.match(info?.message ?? '', /rate limit/i);
	});

	test('500 reports a generic gateway error using the body detail', () => {
		const info = classifyStatus(500, { detail: 'internal boom' });
		assert.equal(info?.code, 'ContractGateError');
		assert.equal(info?.message, 'internal boom');
	});

	test('500 falls back to a status-based message with no body', () => {
		const info = classifyStatus(500, undefined);
		assert.equal(info?.message, 'AISchemaGate returned HTTP 500.');
	});
});

describe('errorMessage', () => {
	test('prefers detail, then error, then a status fallback', () => {
		assert.equal(errorMessage({ detail: 'd' }, 500), 'd');
		assert.equal(errorMessage({ error: 'e' }, 500), 'e');
		assert.equal(errorMessage({}, 503), 'AISchemaGate returned HTTP 503.');
		assert.equal(errorMessage(undefined, 503), 'AISchemaGate returned HTTP 503.');
	});
});

describe('asResponseJson', () => {
	test('passes through a plain object', () => {
		assert.deepEqual(asResponseJson({ a: 1 }), { a: 1 });
	});

	test('parses a JSON string body', () => {
		assert.deepEqual(asResponseJson('{"a":1}'), { a: 1 });
	});

	test('wraps a non-JSON string body as detail', () => {
		assert.deepEqual(asResponseJson('oops'), { detail: 'oops' });
	});

	test('returns an empty object for arrays or empty bodies', () => {
		assert.deepEqual(asResponseJson([1, 2]), {});
		assert.deepEqual(asResponseJson(undefined), {});
		assert.deepEqual(asResponseJson(''), {});
	});
});

describe('normalizeBaseUrl', () => {
	test('trims trailing slashes', () => {
		assert.equal(normalizeBaseUrl('https://api.datacontractgate.com/'), 'https://api.datacontractgate.com');
		assert.equal(normalizeBaseUrl('https://api.datacontractgate.com///'), 'https://api.datacontractgate.com');
	});

	test('falls back to the default when empty', () => {
		assert.equal(normalizeBaseUrl(''), 'https://api.datacontractgate.com');
		assert.equal(normalizeBaseUrl(undefined), 'https://api.datacontractgate.com');
		assert.equal(normalizeBaseUrl(null), 'https://api.datacontractgate.com');
	});
});

describe('shapeValidateOutputResult', () => {
	test('shapes a passing outcome with its payload', () => {
		const body = {
			outcomes: [{ passed: true, violations: [] }],
			payload: [{ summary: 'ok' }],
			resolved_version: '1.0.0',
			dry_run: false,
			disposition: 'fail',
			quarantined: 0,
		};
		const result = shapeValidateOutputResult({
			body,
			contractId: 'c1',
			disposition: 'fail',
			parsedAiOutput: { summary: 'ok' },
		});
		assert.equal(result.passed, true);
		assert.equal(result.violation_count, 0);
		assert.equal(result.repair_instructions, '');
		assert.deepEqual(result.payload, { summary: 'ok' });
		assert.equal(result.contract_version, '1.0.0');
	});

	test('shapes a failing outcome with violations and payload null', () => {
		const violations: Violation[] = [{ field: 'amount', kind: 'range', message: 'must be positive' }];
		const body = {
			outcomes: [{ passed: false, violations }],
			payload: [{ summary: 'ok' }],
			dry_run: false,
			disposition: 'block',
			quarantined: 1,
		};
		const result = shapeValidateOutputResult({
			body,
			contractId: 'c1',
			disposition: 'block',
			parsedAiOutput: { summary: 'bad' },
		});
		assert.equal(result.passed, false);
		assert.equal(result.violation_count, 1);
		assert.equal(result.violations_summary, 'amount: must be positive');
		assert.equal(result.repair_instructions, buildRepairInstructions(violations));
		// Null on failure regardless of disposition, so a later node cannot ship the rejected output.
		assert.equal(result.payload, null);
		assert.equal(result.quarantined, 1);
	});
});

describe('invalidOutputResult', () => {
	test('shapes AI output that never reached the gateway', () => {
		const result = invalidOutputResult({
			contractId: 'c1',
			disposition: 'fail',
			dryRun: false,
			reason: 'AI output is empty.',
		});
		assert.equal(result.passed, false);
		assert.equal(result.violation_count, 1);
		assert.equal(result.violations_summary, 'AI output is empty.');
		assert.equal(result.payload, null);
		assert.equal(result.ai_output_parsed, null);
	});
});

describe('withRepairLoopFields', () => {
	const passingResult = shapeValidateOutputResult({
		body: { outcomes: [{ passed: true, violations: [] }], payload: [{ a: 1 }], dry_run: false },
		contractId: 'c1',
		disposition: 'fail',
		parsedAiOutput: { a: 1 },
	});

	test('a pass never retries', () => {
		const shaped = withRepairLoopFields({
			result: passingResult,
			attemptNumber: 1,
			maxRepairAttempts: 2,
			previousOutputRaw: '{"a":1}',
		});
		assert.equal(shaped.should_retry, false);
		assert.equal(shaped.repair_prompt, '');
		assert.equal(shaped.next_attempt_number, 2);
		assert.equal(shaped.retries_remaining, 1);
	});

	test('a failure within budget asks for a retry with an exact repair prompt', () => {
		const violations: Violation[] = [{ field: 'amount', kind: 'range', message: 'must be positive' }];
		const failingResult = shapeValidateOutputResult({
			body: { outcomes: [{ passed: false, violations }], dry_run: false },
			contractId: 'c1',
			disposition: 'fail',
			parsedAiOutput: { amount: -1 },
		});
		const shaped = withRepairLoopFields({
			result: failingResult,
			attemptNumber: 1,
			maxRepairAttempts: 2,
			previousOutputRaw: '{"amount":-1}',
			originalPrompt: 'Extract the refund amount.',
		});
		assert.equal(shaped.should_retry, true);
		assert.equal(shaped.attempt_number, 1);
		assert.equal(shaped.next_attempt_number, 2);
		assert.equal(shaped.max_repair_attempts, 2);
		assert.equal(shaped.retries_remaining, 1);
		assert.equal(shaped.repair_instructions, buildRepairInstructions(violations));
		assert.equal(
			shaped.repair_prompt,
			buildRepairPrompt({
				repairInstructions: buildRepairInstructions(violations),
				previousOutputRaw: '{"amount":-1}',
				originalPrompt: 'Extract the refund amount.',
			}),
		);
	});

	test('a failure at max attempts stops retrying', () => {
		const violations: Violation[] = [{ field: 'amount', message: 'must be positive' }];
		const failingResult = shapeValidateOutputResult({
			body: { outcomes: [{ passed: false, violations }], dry_run: false },
			contractId: 'c1',
			disposition: 'fail',
			parsedAiOutput: { amount: -1 },
		});
		const shaped = withRepairLoopFields({
			result: failingResult,
			attemptNumber: 3,
			maxRepairAttempts: 2,
			previousOutputRaw: '{"amount":-1}',
		});
		assert.equal(shaped.should_retry, false);
		assert.equal(shaped.retries_remaining, 0);
	});
});

describe('shapeValidateRecordResult', () => {
	test('shapes a passing record using the transformed event', () => {
		const body = {
			results: [{ passed: true, transformed_event: { email: 'a@example.com', status: 'new' } }],
			dry_run: false,
		};
		const result = shapeValidateRecordResult({
			body,
			contractId: 'c1',
			record: { email: 'a@example.com' },
		});
		assert.equal(result.passed, true);
		assert.deepEqual(result.payload, { email: 'a@example.com', status: 'new' });
		assert.equal(result.quarantine_id, null);
	});

	test('shapes a failing record with a quarantine id and a null payload', () => {
		const violations: Violation[] = [{ field: 'email', message: 'must be a valid email' }];
		const body = {
			results: [{ passed: false, violations, quarantine_id: 'q-123', contract_version: '2.0.0' }],
			dry_run: false,
		};
		const result = shapeValidateRecordResult({
			body,
			contractId: 'c1',
			record: { email: 'not-an-email' },
		});
		assert.equal(result.passed, false);
		assert.equal(result.quarantine_id, 'q-123');
		assert.equal(result.contract_version, '2.0.0');
		assert.equal(result.payload, null);
		assert.equal(result.violations_summary, 'email: must be a valid email');
	});

	test('falls back to the original record when there is no transformed event', () => {
		const body = { results: [{ passed: true }], dry_run: true };
		const result = shapeValidateRecordResult({ body, contractId: 'c1', record: { a: 1 } });
		assert.deepEqual(result.payload, { a: 1 });
		assert.equal(result.dry_run, true);
	});
});
