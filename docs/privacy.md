# Privacy

mcp-for-freeagent is unofficial software that you host yourself. There is no central service: the person who deploys a copy controls its data and is responsible for it. FreeAgent is a trademark of FreeAgent Central Ltd; this project is not affiliated with or endorsed by FreeAgent.

## What is stored

Only OAuth state, in the Cloudflare KV namespace bound to the deployment (`OAUTH_KV`):

- **The OAuth grant.** It holds the FreeAgent access and refresh tokens and the signed-in user's email address, inside encrypted grant properties. The library encrypts these with keys it manages. The email address is stored only there.
- **The grant's metadata label**, which names only the FreeAgent environment (for example `FreeAgent sandbox`). It does not identify the user.
- **The grant's user ID**, an opaque hash of the FreeAgent user URL. It does not contain the email address.
- **A short-lived refresh marker** (`refreshed:<grant ID>`, value `1`) written after each FreeAgent token refresh and deleted automatically after 120 seconds. It holds no token or personal data; it stops two simultaneous refreshes of one connection from being mistaken for a revoked FreeAgent authorization.
- **Registered MCP client details and short-lived sign-in state** (consent and FreeAgent redirect state), managed by the OAuth library.

## What is not stored

No FreeAgent accounting data is stored by this server: not invoices, contacts, bank transactions or reports. Tool calls fetch data from FreeAgent when asked and return it; nothing is cached or logged. The server does not log tokens, grant properties, request headers or FreeAgent response bodies.

## Writes

With write access, a write tool sends the data in the tool call (for example a contact's details, a bill's items or a file you attach) to FreeAgent, and FreeAgent stores it in your account under its own terms. Attachment files pass through the server in memory on their way to FreeAgent and are not stored or logged. This server still stores no accounting data of its own.

## Where it is stored

In Cloudflare KV in the deployment owner's Cloudflare account. Only that account owner (and Cloudflare, as the platform) can access it.

## How long

- Until you call the `disconnect` tool, which deletes the stored grant.
- Until the grant has gone unused for 90 days. Each token refresh extends this to 90 days from that refresh.
- Until access is revoked in FreeAgent, after which the stored tokens stop working.
- Access tokens last as long as FreeAgent issues them for and are refreshed as needed.

The deployment owner can also delete grants directly from KV.

## Where tool results go

Data returned by a tool goes to the MCP client you connected and, through it, to that client's AI provider. What the provider does with it is governed by that provider's terms and your settings, not by this project. Connect only clients you trust with your accounting data.

## Who can sign in

Sign-in is restricted to the FreeAgent email addresses in the deployment's `ALLOWED_FREEAGENT_EMAILS` secret. If neither that nor `ALLOW_ANY_FREEAGENT_USER` is set, every sign-in is refused.

The allowlist is checked at sign-in and again on every token request and every MCP request. Removing an email from `ALLOWED_FREEAGENT_EMAILS` takes effect at that user's next request: their tool calls are refused with 401 and their next token refresh revokes the grant.
