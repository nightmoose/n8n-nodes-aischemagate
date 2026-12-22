import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { AiSchemaGate } from '../nodes/AiSchemaGate/AiSchemaGate.node';
import { buildRepairInstructions, buildRepairPrompt, type Violation } from '../nodes/AiSchemaGate/helpers';

interface MockResponse {
	statusCode: number;
	body: unknown;
}

interface MockOptions {
	params: Array<Record<string, unknown>>;
	credentials?: Record<string, unknown>;
	responses?: MockResponse[];
	continueOnFail?: boolean;
}

interface RecordedCall {
	method?: string;
	url?: string;
	qs?: Record<string, unknown>;
	headers?: Record<string, unknown>;
	body?: unknown;
}

function createContext(opts: MockOptions) {
	const responses = [...(opts.responses ?? [])];
	const calls: RecordedCall[] = [];

	const ctx = {
		getInputData: () => opts.params.map(() => ({ json: {} })),
		getNodeParameter: (name: string, i: number, fallback?: unknown) => {
			const value = opts.params[i]?.[name];
			return value === undefined ? fallback : value;
		},
		getCredentials: async () => opts.credentials ?? { apiKey: 'cg_live_test', baseUrl: '' },
		continueOnFail: () => Boolean(opts.continueOnFail),
		getNode: () => ({ name: 'AISchemaGate', type: 'n8n-nodes-aischemagate.aiSchemaGate' }),
		helpers: {
			httpRequestWithAuthentication: {
				call: async (_thisArg: unknown, _credType: string, options: RecordedCall) => {
					calls.push(options);
					const next = responses.shift();
					if (!next) throw new Error('Test setup error: no mock HTTP response queued');
					return { statusCode: next.statusCode, body: next.body, headers: {}, statusMessage: '' };
				},
			},
		},
	};

	return { ctx, calls };
}

async function run(opts: MockOptions) {
	const { ctx, calls } = createContext(opts);
	const node = new AiSchemaGate();
	const output = await node.execute.call(ctx as never);
	return { output, calls };
}

describe('Validate Output', () => {
	test('a passing output returns the payload', async () => {
		const { output } = await run({
			params: [
				{
					operation: 'validateOutput',
					contractId: 'refund-contract',
					aiOutput: { summary: 'Refund approved.', amount: 42.5 },
					options: { disposition: 'fail', dryRun: false, haltOnFailure: false },
				},
			],
			responses: [
				{
					statusCode: 200,
					body: {
						outcomes: [{ passed: true, violations: [] }],
						payload: [{ summary: 'Refund approved.', amount: 42.5 }],
						resolved_version: '1.0.0',
						dry_run: false,
						disposition: 'fail',
						quarantined: 0,
					},
				},
			],
		});

		const json = output[0][0].json as Record<string, unknown>;
		assert.equal(json.passed, true);
		assert.deepEqual(json.payload, { summary: 'Refund approved.', amount: 42.5 });
		assert.equal(json.contract_version, '1.0.0');
	});

	test('a failing output has violations and a null payload', async () => {
		const violations: Violation[] = [{ field: 'amount', kind: 'range', message: 'must be positive' }];
		const { output } = await run({
			params: [
				{
					operation: 'validateOutput',
					contractId: 'refund-contract',
					aiOutput: { summary: 'ok', amount: -5 },
					options: { disposition: 'fail', dryRun: false, haltOnFailure: false },
				},
			],
			responses: [
				{
					statusCode: 207,
					body: { outcomes: [{ passed: false, violations }], payload: [], dry_run: false, quarantined: 1 },
				},
			],
		});

		const json = output[0][0].json as Record<string, unknown>;
		assert.equal(json.passed, false);
		assert.equal(json.violation_count, 1);
		assert.equal(json.payload, null);
		assert.equal(json.repair_instructions, buildRepairInstructions(violations));
	});

	test('haltOnFailure throws when the output fails and continueOnFail is off', async () => {
		await assert.rejects(
			run({
				params: [
					{
						operation: 'validateOutput',
						contractId: 'refund-contract',
						aiOutput: { amount: -5 },
						options: { disposition: 'fail', dryRun: false, haltOnFailure: true },
					},
				],
				responses: [
					{
						statusCode: 200,
						body: { outcomes: [{ passed: false, violations: [{ field: 'amount', message: 'bad' }] }] },
					},
				],
			}),
			/rejected by the contract/,
		);
	});

	test('continueOnFail captures the halt error instead of throwing', async () => {
		const { output } = await run({
			params: [
				{
					operation: 'validateOutput',
					contractId: 'refund-contract',
					aiOutput: { amount: -5 },
					options: { disposition: 'fail', dryRun: false, haltOnFailure: true },
				},
			],
			responses: [
				{
					statusCode: 200,
					body: { outcomes: [{ passed: false, violations: [{ field: 'amount', message: 'bad' }] }] },
				},
			],
			continueOnFail: true,
		});

		const json = output[0][0].json as Record<string, unknown>;
		assert.match(json.error as string, /rejected by the contract/);
	});

	test('AI output that is not one JSON object fails before reaching the gateway', async () => {
		const { output, calls } = await run({
			params: [
				{
					operation: 'validateOutput',
					contractId: 'refund-contract',
					aiOutput: 'not json at all, just prose',
					options: { disposition: 'fail', dryRun: false, haltOnFailure: false },
				},
			],
			responses: [],
		});

		assert.equal(calls.length, 0);
		const json = output[0][0].json as Record<string, unknown>;
		assert.equal(json.passed, false);
		assert.equal(json.payload, null);
		assert.match(json.violations_summary as string, /not valid JSON/);
	});
});

