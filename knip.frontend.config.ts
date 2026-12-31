import {type KnipConfig} from 'knip';

const config: KnipConfig = {
	$schema: 'https://unpkg.com/knip@6/schema.json',
	workspaces: {
		'.': {
			entry: [],
			project: ['src/frontend/**/*.{ts,css}'],
		},
	},
	ignoreDependencies: ['conventional-changelog-angular'],
};

export default config;