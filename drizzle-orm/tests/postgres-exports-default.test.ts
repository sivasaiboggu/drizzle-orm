// Regression test for drizzle-orm#6762: the `#postgres` entries had no `default`
// export condition, so Vite's dependency optimizer (conditions `module`, `browser`,
// `development`/`production`) and esbuild (`--platform=browser` / `neutral`) failed
// with `No known conditions for "#postgres" specifier in "drizzle-orm" package`.
//
// The published `drizzle-orm` manifest is generated from `@drizzle-team/postgres`
// (`drizzle-orm/scripts/build.ts`, `writeManifest`): each postgres export subpath
// becomes a `#postgres...` import with its targets rewritten `./` ->
// `./postgres/client/`. This test re-derives that manifest from the source
// `postgres/package.json` and resolves it under each condition set, so it runs
// from source with no build, pack, or database.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const ormRoot = resolve(here, '..');
const postgresRoot = resolve(ormRoot, '..', 'postgres');
const postgresPkg = JSON.parse(readFileSync(join(postgresRoot, 'package.json'), 'utf8')) as {
	exports: Record<string, Record<string, string>>;
};

// Same derivation as `writeManifest` in `drizzle-orm/scripts/build.ts`.
function publishedImports(): Record<string, Record<string, string>> {
	return Object.fromEntries(
		Object.entries(postgresPkg.exports).map(([subpath, conditions]) => [
			`#postgres${subpath.slice(1)}`,
			Object.fromEntries(
				Object.entries(conditions).map(([condition, target]) => [
					condition,
					target.replace('./', './postgres/client/'),
				]),
			),
		]),
	);
}

// Node's exports-condition algorithm: the first condition key present in the
// condition set wins, `default` always matches, and `types` is not a runtime
// condition, so it is skipped here.
function resolveConditions(
	conditions: Record<string, string>,
	conditionSet: Set<string>,
): string | null {
	for (const [key, target] of Object.entries(conditions)) {
		if (key === 'default' || conditionSet.has(key)) return target;
	}
	return null;
}

const imports = publishedImports();

// The five entries from #6762, and the transport-less core file each one must
// fall back to: code that is never meant to run in the browser resolves, and
// anything that does try to connect gets the driver's existing "no transport"
// error from `connect()` instead of a build-time failure.
const DEFAULT_FALLBACKS: Record<string, string> = {
	'#postgres': './postgres/client/dist/core.js',
	'#postgres/compat-kysely': './postgres/client/dist/compat/kysely.js',
	'#postgres/compat-prisma7': './postgres/client/dist/compat/prisma7.js',
	'#postgres/compat-prisma8': './postgres/client/dist/compat/prisma8.js',
	'#postgres/effect': './postgres/client/dist/effect/core.js',
};

// Vite's client environment and esbuild's browser/neutral platforms: none of
// these condition sets contains `node`, `bun`, `deno`, or `workerd`.
const BROWSER_LIKE_SETS: [string, Set<string>][] = [
	['Vite client (dev)', new Set(['module', 'browser', 'development'])],
	['Vite client (prod)', new Set(['module', 'browser', 'production'])],
	['esbuild browser', new Set(['browser', 'module'])],
	['esbuild neutral', new Set(['module'])],
];

const RUNTIME_SETS: [string, Set<string>, Record<string, string>][] = [
	[
		'node',
		new Set(['node', 'import']),
		{
			'#postgres': './postgres/client/dist/index.js',
			'#postgres/compat-kysely': './postgres/client/dist/compat/kysely-node.js',
			'#postgres/compat-prisma7': './postgres/client/dist/compat/prisma7-node.js',
			'#postgres/compat-prisma8': './postgres/client/dist/compat/prisma8-node.js',
			'#postgres/effect': './postgres/client/dist/effect/index.js',
		},
	],
	[
		'workerd',
		new Set(['workerd', 'import']),
		{
			'#postgres': './postgres/client/dist/cf.js',
			'#postgres/compat-kysely': './postgres/client/dist/compat/kysely-cf.js',
			'#postgres/compat-prisma7': './postgres/client/dist/compat/prisma7-cf.js',
			'#postgres/compat-prisma8': './postgres/client/dist/compat/prisma8-cf.js',
			'#postgres/effect': './postgres/client/dist/effect/cf.js',
		},
	],
	[
		'deno',
		new Set(['deno', 'import']),
		{
			'#postgres': './postgres/client/dist/deno.js',
			'#postgres/compat-kysely': './postgres/client/dist/compat/kysely-deno.js',
			'#postgres/compat-prisma7': './postgres/client/dist/compat/prisma7-deno.js',
			'#postgres/compat-prisma8': './postgres/client/dist/compat/prisma8-deno.js',
			'#postgres/effect': './postgres/client/dist/effect/deno.js',
		},
	],
];

describe('postgres default export condition (drizzle-orm#6762)', () => {
	for (const [label, conditions] of BROWSER_LIKE_SETS) {
		test(`${label}: every #postgres entry resolves to its transport-less core`, () => {
			for (const [specifier, expected] of Object.entries(DEFAULT_FALLBACKS)) {
				expect(
					resolveConditions(imports[specifier]!, conditions),
					`${specifier} has no matching condition under ${label}`,
				).toBe(expected);
			}
		});
	}

	for (const [label, conditions, expectedBySpecifier] of RUNTIME_SETS) {
		test(`${label}: runtime conditions still win over the default`, () => {
			for (const [specifier, expected] of Object.entries(expectedBySpecifier)) {
				expect(resolveConditions(imports[specifier]!, conditions)).toBe(expected);
			}
		});
	}

	test('every default fallback is built from a real source file', () => {
		// tsdown builds `@drizzle-team/postgres` unbundled, 1:1: `dist/<name>.js`
		// comes from `src/<name>.ts`.
		for (const target of Object.values(DEFAULT_FALLBACKS)) {
			const src = join(postgresRoot, 'src', target.replace('./postgres/client/dist/', '').replace(/\.js$/, '.ts'));
			expect(existsSync(src), `${target} has no source file ${src}`).toBe(true);
		}
	});
});
