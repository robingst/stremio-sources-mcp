import { VERSION } from './version.js';

const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

/** An error whose message can be shown as is: it never contains a URL or a key. */
export class UserError extends Error {}

/** The saved key no longer works. */
export class SessionExpiredError extends UserError {}

export class HttpError extends Error {
  constructor(
    readonly reason: 'timeout' | 'unreachable' | 'bad response' | 'response too large',
    readonly status?: number,
  ) {
    super(status ? `HTTP ${status}` : reason);
  }
}

async function readText(response: Response): Promise<string> {
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_RESPONSE_BYTES) throw new HttpError('response too large');
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * Addon URLs often embed private keys (debrid services), so errors
 * deliberately leave the URL out.
 */
export async function fetchJson(url: string, options: { body?: unknown; timeoutMs?: number } = {}): Promise<unknown> {
  const { body, timeoutMs = 15_000 } = options;
  let response: Response;
  let text: string;
  try {
    response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        accept: 'application/json',
        'user-agent': `stremio-sources-mcp/${VERSION}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await readText(response);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'unreachable');
  }
  if (!response.ok) throw new HttpError('bad response', response.status);
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError('bad response');
  }
}