describe('Validate + Auto-Repair', () => {
	test('a pass sets should_retry to false', async () => {
		const { output } = await run({
			params: [
				{
					operation: 'validateAndRepair',
					contractId: 'c1',
					aiOutput: { a: 1 },
					options: { disposition: 'fail', dryRun: false, attemptNumber: 1, maxRepairAttempts: 2 },
				},
			],
			responses: [{ statusCode: 200, body: { outcomes: [{ passed: true, violations: [] }], payload: [{ a: 1 }] } }],
		});
		const json = output[0][0].json as Record<string, unknown>;
		assert.equal(json.passed, true);
		assert.equal(json.should_retry, false);
		assert.equal(json.repair_prompt, '');
	});

	test('a failure within budget retries with an exact repair prompt', async () => {
		const violations: Violation[] = [{ field: 'amount', kind: 'range', message: 'must be positive' }];
		const { output } = await run({
			params: [
				{
					operation: 'validateAndRepair',
					contractId: 'c1',
					aiOutput: '{"amount":-1}',
					options: {
						disposition: 'fail',
						dryRun: false,
						attemptNumber: 1,
						maxRepairAttempts: 2,
						originalPrompt: 'Extract the refund amount.',
					},
				},
			],
			responses: [{ statusCode: 200, body: { outcomes: [{ passed: false, violations }] } }],
		});

		const json = output[0][0].json as Record<string, unknown>;
		const expectedInstructions = buildRepairInstructions(violations);
		assert.equal(json.should_retry, true);
		assert.equal(json.attempt_number, 1);
		assert.equal(json.next_attempt_number, 2);
		assert.equal(json.retries_remaining, 1);
		assert.equal(json.repair_instructions, expectedInstructions);
		assert.equal(
			json.repair_prompt,
			buildRepairPrompt({
				repairInstructions: expectedInstructions,
				previousOutputRaw: '{"amount":-1}',
				originalPrompt: 'Extract the refund amount.',
			}),
		);
	});

	test('a failure at max attempts stops retrying', async () => {
		const violations: Violation[] = [{ field: 'amount', message: 'must be positive' }];
		const { output } = await run({
			params: [
				{
					operation: 'validateAndRepair',
					contractId: 'c1',
					aiOutput: { amount: -1 },
					options: { disposition: 'fail', dryRun: false, attemptNumber: 3, maxRepairAttempts: 2 },
				},
			],
			responses: [{ statusCode: 200, body: { outcomes: [{ passed: false, violations }] } }],
		});

		const json = output[0][0].json as Record<string, unknown>;
		assert.equal(json.should_retry, false);
		assert.equal(json.retries_remaining, 0);
	});
});

