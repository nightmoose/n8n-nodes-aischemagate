import js from '@eslint/js';
import tsParser from '@typescript-eslint/parser';
import tsPlugin from '@typescript-eslint/eslint-plugin';
import { FlatCompat } from '@eslint/eslintrc';
import n8nNodesBase from 'eslint-plugin-n8n-nodes-base';

const compat = new FlatCompat({ baseDirectory: import.meta.dirname });

export default [
	{ ignores: ['dist/**', 'node_modules/**', 'test/**', 'scripts/**'] },
	js.configs.recommended,
	{
		files: ['**/*.ts'],
		languageOptions: {
			parser: tsParser,
			parserOptions: {
				ecmaVersion: 'latest',
				sourceType: 'module',
			},
		},
		plugins: { '@typescript-eslint': tsPlugin },
		rules: {
			...tsPlugin.configs.recommended.rules,
			'@typescript-eslint/no-unused-vars': 'error',
			'no-unused-vars': 'off',
			'no-undef': 'off',
		},
	},
	...compat.config(n8nNodesBase.configs.nodes).map((c) => ({
		...c,
		files: ['nodes/**/*.ts'],
		rules: {
			...c.rules,
			// These rules want the "main" string literal; the n8n-maintained
			// community-package scanner wants NodeConnectionTypes.Main instead
			// (@n8n/community-nodes/node-connection-type-literal). Defer to the
			// scanner, which is the authoritative Verified Community Nodes check.
			'n8n-nodes-base/node-class-description-inputs-wrong-regular-node': 'off',
			'n8n-nodes-base/node-class-description-outputs-wrong': 'off',
		},
	})),
	...compat.config(n8nNodesBase.configs.credentials).map((c) => ({
		...c,
		files: ['credentials/**/*.ts'],
		rules: {
			...c.rules,
			// This rule expects documentationUrl to be an internal n8n-repo doc
			// slug; community packages correctly use a real https:// URL instead
			// (enforced by cred-class-field-documentation-url-not-http-url).
			'n8n-nodes-base/cred-class-field-documentation-url-miscased': 'off',
		},
	})),
];
