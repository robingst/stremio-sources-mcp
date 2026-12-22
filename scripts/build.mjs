// Builds dist/index.js: the whole server in one file, without dependencies to install.
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = new URL('../', import.meta.url);

await mkdir(new URL('dist/', root), { recursive: true });
const { metafile } = await build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  minify: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  metafile: true,
});

// The licenses of the bundled packages must travel with them.
const packages = [
  ...new Set(Object.keys(metafile.inputs).flatMap((path) => /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(path)?.[0] ?? [])),
];
const licenses = await Promise.all(
  packages.map(async (path) => {
    const file = (await readdir(new URL(path, root))).find((entry) => /^licen[cs]e/i.test(entry));
    if (!file) throw new Error(`No license file in ${path}`);
    return `${path.replace(/^.*node_modules\//, '')}\n\n${await readFile(new URL(`${path}/${file}`, root), 'utf8')}`;
  }),
);
await writeFile(new URL('dist/THIRD_PARTY_LICENSES', root), licenses.join('\n\n----------\n\n'));
