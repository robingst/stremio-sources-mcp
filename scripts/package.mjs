// Prepares a release in build/: the npm package, the Claude Desktop bundle, and server.json for the MCP Registry.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Only used here, so contributors and `npx github:` users do not install it.
const MCPB = '@anthropic-ai/mcpb@2.1.2';

const root = new URL('../', import.meta.url);
const stage = new URL('build/mcpb/', root);
const readJson = async (path) => JSON.parse(await readFile(new URL(path, root), 'utf8'));
const writeJson = (path, value) => writeFile(new URL(path, root), `${JSON.stringify(value, null, 2)}\n`);
const run = (command, ...args) => execFileSync(command, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });

const { name, version, mcpName, license, repository } = await readJson('package.json');
const repositoryUrl = repository.url.replace(/^git\+|\.git$/g, '');

await mkdir(new URL('server/', stage), { recursive: true });

// `npm pack` also runs the build.
run('npm', 'pack', '--silent', '--pack-destination', 'build');
await rename(new URL(`build/${name}-${version}.tgz`, root), new URL(`build/${name}.tgz`, root));

await writeJson('build/mcpb/package.json', { name, version, license, type: 'module' });
await writeJson('build/mcpb/manifest.json', { ...(await readJson('packaging/manifest.json')), version });
await cp(new URL('dist/index.js', root), new URL('server/index.js', stage));
await cp(new URL('dist/THIRD_PARTY_LICENSES', root), new URL('THIRD_PARTY_LICENSES', stage));
await cp(new URL('packaging/icon.png', root), new URL('icon.png', stage));
await cp(new URL('LICENSE', root), new URL('LICENSE', stage));
const bundle = new URL(`build/${name}.mcpb`, root);
run('npx', '--yes', MCPB, 'pack', fileURLToPath(stage), fileURLToPath(bundle));

await writeJson('build/server.json', {
  $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
  name: mcpName,
  title: 'Stremio Sources',
  description: 'What is available on your Stremio: sources, languages, quality, whole seasons. Read-only.',
  repository: { url: repositoryUrl, source: 'github' },
  version,
  packages: [
    {
      registryType: 'mcpb',
      identifier: `${repositoryUrl}/releases/download/v${version}/${name}.mcpb`,
      version,
      fileSha256: createHash('sha256').update(await readFile(bundle)).digest('hex'),
      transport: { type: 'stdio' },
    },
  ],
});
