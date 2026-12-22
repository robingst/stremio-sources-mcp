#!/usr/bin/env node
import { setTimeout as sleep } from 'node:timers/promises';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { HttpError, UserError } from './http.js';
import { createServer } from './server.js';
import { Account, isFresh } from './stremio/account.js';
import { VERSION } from './version.js';

const POLL_INTERVAL_MS = 3000;

const HELP = `stremio-sources-mcp ${VERSION}

Usage:
  stremio-sources-mcp           start the MCP server (stdio)
  stremio-sources-mcp login     connect your Stremio account with a link
  stremio-sources-mcp logout    sign out and delete the saved key

Environment:
  STREMIO_AUTH_KEY   use this key instead of the saved one
  STREMIO_ADDONS     comma-separated addon manifest URLs, no account needed`;

async function login(): Promise<void> {
  const account = new Account({ ...process.env, STREMIO_AUTH_KEY: '' });
  const link = await account.startLink();
  console.log(`Open this link and approve the connection:\n\n  ${link.url}\n\nWaiting…`);
  while (isFresh(link)) {
    await sleep(POLL_INTERVAL_MS);
    if (await account.completeLink(link)) {
      console.log('Connected.');
      return;
    }
  }
  throw new UserError('The link has expired. Run the command again.');
}

async function main(): Promise<void> {
  const command = process.argv[2];
  switch (command) {
    case undefined:
      await createServer().connect(new StdioServerTransport());
      return;
    case 'login':
      return login();
    case 'logout':
      console.log((await new Account().disconnect()) ? 'Signed out.' : 'No saved key.');
      return;
    case '--version':
      console.log(VERSION);
      return;
    case '--help':
    case 'help':
      console.log(HELP);
      return;
    default:
      throw new UserError(`Unknown command "${command}".\n\n${HELP}`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof UserError || error instanceof HttpError ? error.message : error);
  process.exitCode = 1;
});
