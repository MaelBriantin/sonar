import type { Entry } from './types/Entry';

/** What a file is to the stack, which gives its color wherever it is cited. */
export type FileKind = 'compose' | 'override' | 'include' | 'env';

/**
 * Told from the path alone: the main Compose file sits at the root under one of its standard names,
 * an override has `.override.` in its name, env files are named after `.env`.
 */
export function fileKind(file: string): FileKind {
	const name = file.split('/').at(-1) ?? file;
	if (name === '.env' || name.startsWith('.env.') || name.endsWith('.env')) return 'env';
	if (name.includes('.override.')) return 'override';
	if (name === file && /^(docker-)?compose\.ya?ml$/.test(name)) return 'compose';
	return 'include';
}

/** Defined more than once along the files, or reset on the way. */
export function isOverridden(entry: Entry): boolean {
	return entry.origins.length > 1 || entry.origins.some((origin) => origin.reset);
}

export function entryId(entry: Entry): string {
	return `${entry.section}/${entry.key ?? ''}`;
}