describe('Validate Record', () => {
	test('a passing record returns the transformed payload', async () => {
		const { output, calls } = await run({
			params: [
				{
					operation: 'validateRecord',
					contractId: 'leads',
					record: { email: 'ada@example.com', status: 'new' },
					options: { dryRun: false, haltOnFailure: false },
				},
			],
			responses: [
				{
					statusCode: 200,
					body: { results: [{ passed: true, transformed_event: { email: 'ada@example.com', status: 'new' } }] },
				},
			],
		});
		const json = output[0][0].json as Record<string, unknown>;
		assert.equal(json.passed, true);
		assert.deepEqual(json.payload, { email: 'ada@example.com', status: 'new' });
		assert.equal(calls[0].url, 'https://api.datacontractgate.com/v1/ingest/leads');
	});

	test('a failing record reports a quarantine id and a null payload', async () => {
		const { output } = await run({
			params: [
				{
					operation: 'validateRecord',
					contractId: 'leads',
					record: { email: 'not-an-email' },
					options: { dryRun: false, haltOnFailure: false },
				},
			],
			responses: [
				{
					statusCode: 207,
					body: {
						results: [
							{ passed: false, quarantine_id: 'q-1', violations: [{ field: 'email', message: 'invalid' }] },
						],
					},
				},
			],
		});
		const json = output[0][0].json as Record<string, unknown>;
		assert.equal(json.passed, false);
		assert.equal(json.quarantine_id, 'q-1');
		assert.equal(json.payload, null);
	});

	test('sends Idempotency-Key and X-Contract-Version headers when provided', async () => {
		const { calls } = await run({
			params: [
				{
					operation: 'validateRecord',
					contractId: 'leads',
					record: { email: 'ada@example.com' },
					options: {
						contractVersion: '2.0.0',
						dryRun: false,
						haltOnFailure: false,
						idempotencyKey: 'order-42',
					},
				},
			],
			responses: [{ statusCode: 200, body: { results: [{ passed: true }] } }],
		});
		assert.equal(calls[0].headers?.['X-Contract-Version'], '2.0.0');
		assert.equal(calls[0].headers?.['Idempotency-Key'], 'order-42');
	});

	test('dry_run is forwarded as a query parameter and reflected in the output', async () => {
		const { output, calls } = await run({
			params: [
				{
					operation: 'validateRecord',
					contractId: 'leads',
					record: { email: 'ada@example.com' },
					options: { dryRun: true, haltOnFailure: false },
				},
			],
			responses: [{ statusCode: 200, body: { results: [{ passed: true }], dry_run: true } }],
		});
		assert.equal(calls[0].qs?.dry_run, 'true');
		const json = output[0][0].json as Record<string, unknown>;
		assert.equal(json.dry_run, true);
	});

	test('haltOnFailure throws with the quarantine id when the record fails', async () => {
		await assert.rejects(
			run({
				params: [
					{
						operation: 'validateRecord',
						contractId: 'leads',
						record: { email: 'bad' },
						options: { dryRun: false, haltOnFailure: true },
					},
				],
				responses: [{ statusCode: 200, body: { results: [{ passed: false, quarantine_id: 'q-9' }] } }],
			}),
			/Quarantined as q-9/,
		);
	});
});

describe('Gateway error status handling', () => {
	const scenarios: Array<{ status: number; match: RegExp }> = [
		{ status: 401, match: /API key/ },
		{ status: 403, match: /API key/ },
		{ status: 409, match: /stable version/ },
		{ status: 429, match: /rate limit/i },
		{ status: 500, match: /HTTP 500/ },
	];

	for (const { status, match } of scenarios) {
		test(`a ${status} response surfaces as a node error`, async () => {
			await assert.rejects(
				run({
					params: [
						{
							operation: 'validateOutput',
							contractId: 'c1',
							aiOutput: { a: 1 },
							options: { disposition: 'fail', dryRun: false, haltOnFailure: false },
						},
					],
					responses: [{ statusCode: status, body: {} }],
				}),
				match,
			);
		});
	}
});
