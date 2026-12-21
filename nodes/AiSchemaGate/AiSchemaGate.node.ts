import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
	IN8nHttpFullResponse,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import {
	asResponseJson,
	invalidOutputResult,
	normalizeBaseUrl,
	parseAiOutput,
	parseRecord,
	shapeValidateOutputResult,
	shapeValidateRecordResult,
	withRepairLoopFields,
	classifyStatus,
	type ValidateOutputResult,
} from './helpers';

const CREDENTIALS_TYPE = 'aiSchemaGateApi';

interface ValidateOutputOptions {
	disposition?: string;
	contractVersion?: string;
	dryRun?: boolean;
	haltOnFailure?: boolean;
}

interface RepairOptions {
	disposition?: string;
	contractVersion?: string;
	dryRun?: boolean;
	attemptNumber?: number;
	maxRepairAttempts?: number;
	originalPrompt?: string;
}

interface RecordOptions {
	contractVersion?: string;
	dryRun?: boolean;
	haltOnFailure?: boolean;
	idempotencyKey?: string;
}

async function callGateway(
	ctx: IExecuteFunctions,
	options: IHttpRequestOptions,
): Promise<Record<string, unknown>> {
	const response = (await ctx.helpers.httpRequestWithAuthentication.call(
		ctx,
		CREDENTIALS_TYPE,
		{ ...options, returnFullResponse: true, ignoreHttpStatusErrors: true },
	)) as IN8nHttpFullResponse;

	const body = asResponseJson(response.body);
	const apiError = classifyStatus(response.statusCode, body);
	if (apiError) {
		throw new NodeOperationError(ctx.getNode(), apiError.message, { type: apiError.code });
	}
	return body;
}

async function resolveBaseUrl(ctx: IExecuteFunctions): Promise<string> {
	const credentials = await ctx.getCredentials(CREDENTIALS_TYPE);
	return normalizeBaseUrl(credentials.baseUrl as string);
}

async function validateAgainstEgress(
	ctx: IExecuteFunctions,
	params: {
		contractId: string;
		disposition: string;
		dryRun: boolean;
		contractVersion: string;
		aiOutputRaw: unknown;
	},
): Promise<ValidateOutputResult> {
	const { contractId, disposition, dryRun, contractVersion, aiOutputRaw } = params;
	const { parsed, error } = parseAiOutput(aiOutputRaw);

	if (error || !parsed) {
		return invalidOutputResult({ contractId, disposition, dryRun, reason: error ?? 'AI output must be one JSON object.' });
	}

	const baseUrl = await resolveBaseUrl(ctx);
	const headers: IDataObject = {};
	if (contractVersion) headers['X-Contract-Version'] = contractVersion;
	const qs: IDataObject = { disposition };
	if (dryRun) qs.dry_run = 'true';

	const body = await callGateway(ctx, {
		method: 'POST',
		url: `${baseUrl}/egress/${encodeURIComponent(contractId)}`,
		qs,
		headers,
		body: parsed,
		json: true,
	});

	return shapeValidateOutputResult({ body, contractId, disposition, parsedAiOutput: parsed });
}

async function executeValidateOutput(ctx: IExecuteFunctions, i: number): Promise<IDataObject> {
	const contractId = ctx.getNodeParameter('contractId', i) as string;
	const aiOutputRaw = ctx.getNodeParameter('aiOutput', i) as unknown;
	const options = ctx.getNodeParameter('options', i, {}) as ValidateOutputOptions;
	const disposition = options.disposition ?? 'fail';
	const contractVersion = (options.contractVersion ?? '').trim();
	const dryRun = options.dryRun ?? false;
	const haltOnFailure = options.haltOnFailure ?? false;

	const result = await validateAgainstEgress(ctx, {
		contractId,
		disposition,
		dryRun,
		contractVersion,
		aiOutputRaw,
	});

	if (!result.passed && haltOnFailure) {
		throw new NodeOperationError(
			ctx.getNode(),
			`AI output rejected by the contract. ${result.violations_summary || 'See the contract.'}`,
			{ itemIndex: i },
		);
	}

	return result as unknown as IDataObject;
}

