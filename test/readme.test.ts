import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the README installs the current version', () => {
  const { version, dependencies } = JSON.parse(read('package.json')) as { version: string; dependencies?: object };
  const versions = [...read('README.md').matchAll(/releases\/download\/v([\d.]+)\//g)].map((match) => match[1]);
  expect(versions.length).toBeGreaterThan(0);
  expect(new Set(versions)).toEqual(new Set([version]));
  // Everything is bundled: a runtime dependency would be installed for nothing.
  expect(dependencies).toBeUndefined();
});
