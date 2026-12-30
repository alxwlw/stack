import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { jobNpmrc, parseNpmrc } from './npmrc.ts';

const NPM = { url: 'https://registry.npmjs.org' };
const GITHUB = [
	'@acme:registry=https://npm.pkg.github.com/',
	'//npm.pkg.github.com/:_authToken=${T}',
].join('\n');

describe('parseNpmrc', () => {
	test('an empty file means the npm registry without a token', () => {
		expect(parseNpmrc('', {}).forPackage('@acme/canon')).toStrictEqual(NPM);
	});

	test('a scope with its own registry: url without a slash and the token value from the environment', () => {
		expect(parseNpmrc(GITHUB, { T: 's' }).forPackage('@acme/canon')).toStrictEqual({
			url: 'https://npm.pkg.github.com',
			token: 's',
		});
	});

	test('a foreign scope and a package without scope use npm without a token', () => {
		const npmrc = parseNpmrc(GITHUB, { T: 's' });
		expect(npmrc.forPackage('@acmex/y')).toStrictEqual(NPM);
		expect(npmrc.forPackage('left-pad')).toStrictEqual(NPM);
	});

	test('token variable unset or empty: url present, no token', () => {
		const url = { url: 'https://npm.pkg.github.com' };
		expect(parseNpmrc(GITHUB, {}).forPackage('@acme/canon')).toStrictEqual(url);
		expect(parseNpmrc(GITHUB, { T: '' }).forPackage('@acme/canon')).toStrictEqual(url);
		const optional = GITHUB.replace('${T}', '${T?}');
		expect(parseNpmrc(optional, {}).forPackage('@acme/canon')).toStrictEqual(url);
		expect(parseNpmrc(optional, { T: 's' }).forPackage('@acme/canon')).toStrictEqual({
			...url,
			token: 's',
		});
	});

	test('an unset variable in the registry address does not send a private package to npm', () => {
		const npmrc = parseNpmrc('@acme:registry=https://${HOST}/', {});
		expect(npmrc.forPackage('@acme/canon')).toStrictEqual({ url: 'https://${HOST}' });
	});

	test('two lines of one key: the last one wins', () => {
		const text = [
			'@acme:registry=https://one.example',
			'@acme:registry=https://two.example',
			'//two.example/:_authToken=first',
			'//two.example/:_authToken=second',
		].join('\n');
		expect(parseNpmrc(text, {}).forPackage('@acme/canon')).toStrictEqual({
			url: 'https://two.example',
			token: 'second',
		});
	});

	test('registry= is a mirror for everything, with its own token', () => {
		const text = 'registry=https://mirror.example/npm/\n//mirror.example/npm/:_authToken=m\n';
		expect(parseNpmrc(text, {}).forPackage('left-pad')).toStrictEqual({
			url: 'https://mirror.example/npm',
			token: 'm',
		});
	});

	test('of two tokens the one of the longer path is taken; a foreign path and port do not get it', () => {
		const npmrc = parseNpmrc(
			[
				'//mirror.example/npm/:_authToken=long',
				'//mirror.example/:_authToken=short',
				'//other.example/npm/:_authToken=other',
				'//ported.example:4873/:_authToken=ported',
			].join('\n'),
			{},
		);
		expect(npmrc.forUrl('https://mirror.example/npm')).toStrictEqual({
			url: 'https://mirror.example/npm',
			token: 'long',
		});
		expect(npmrc.forUrl('https://mirror.example/npmx').token).toBe('short');
		expect(npmrc.forUrl('https://other.example/else')).toStrictEqual({
			url: 'https://other.example/else',
		});
		expect(npmrc.forUrl('https://ported.example').token).toBeUndefined();
		expect(npmrc.forUrl('https://ported.example:4873/a/b').token).toBe('ported');
	});

	test('a key without a slash before the colon matches too, as in npm', () => {
		const npmrc = parseNpmrc('//a.example/npm:_authToken=x\n//b.example:_authToken=y\n', {});
		expect(npmrc.forUrl('https://a.example/npm/').token).toBe('x');
		expect(npmrc.forUrl('https://b.example').token).toBe('y');
	});

	test('spaces around =, # and ; comments and quotes are read as in npm', () => {
		const text = [
			'# @acme:registry=https://hash.example',
			'  ; @acme:registry=https://semi.example',
			'@acme:registry = https://real.example/ ; why',
			'# //real.example/:_authToken=commented',
			'//real.example/:_authToken = "quo#ted" ',
			'@b:registry=https://b.example # tail',
			'//b.example/:_authToken=es\\#caped',
			"@c:registry='https://c.example'",
		].join('\r\n');
		const npmrc = parseNpmrc(text, {});
		expect(npmrc.forPackage('@acme/x')).toStrictEqual({
			url: 'https://real.example',
			token: 'quo#ted',
		});
		expect(npmrc.forPackage('@b/x')).toStrictEqual({
			url: 'https://b.example',
			token: 'es#caped',
		});
		expect(npmrc.forPackage('@c/x')).toStrictEqual({ url: 'https://c.example' });
	});
});

describe('jobNpmrc', () => {
	test('reads the file from NPM_CONFIG_USERCONFIG; without the variable or without the file, npm', () => {
		const dir = mkdtempSync(join(tmpdir(), 'job-npmrc-'));
		try {
			const file = join(dir, 'npmrc');
			writeFileSync(file, GITHUB);
			expect(jobNpmrc({ NPM_CONFIG_USERCONFIG: file, T: 's' }).forPackage('@acme/a')).toStrictEqual(
				{ url: 'https://npm.pkg.github.com', token: 's' },
			);
			expect(jobNpmrc({ T: 's' }).forPackage('@acme/a')).toStrictEqual(NPM);
			const missing = join(dir, 'missing');
			expect(jobNpmrc({ NPM_CONFIG_USERCONFIG: missing }).forPackage('@acme/a')).toStrictEqual(NPM);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
