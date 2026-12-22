import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const configDir = (env: NodeJS.ProcessEnv) =>
  join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'stremio-sources-mcp');

/** Returns null when the file is missing or damaged. */
export async function readConfig(file: string, env: NodeJS.ProcessEnv): Promise<unknown> {
  try {
    return JSON.parse(await readFile(join(configDir(env), file), 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Written aside then renamed, readable by the current user only. */
export async function writeConfig(file: string, value: unknown, env: NodeJS.ProcessEnv): Promise<void> {
  const dir = configDir(env);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temporary = join(dir, `${file}.${randomUUID()}.tmp`);
  await writeFile(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  await rename(temporary, join(dir, file));
}

export async function deleteConfig(file: string, env: NodeJS.ProcessEnv): Promise<void> {
  await rm(join(configDir(env), file), { force: true });
}
