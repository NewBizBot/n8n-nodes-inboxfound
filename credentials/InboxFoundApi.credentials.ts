import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
	Icon,
} from 'n8n-workflow';

export class InboxFoundApi implements ICredentialType {
	name = 'inboxFoundApi';

	displayName = 'InboxFound API';

	icon: Icon = {
		light: 'file:inboxfound.svg',
		dark: 'file:inboxfound.dark.svg',
	};

	documentationUrl = 'https://docs.inboxfound.com/authentication';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			placeholder: 'ak_...',
			description:
				'Create an API key in your InboxFound dashboard at https://inboxfound.com/app/keys (scoped to find, verify, or both).',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://inboxfound.com',
			required: true,
			description: 'InboxFound API origin. Keep the default https://inboxfound.com.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl}}',
			url: '/api/v1/account',
			method: 'GET',
		},
	};
}
