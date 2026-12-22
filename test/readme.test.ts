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

test('the Claude Code plugin installs the current version', () => {
  const { version } = JSON.parse(read('package.json')) as { version: string };
  const plugin = JSON.parse(read('plugin/.claude-plugin/plugin.json')) as { name: string; version: string };
  const marketplace = JSON.parse(read('.claude-plugin/marketplace.json')) as { plugins: Array<{ name: string }> };
  expect(plugin.version).toBe(version);
  expect(marketplace.plugins.map(({ name }) => name)).toEqual([plugin.name]);
  expect(read('plugin/.mcp.json')).toContain(`/releases/download/v${version}/stremio-sources-mcp.tgz`);
});
