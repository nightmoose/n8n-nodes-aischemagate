import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { AiSchemaGateApi } from '../credentials/AiSchemaGateApi.credentials';

describe('AiSchemaGateApi credentials', () => {
	test('declares the expected name and display name', () => {
		const credentials = new AiSchemaGateApi();
		assert.equal(credentials.name, 'aiSchemaGateApi');
		assert.equal(credentials.displayName, 'AISchemaGate API');
		assert.equal(credentials.documentationUrl, 'https://www.aischemagate.com/docs/llm-output-validation');
	});

	test('requires a password-masked API key', () => {
		const credentials = new AiSchemaGateApi();
		const apiKey = credentials.properties.find((p) => p.name === 'apiKey');
		assert.ok(apiKey);
		assert.equal(apiKey?.required, true);
		assert.equal(apiKey?.type, 'string');
		assert.equal((apiKey?.typeOptions as { password?: boolean } | undefined)?.password, true);
	});

	test('defaults the base URL to the AISchemaGate API host', () => {
		const credentials = new AiSchemaGateApi();
		const baseUrl = credentials.properties.find((p) => p.name === 'baseUrl');
		assert.ok(baseUrl);
		assert.equal(baseUrl?.default, 'https://api.datacontractgate.com');
	});

	test('authenticates with an X-Api-Key header', () => {
		const credentials = new AiSchemaGateApi();
		assert.equal(credentials.authenticate.type, 'generic');
		const headers = credentials.authenticate.properties.headers as Record<string, string>;
		assert.equal(headers['X-Api-Key'], '={{$credentials.apiKey}}');
	});

	test('tests the connection against GET /contracts', () => {
		const credentials = new AiSchemaGateApi();
		assert.equal(credentials.test.request.url, '/contracts');
		assert.equal(credentials.test.request.method, 'GET');
		assert.equal(credentials.test.request.baseURL, '={{$credentials.baseUrl}}');
	});
});