async function executeValidateAndRepair(ctx: IExecuteFunctions, i: number): Promise<IDataObject> {
	const contractId = ctx.getNodeParameter('contractId', i) as string;
	const aiOutputRaw = ctx.getNodeParameter('aiOutput', i) as unknown;
	const options = ctx.getNodeParameter('options', i, {}) as RepairOptions;
	const disposition = options.disposition ?? 'fail';
	const contractVersion = (options.contractVersion ?? '').trim();
	const dryRun = options.dryRun ?? false;
	const attemptNumber = options.attemptNumber ?? 1;
	const maxRepairAttempts = options.maxRepairAttempts ?? 2;
	const originalPrompt = (options.originalPrompt ?? '').trim();

	const result = await validateAgainstEgress(ctx, {
		contractId,
		disposition,
		dryRun,
		contractVersion,
		aiOutputRaw,
	});

	const previousOutputRaw = typeof aiOutputRaw === 'string' ? aiOutputRaw : JSON.stringify(aiOutputRaw);

	const shaped = withRepairLoopFields({
		result,
		attemptNumber,
		maxRepairAttempts,
		previousOutputRaw,
		originalPrompt: originalPrompt || undefined,
	});

	return shaped as unknown as IDataObject;
}

async function executeValidateRecord(ctx: IExecuteFunctions, i: number): Promise<IDataObject> {
	const contractId = ctx.getNodeParameter('contractId', i) as string;
	const recordRaw = ctx.getNodeParameter('record', i) as unknown;
	const options = ctx.getNodeParameter('options', i, {}) as RecordOptions;
	const contractVersion = (options.contractVersion ?? '').trim();
	const dryRun = options.dryRun ?? false;
	const haltOnFailure = options.haltOnFailure ?? false;
	const idempotencyKey = (options.idempotencyKey ?? '').trim();

	const { parsed, error } = parseRecord(recordRaw);
	if (error || !parsed) {
		throw new NodeOperationError(ctx.getNode(), error ?? 'Record must be one JSON object.', {
			itemIndex: i,
		});
	}

	const baseUrl = await resolveBaseUrl(ctx);
	const headers: IDataObject = {};
	if (contractVersion) headers['X-Contract-Version'] = contractVersion;
	if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
	const qs: IDataObject = {};
	if (dryRun) qs.dry_run = 'true';

	const body = await callGateway(ctx, {
		method: 'POST',
		url: `${baseUrl}/v1/ingest/${encodeURIComponent(contractId)}`,
		qs,
		headers,
		body: parsed,
		json: true,
	});

	const result = shapeValidateRecordResult({ body, contractId, record: parsed });

	if (!result.passed && haltOnFailure) {
		const where = result.quarantine_id
			? `Quarantined as ${result.quarantine_id}.`
			: 'Dry run: nothing was quarantined.';
		throw new NodeOperationError(
			ctx.getNode(),
			`Contract rejected the record. ${where} ${result.violations_summary || 'See the contract.'}`,
			{ itemIndex: i },
		);
	}

	return result as unknown as IDataObject;
}

const dispositionOptions = [
	{ name: 'Fail', value: 'fail', description: 'Reject the call when the output or record fails', action: 'Fail on contract violation' },
	{ name: 'Block', value: 'block', description: 'Block the failing record but continue the batch', action: 'Block on contract violation' },
	{ name: 'Tag', value: 'tag', description: 'Tag the failing record but let it through', action: 'Tag on contract violation' },
];

