# stremio-sources-mcp

Ask Claude whether a movie or an episode is available on **your** Stremio, and get the answer that matters: which sources, in which languages, in which quality.

> **You:** Is Night of the Living Dead (1968) on my Stremio in French?
>
> **Claude:** Yes. 3 sources have French audio, the best one in 1080p (VFF + English, 2.06 GB, 10 seeders). It is also on Prime Video, Rakuten TV and Plex.

It is an [MCP](https://modelcontextprotocol.io) server, so it works with Claude Code, Claude Desktop and any other MCP client.

## What it does

- Asks every addon you installed in Stremio, at the same time.
- Reads audio languages from flags and release names, including French variants (VFF, VFQ, VF2, VOSTFR), Latin American Spanish and Brazilian Portuguese.
- Reports quality, HDR, codec, size, seeders, debrid cache state and subtitles.
- Lists legal streaming offers when the WatchHub addon is installed.
- Tells you when an addon failed, instead of claiming that a title is not available.
- Only reads. It does not play or download anything, and does not change your addons or your library.

## Install

You need Node.js 22.12 or later.

**Claude Code**

```bash
claude mcp add --scope user stremio -- npx -y github:robingst/stremio-sources-mcp
```

**Claude Desktop and other clients**

```json
{
  "mcpServers": {
    "stremio": {
      "command": "npx",
      "args": ["-y", "github:robingst/stremio-sources-mcp"]
    }
  }
}
```

## Connect your account

Ask Claude to "connect my Stremio". It gives you a `link.stremio.com` address: open it, approve, done. Your password is never requested.

You can also do it from a terminal:

```bash
npx -y github:robingst/stremio-sources-mcp login
```

**Without an account**, list the addons to query yourself:

```json
"env": { "STREMIO_ADDONS": "https://watchhub.strem.io/manifest.json,https://opensubtitles-v3.strem.io/manifest.json" }
```

## Things to ask

- "Is Dune: Part Two on my Stremio in French, in 4K?"
- "Which languages do I have for season 2 episode 3 of Severance?"
- "Which streaming service has Parasite?"
- "Which of these five movies can I watch tonight with English subtitles?"

## Tools

| Tool | Purpose |
|---|---|
| `check_availability` | Sources, languages, quality, subtitles and streaming services for a movie or an episode. Filters: `language`, `min_quality`, `addon` |
| `search_titles` | Find a title and its IMDb id |
| `list_addons` | Addons installed on the account and what they provide |
| `stremio_connect` | Sign in with a link, or show the connected account |
| `stremio_disconnect` | Sign out and delete the saved key |

## Settings

| Variable | Purpose |
|---|---|
| `STREMIO_AUTH_KEY` | Use this key instead of the saved one |
| `STREMIO_ADDONS` | Comma-separated addon manifest URLs, added to those of the account |
| `XDG_CONFIG_HOME` | Where the key is saved. Default: `~/.config` |

## Privacy

- The Stremio key is saved in `~/.config/stremio-sources-mcp/auth.json`, readable by your user only.
- Requests go to Stremio and to your own addons. There is no telemetry.
- Addon URLs and playback links often contain private keys (debrid services). They are never sent to the model, nor printed in errors.

## Limits

- Languages come from what addons and release names declare. A source that states nothing is reported as "not stated", usually the original audio.
- Streaming service offers do not state their languages.
- Addons that still use the old `stremio/v1` protocol are listed but not queried.

## Looking for more?

[YoanWai/stremio-mcp](https://github.com/YoanWai/stremio-mcp) also controls playback, Android TV, casting and addon installation. This project stays small and read-only on purpose.

## Development

```bash
npm install
npm test
npm run typecheck
npm run build
```

## Disclaimer

This is an independent project, not affiliated with Stremio. It ships with no addon and hosts no content: it only shows what the addons you chose to install answer. You are responsible for the addons you use and for complying with the law where you live.

## License

[MIT](LICENSE)
