# stremio-sources-mcp

[![Glama score](https://glama.ai/mcp/servers/robingst/stremio-sources-mcp/badges/score.svg)](https://glama.ai/mcp/servers/robingst/stremio-sources-mcp)

Ask Claude what is available on **your** Stremio, and get the answer that matters: which sources, in which languages, in which quality.

![Demo: Claude compares five classic movies and tells which ones have French audio or subtitles](docs/demo.svg)

It is an [MCP](https://modelcontextprotocol.io) server, so it works with Claude Code, Claude Desktop and any other MCP client.

## What it does

- **One title, a whole season or a list.** "Is season 2 complete in French?" gets one row per episode, with the gaps.
- **Picks the right source for you.** Tell it once "VFF first, otherwise VOSTFR, 1080p, 15 GB at most": it remembers, recommends one source and says why.
- **Understands languages.** Flags, release names, French variants (VFF, VFQ, VF2, VOSTFR), Latin American Spanish, Brazilian Portuguese. When a source states nothing, it deduces the original language and says "probably".
- **Knows your library.** "What can I watch tonight in under 50 minutes?" looks at what you started and what you saved.
- **Does not bluff.** When an addon failed, it says so instead of claiming that a title is not available.
- **Only reads.** It never plays or downloads anything, and never changes your addons or your library.

## Install

**Claude Desktop, one click**

Download [stremio-sources-mcp.mcpb](https://github.com/robingst/stremio-sources-mcp/releases/latest/download/stremio-sources-mcp.mcpb) and open it.

**Claude Code** (Node.js 22.12 or later)

As a plugin:

```bash
claude plugin marketplace add robingst/stremio-sources-mcp
claude plugin install stremio-sources@stremio-sources
```

To update it later, run `claude plugin marketplace update stremio-sources`, then `claude plugin update stremio-sources@stremio-sources`.

Or as a plain MCP server:

```bash
claude mcp add --scope user stremio -- npx -y https://github.com/robingst/stremio-sources-mcp/releases/download/v0.3.1/stremio-sources-mcp.tgz
```

**Other clients** (Node.js 22.12 or later)

```json
{
  "mcpServers": {
    "stremio": {
      "command": "npx",
      "args": ["-y", "https://github.com/robingst/stremio-sources-mcp/releases/download/v0.3.1/stremio-sources-mcp.tgz"]
    }
  }
}
```

It is a single file of about 0.5 MB, with no dependencies to install. To update, put the new version number in the address. To always follow the latest code instead, use `github:robingst/stremio-sources-mcp`: the first start takes longer because it builds the server on your computer.

## Try it on Glama

The [Glama listing](https://glama.ai/mcp/servers/robingst/stremio-sources-mcp) lets you browse the tools and check their quality score before you install anything.

## Connect your account

Ask Claude to "connect my Stremio". It gives you a `link.stremio.com` address: open it, approve, done. Your password is never requested.

You can also do it from a terminal:

```bash
npx -y https://github.com/robingst/stremio-sources-mcp/releases/download/v0.3.1/stremio-sources-mcp.tgz login
```

**Without an account**, list the addons to query yourself:

```json
"env": { "STREMIO_ADDONS": "https://watchhub.strem.io/manifest.json,https://opensubtitles-v3.strem.io/manifest.json" }
```

## Things to ask

- "Is Dune: Part Two on my Stremio in French, in 4K?"
- "Is season 2 of Severance complete in VFF?"
- "Which of these eight movies have English subtitles?"
- "What can I watch tonight? I have 45 minutes."
- "Remember that I prefer VFF, otherwise VOSTFR, in 1080p and under 15 GB."

## Tools

| Tool | Purpose |
|---|---|
| `check_availability` | One movie or episode: recommended source, the next best ones, languages, subtitles, streaming services |
| `check_season` | Every episode of a season, one row each |
| `compare_titles` | Up to 15 titles, one row each |
| `what_to_watch` | Titles in progress or never watched in your library, by type, genre and time available |
| `set_preferences` | Save or read your languages, minimum quality and maximum size |
| `search_titles` | Find a title and its IMDb id |
| `list_addons` | Addons installed on the account and what they provide |
| `stremio_connect` | Sign in with a link, or show the connected account |
| `stremio_disconnect` | Sign out and delete the saved key |

The checks accept `language`, `subtitles`, `min_quality` and `max_size_gb`. In `check_availability` they filter the list; everywhere they take priority over the saved preferences.

### How sure is the language?

| Word | Meaning |
|---|---|
| stated | The source names the language |
| likely | Guessed by the addon, or deduced from the original language of the title |
| possible | "MULTI" without a list, or a regional variant that is not named |

## Settings

| Variable | Purpose |
|---|---|
| `STREMIO_AUTH_KEY` | Use this key instead of the saved one |
| `STREMIO_ADDONS` | Comma-separated addon manifest URLs, added to those of the account |
| `XDG_CONFIG_HOME` | Where the key and the preferences are saved. Default: `~/.config` |

## Privacy

- The Stremio key is saved in `~/.config/stremio-sources-mcp/auth.json`, readable by your user only.
- Requests go to Stremio, to your own addons, and to Wikidata, which only receives IMDb ids to find the original language. There is no telemetry.
- Your preferences are saved next to the key, on your computer only. So are the original languages already found, with the IMDb ids of the titles you asked about: delete `original-languages.json` to forget them.
- Addon URLs and playback links often contain private keys (debrid services). They are never sent to the model, nor printed in errors.

## Limits

- Languages come from what addons and release names declare. They can be wrong, and deduced languages are only probable.
- Streaming service offers do not state their languages.
- An addon has six seconds to answer. After that you get the other answers, marked as incomplete; the late one is kept, so asking again a moment later completes it.
- To stay polite with addons, each one gets three requests at a time, and a one-minute pause after three failures or late answers.
- Answers are kept for ten minutes and the addon list for one minute. Asking Claude to list your addons refreshes the list.
- Addons that still use the old `stremio/v1` protocol are listed but not queried.

## Looking for more?

[YoanWai/stremio-mcp](https://github.com/YoanWai/stremio-mcp) also controls playback, Android TV, casting and addon installation. This project stays small and read-only on purpose.

## Development

```bash
npm install
npm test
npm run typecheck
npm run build
npm run bundle   # npm package and Claude Desktop bundle, in build/
```

To release: change `version` in `package.json`, in `plugin/` and in the addresses of this README (a test checks them), then push a matching `v*` tag. The workflow builds the packages, creates the GitHub release and publishes to the [MCP Registry](https://registry.modelcontextprotocol.io).

## Disclaimer

This is an independent project, not affiliated with Stremio. It ships with no addon and hosts no content: it only shows what the addons you chose to install answer. You are responsible for the addons you use and for complying with the law where you live.

## License

[MIT](LICENSE)
