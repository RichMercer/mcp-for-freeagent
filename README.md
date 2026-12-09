# mcp-for-freeagent

A remote MCP (Model Context Protocol) server for the FreeAgent API, running on Cloudflare Workers. It lets MCP clients read accounting data from a FreeAgent account after the user signs in with FreeAgent through OAuth. This is a work in progress.

> Unofficial: this project is not affiliated with, endorsed by or supported by FreeAgent.

## Development

```sh
npm ci
npm test
npm run typecheck
npm run lint
```

Copy `wrangler.local.example.jsonc` to `wrangler.local.jsonc` and fill it in to run `npm run dev`.

## Licence

MIT
