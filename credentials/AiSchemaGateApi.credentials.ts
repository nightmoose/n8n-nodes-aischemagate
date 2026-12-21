import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	Icon,
	INodeProperties,
} from 'n8n-workflow';

export class AiSchemaGateApi implements ICredentialType {
	name = 'aiSchemaGateApi';

	displayName = 'AISchemaGate API';

	documentationUrl = 'https://www.aischemagate.com/docs/llm-output-validation';

	icon: Icon = { light: 'file:aischemagate.svg', dark: 'file:aischemagate.dark.svg' };

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description:
				'Create a key under Account -> API keys at https://app.datacontractgate.com/account. The key starts with cg_live_.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://api.datacontractgate.com',
			description: 'Optional override for self-hosted AISchemaGate / DataContractGate gateways',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				'X-Api-Key': '={{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl}}',
			url: '/contracts',
			method: 'GET',
		},
	};
}