export class AiSchemaGate implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'AISchemaGate',
		name: 'aiSchemaGate',
		icon: { light: 'file:aischemagate.svg', dark: 'file:aischemagate.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"]}}',
		description:
			'Validate and repair LLM JSON output and pipeline records against AISchemaGate and DataContractGate contracts',
		defaults: { name: 'AISchemaGate' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [{ name: CREDENTIALS_TYPE, required: true }],
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Validate Output',
						value: 'validateOutput',
						description: 'Check one LLM response against an AISchemaGate contract',
						action: 'Validate LLM output against a contract',
					},
					{
						name: 'Validate + Auto-Repair',
						value: 'validateAndRepair',
						description: 'Check LLM output and prepare a repair prompt for a retry loop',
						action: 'Validate LLM output and prepare a repair prompt',
					},
					{
						name: 'Validate Record',
						value: 'validateRecord',
						description: 'Check one pipeline record against a DataContractGate contract',
						action: 'Validate a record against a contract',
					},
				],
				default: 'validateOutput',
			},
			{
				displayName: 'Contract ID',
				name: 'contractId',
				type: 'string',
				required: true,
				default: '',
				description: 'The contract name or UUID this call has to satisfy',
				displayOptions: {
					show: { operation: ['validateOutput', 'validateAndRepair', 'validateRecord'] },
				},
			},
			{
				displayName: 'AI Output',
				name: 'aiOutput',
				type: 'string',
				typeOptions: { rows: 4 },
				required: true,
				default: '',
				description: 'The LLM step\'s raw output: one JSON object, as text, a JSON string, or markdown-fenced JSON. A fence (with or without a JSON tag) is stripped automatically, and one JSON object is extracted from surrounding prose if needed.',
				displayOptions: { show: { operation: ['validateOutput', 'validateAndRepair'] } },
			},
			{
				displayName: 'Record',
				name: 'record',
				type: 'string',
				typeOptions: { rows: 4 },
				required: true,
				default: '',
				description: 'One JSON object representing the record to validate, as text',
				displayOptions: { show: { operation: ['validateRecord'] } },
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { operation: ['validateOutput'] } },
				options: [
					{
						displayName: 'Contract Version',
						name: 'contractVersion',
						type: 'string',
						default: '',
						description: 'Leave blank to use the latest stable version',
					},
					{
						displayName: 'Dry Run',
						name: 'dryRun',
						type: 'boolean',
						default: false,
						description: 'Whether to check without writing an audit row, a quarantine row, or usage',
					},
					{
						displayName: 'Halt On Failure',
						name: 'haltOnFailure',
						type: 'boolean',
						default: false,
						description: 'Whether to stop the workflow when the output fails the contract',
					},
					{
						displayName: 'On Failure',
						name: 'disposition',
						type: 'options',
						options: dispositionOptions,
						default: 'fail',
						description: 'What the gateway does with a failing output',
					},
				],
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { operation: ['validateAndRepair'] } },
				options: [
					{
						displayName: 'Attempt Number',
						name: 'attemptNumber',
						type: 'number',
						typeOptions: { minValue: 1 },
						default: 1,
						description: 'Which repair attempt this call is, starting at 1',
					},
					{
						displayName: 'Contract Version',
						name: 'contractVersion',
						type: 'string',
						default: '',
						description: 'Leave blank to use the latest stable version',
					},
					{
						displayName: 'Dry Run',
						name: 'dryRun',
						type: 'boolean',
						default: false,
						description: 'Whether to check without writing an audit row, a quarantine row, or usage',
					},
					{
						displayName: 'Max Repair Attempts',
						name: 'maxRepairAttempts',
						type: 'number',
						typeOptions: { minValue: 0, maxValue: 10 },
						default: 2,
						description: 'How many repair attempts to allow before giving up',
					},
					{
						displayName: 'On Failure',
						name: 'disposition',
						type: 'options',
						options: dispositionOptions,
						default: 'fail',
						description: 'What the gateway does with a failing output',
					},
					{
						displayName: 'Original Prompt',
						name: 'originalPrompt',
						type: 'string',
						typeOptions: { rows: 4 },
						default: '',
						description: 'The prompt originally sent to the LLM, included as context in the repair prompt',
					},
				],
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: { show: { operation: ['validateRecord'] } },
				options: [
					{
						displayName: 'Contract Version',
						name: 'contractVersion',
						type: 'string',
						default: '',
						description: 'Leave blank to use the latest stable version',
					},
					{
						displayName: 'Dry Run',
						name: 'dryRun',
						type: 'boolean',
						default: false,
						description: 'Whether to check without writing an audit row, a quarantine row, or usage',
					},
					{
						displayName: 'Halt On Failure',
						name: 'haltOnFailure',
						type: 'boolean',
						default: false,
						description: 'Whether to stop the workflow when the record fails the contract',
					},
					{
						displayName: 'Idempotency Key',
						name: 'idempotencyKey',
						type: 'string',
						default: '',
						description: 'Optional stable ID so a retry does not quarantine the same record twice',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			const operation = this.getNodeParameter('operation', i) as string;
			try {
				let result: IDataObject;
				if (operation === 'validateOutput') {
					result = await executeValidateOutput(this, i);
				} else if (operation === 'validateAndRepair') {
					result = await executeValidateAndRepair(this, i);
				} else {
					result = await executeValidateRecord(this, i);
				}
				returnData.push({ json: result, pairedItem: { item: i } });
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({
						json: { error: (error as Error).message },
						pairedItem: { item: i },
					});
					continue;
				}
				throw error instanceof NodeOperationError
					? error
					: new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}

		return [returnData];
	}
}
