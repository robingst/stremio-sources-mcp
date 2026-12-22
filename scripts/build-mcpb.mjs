// Builds the Claude Desktop bundle, and server.json for the MCP Registry.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const root = new URL('../', import.meta.url);
const stage = new URL('build/mcpb/', root);
const readJson = async (path) => JSON.parse(await readFile(new URL(path, root), 'utf8'));
const writeJson = (url, value) => writeFile(url, `${JSON.stringify(value, null, 2)}\n`);

const { name, version, mcpName, license, repository } = await readJson('package.json');
const bundle = new URL(`build/${name}.mcpb`, root);

await mkdir(stage, { recursive: true });
const { metafile } = await build({
  entryPoints: [new URL('src/index.ts', root).pathname],
  outfile: new URL('server/index.js', stage).pathname,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  metafile: true,
});

// The licenses of the bundled packages must travel with them.
const packages = [...new Set(Object.keys(metafile.inputs).flatMap((path) => /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(path)?.[0] ?? []))];
const licenses = await Promise.all(
  packages.map(async (path) => {
    const file = (await readdir(new URL(path, root))).find((entry) => /^licen[cs]e/i.test(entry));
    if (!file) throw new Error(`No license file in ${path}`);
    return `${path.replace(/^.*node_modules\//, '')}\n\n${await readFile(new URL(`${path}/${file}`, root), 'utf8')}`;
  }),
);
await writeFile(new URL('THIRD_PARTY_LICENSES', stage), licenses.join('\n\n----------\n\n'));
await writeJson(new URL('package.json', stage), { name, version, license, type: 'module' });
await writeJson(new URL('manifest.json', stage), { ...(await readJson('packaging/manifest.json')), version });
await cp(new URL('packaging/icon.png', root), new URL('icon.png', stage));
await cp(new URL('LICENSE', root), new URL('LICENSE', stage));
execFileSync('npx', ['mcpb', 'pack', stage.pathname, bundle.pathname], { cwd: root, stdio: 'inherit' });

await writeJson(new URL('build/server.json', root), {
  $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
  name: mcpName,
  title: 'Stremio Sources',
  description: 'What is available on your Stremio: sources, languages, quality, whole seasons. Read-only.',
  repository: { url: repository.url.replace(/^git\+|\.git$/g, ''), source: 'github' },
  version,
  packages: [
    {
      registryType: 'mcpb',
      identifier: `${repository.url.replace(/^git\+|\.git$/g, '')}/releases/download/v${version}/${name}.mcpb`,
      version,
      fileSha256: createHash('sha256').update(await readFile(bundle)).digest('hex'),
      transport: { type: 'stdio' },
    },
  ],
});
