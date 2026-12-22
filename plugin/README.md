# Stremio Sources

Ask Claude whether a movie, an episode or a whole season is available on **your** Stremio, in which languages and in which quality. It asks the addons you already installed and recommends one source.

```bash
claude plugin marketplace add robingst/stremio-sources-mcp
claude plugin install stremio-sources@stremio-sources
```

It needs Node.js 22.12 or later. Once it is installed, ask Claude to "connect my Stremio" and open the link it gives you: your password is never requested.

Things to ask:

- "Which of these five classics can I watch in French, under 15 GB?"
- "Is this season complete, with English subtitles?"
- "What can I watch tonight? I have 45 minutes."

It never plays, downloads or changes anything on your account. The tools, the settings, the privacy details and the limits are described in the [main README](https://github.com/robingst/stremio-sources-mcp#readme).

This is an independent project, not affiliated with Stremio. It ships with no addon and hosts no content.
