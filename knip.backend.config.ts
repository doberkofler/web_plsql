import {type KnipConfig} from 'knip';

const config: KnipConfig = {
	$schema: 'https://unpkg.com/knip@6/schema.json',
	workspaces: {
		'.': {
			entry: ['src/backend/server/server.ts'],
			project: ['src/backend/**/*.ts'],
		},
	},
	tailwind: false,
	ignoreDependencies: ['chart.js', 'tailwindcss', 'conventional-changelog-angular'],
};

export default config;