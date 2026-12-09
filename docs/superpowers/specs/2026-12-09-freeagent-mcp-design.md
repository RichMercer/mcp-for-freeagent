# mcp-for-freeagent: design

Status: draft for approval
Date: 2026-12-09

## Intent

An open-source, MIT-licensed MCP server that lets MCP clients (Claude and others) work with a FreeAgent account through the FreeAgent REST API. It runs as a remote server on Cloudflare Workers so it is available without a local machine, and anyone can fork the repo and deploy their own copy for free.

Delivery is phased:

1. **Phase 1 (this design):** read-only coverage of the FreeAgent company API, OAuth sign-in, and automated deployment from GitHub Actions.
2. **Phase 2:** write tools (create and update bills, explanations, contacts, categories on transactions and so on). Out of scope here, but phase 1 must not make it harder.
3. Later phases are undecided.

## Goals

- Read access to the FreeAgent company API through a compact set of well-described tools (about 20), each covering one resource area with filter parameters.
- Each user signs in with their own FreeAgent account via OAuth. No FreeAgent passwords or API credentials are ever handled by the MCP client.
- Runs within the Cloudflare Workers Free plan for personal and small-group use.
- Push to `main` deploys automatically; the repository can be public without exposing secrets.
- A newcomer can fork, configure and deploy their own instance by following the README.

## Naming and audience

- Project, repository, npm package and Worker name: `mcp-for-freeagent`. The README states the project is unofficial and not affiliated with or endorsed by FreeAgent, and includes the attribution FreeAgent's API documentation asks for.
- The instance deployed from this repository is a personal deployment for the maintainer, locked down with the allowlist. The README does not advertise a hosted URL; it directs everyone else to self-host (`docs/self-hosting.md`). A shared public instance is a possible later decision, not part of this design.

## Non-goals (phase 1)

- Any write operation against FreeAgent.
- The FreeAgent Accountancy Practice API (needs a different app type).
- A local stdio mode. The tool layer must be transport-agnostic so a stdio entry point can be added later, but phase 1 ships only the remote server.
- Integrations with services other than FreeAgent.
- Caching or storing FreeAgent accounting data.

## Anti-goals (would be a failure even if it works)

- FreeAgent data or tokens appearing in logs, error messages or anywhere outside the encrypted OAuth grant.
- Secrets in the repository, in GitHub Actions logs, or reachable by workflows triggered from forks.
- Branding that implies the project is made, endorsed or supported by FreeAgent (API Terms 3.8.1).
- Tools that make Claude guess endpoints, or that flood the client with raw, unbounded JSON.
- Ignoring FreeAgent rate limits (API Terms 3.4; FreeAgent may restrict apps that keep calling while rate limited).

## Constraints

### FreeAgent API (sources: dev.freeagent.com/docs/introduction, /oauth, /api_terms v2.1)

- Base URLs: `https://api.freeagent.com/v2/` (production), `https://api.sandbox.freeagent.com/v2/` (sandbox).
- OAuth 2.0 authorization code grant. Authorize: `/v2/approve_app`. Token: `/v2/token_endpoint`, client authenticated with HTTP Basic. No scopes. Authorization codes last 15 minutes; access tokens last 3600 seconds ("may change in future"); refresh tokens last about 20 years and a new one is returned on refresh, so always store the latest.
- A `User-Agent` header is required.
- Pagination: `page` and `per_page` (default 25, maximum 100); `Link` header and `X-Total-Count`.
- Rate limits per user: 120 requests per minute, 3600 per hour, 15 token refreshes per minute. Over the limit returns 429 with `Retry-After`.
- Access depends on the signed-in user's FreeAgent permission level (0 to 8); some resources will return errors for lower levels.
- API Terms obligations that shape the design: OAuth only (5.2.3), no persistent storage of Data between sessions without consent and no retention beyond need (5.3.5, 5.3.6), no hardcoded credentials in public clients (5.5.1), credential rotation and breach reporting (5.4), attribution and non-confusing branding (3.7.2, 3.8.1), no data migration to competitors (3.8.6).

### Cloudflare Workers Free plan (source: developers.cloudflare.com/workers/platform/limits, /kv/platform/limits)

- 100,000 requests per day; 10 ms CPU per request (network wait does not count); 50 subrequests per request.
- KV: 100,000 reads and 1,000 writes per day.
- Risk: OAuth crypto plus large JSON responses may occasionally exceed 10 ms CPU. Mitigation is to keep response shaping cheap; fallback is the Workers Paid plan (5 USD per month) with no code change.

## Approaches considered

### Hosting

1. **Cloudflare Workers with `@cloudflare/workers-oauth-provider` and the `agents` MCP handler. Chosen.** The library implements the MCP-side OAuth server (client registration, tokens stored by hash, grant props encrypted with AES-GCM) and supports refreshing an upstream provider's token through `tokenExchangeCallback`. Free hosting, one-command deploys, easy for others to self-host.
2. Plain Node server using the MCP SDK, hostable anywhere (Azure Container Apps, Docker). More portable, but we would write and maintain the OAuth authorization server ourselves, which is the riskiest code in the project, and free always-on hosting is less clean.
3. Generating the server from an OpenAPI spec: rejected, FreeAgent does not publish one.

### Tool granularity

1. **One tool per resource area with filter parameters (about 20 tools). Chosen.** Models choose reliably from this many tools, descriptions stay small, and each tool can later gain write counterparts with tight input schemas.
2. A list tool and a get tool for every resource (80 or more tools): too many for many clients, and the descriptions consume context.
3. A single generic `get(path)` tool: tiny, but the model must guess endpoints and parameters, and it cannot be locked down safely once writes exist.

## Design

### Architecture

```text
MCP client ──(MCP OAuth, Streamable HTTP)──▶ Worker
                                              ├─ OAuthProvider (workers-oauth-provider)
                                              │    /authorize, /token, /register, metadata
                                              │    grants + encrypted props in KV (OAUTH_KV)
                                              ├─ FreeAgent sign-in handler
                                              │    redirects to FreeAgent approve_app,
                                              │    handles /callback, exchanges code
                                              └─ /mcp  MCP handler (stateless Streamable HTTP)
                                                   tools ──▶ FreeAgent client ──▶ api.freeagent.com
```

- **Single Worker** using the single-Worker `OAuthProvider` shape (`apiRoute: "/mcp"`). The split authorization server / resource server shape is more than this project needs. No Durable Objects: the MCP handler is stateless.
- **Upstream token storage:** the FreeAgent access token, refresh token and expiry live only in the grant's `props`, which the library encrypts. Nothing else is persisted.
- **Token lifetime:** our access token TTL is set to the FreeAgent access token's remaining lifetime minus a safety margin. When the MCP client refreshes, `tokenExchangeCallback` refreshes the FreeAgent token and stores the new refresh token in `newProps`. An upstream `invalid_grant` revokes the grant (`OAuthError('invalid_grant')`); transient upstream failures return `temporarily_unavailable`.
- **Client registration:** support Client ID Metadata Documents and Dynamic Client Registration, whichever the library version supports, so current Claude clients can connect by URL alone.
- **Consent screen:** a minimal page served by the Worker before redirecting to FreeAgent. It names the MCP client requesting access, states the project is not affiliated with FreeAgent, states that data is fetched on demand and not stored, and links to the privacy notice in the repo.
- **Access level recorded per grant:** the grant's `props` carry `access: "read"` and a `grantVersion`, and the MCP-side OAuth scope is `read`. Phase 2 will add a `write` scope that needs fresh consent, so connections made in phase 1 stay read-only after write tools ship. The consent screen says "read-only access".
- **Grant lifetime and disconnecting:** grants expire after 90 days without use (refresh token idle TTL), after which the user simply reconnects. A `disconnect` tool revokes the caller's own grant, deleting the stored FreeAgent tokens; it does not touch FreeAgent data. `docs/privacy.md` states both.
- **Access allowlist:** optional `ALLOWED_FREEAGENT_EMAILS` setting. After the FreeAgent callback, the Worker fetches the personal profile (`/v2/users/me`) and refuses the grant if the email is not on the list. An open deployment must opt in explicitly (see Deployment and secrets). This lets a personal deployment stay personal.
- **Environment selection:** `FREEAGENT_ENV` var (`production` or `sandbox`) picks base URLs.

### FreeAgent client module

A small, transport-agnostic TypeScript module used by every tool:

- Builds URLs, sets `Authorization`, `Accept: application/json` and `User-Agent: mcp-for-freeagent/<version> (+<repo URL>)`.
- Pagination helper: follows `page`/`per_page=100` up to a caller-supplied item cap, and returns `items`, `total` (from `X-Total-Count`) and `truncated`.
- 429 handling: if `Retry-After` is 5 seconds or less, wait once and retry; otherwise return a clear rate-limit error to the model without retrying.
- Error mapping: 401 means the grant needs re-auth; 403 means the user's FreeAgent permission level is too low (say so plainly); 404 is not found; others return status and a short, sanitised message. No response bodies, tokens or headers in logs.
- Helpers to convert between FreeAgent resource URLs (`https://api.freeagent.com/v2/contacts/123`) and bare IDs, so tools accept either.

### Tools (phase 1, all read-only)

Every FreeAgent tool is annotated `readOnlyHint: true` (the `disconnect` tool, which only revokes the caller's grant, is the exception). Common conventions:

- `id` (optional): return one record; otherwise list with filters.
- `from_date`, `to_date` (YYYY-MM-DD) and `updated_since` where FreeAgent supports them.
- `limit` (default 100, maximum 1000): item cap for list calls, applied through the pagination helper.
- Output: JSON text with `items`, `total`, `truncated`, and a one-line hint when truncated. Records are passed through as FreeAgent returns them, minus noisy fields that carry no meaning for a model (for example expiring `content_src_*` URLs are kept only on single-attachment lookups).

| Tool | FreeAgent resources | Notable filters |
| --- | --- | --- |
| `company` | company, `users/me`, business categories, tax timeline | `section` |
| `users` | users | |
| `contacts` | contacts | `view`, `sort` |
| `projects` | projects, tasks | `view`, `contact`, `project` (for tasks) |
| `timeslips` | timeslips | `view`, `user`, `project`, `task`, dates |
| `invoices` | invoices, recurring invoices | `kind` (one-off or recurring), `view`, `contact`, `project`, dates |
| `estimates` | estimates | `view`, `contact`, `project`, dates |
| `credit_notes` | credit notes, credit note reconciliations | `kind`, `view`, `contact`, dates |
| `bills` | bills | `view`, `contact`, `project`, dates, `nested_bill_items` |
| `expenses` | expenses | `view`, `project`, dates |
| `bank_accounts` | bank accounts, bank feeds | `view` |
| `bank_transactions` | bank transactions | `bank_account` (required), `view` (all, unexplained, explained, manual, imported, marked_for_review), dates, `last_uploaded` |
| `bank_transaction_explanations` | explanations | `bank_account` (required), dates, `has_attachment` (true or false, filtered server-side because FreeAgent has no such filter) |
| `attachments` | attachments | `id` (required); returns metadata and a short-lived download URL |
| `categories` | categories | `group` (income, cost of sales, admin expenses, and so on) |
| `accounting_reports` | profit and loss, balance sheet, trial balance, cashflow | `report` (required), dates or period parameters per report |
| `accounting_transactions` | transactions, journal sets | `kind`, dates, `nominal_code` |
| `tax` | VAT returns, sales tax periods, sales tax rates, corporation tax returns, self assessment returns, MTD income tax returns, final accounts reports | `kind` (required), `user` where relevant |
| `payroll` | payroll periods and payslips, payroll profiles | `year`, `period`, `user` |
| `assets_and_stock` | capital assets, capital asset types, depreciation profiles, stock items, price list items, hire purchases, properties | `kind` (required) |
| `reference_data` | currencies, CIS bands, CIS settings, tracking groups, email addresses, notes | `kind` (required) |

Tool descriptions state what each resource is in FreeAgent terms, which filters matter, and the minimum FreeAgent permission level needed.

`has_attachment` on `bank_transaction_explanations` is the one derived filter in phase 1. It is a general capability (finding explanations with or without supporting documents) and is implemented by fetching pages and filtering on the `attachments` array, so `total` there reports matched items and the pages scanned.

### Repository layout

```text
src/
  index.ts              Worker entry: OAuthProvider wiring
  auth/                 FreeAgent sign-in handler, consent page, allowlist
  freeagent/            API client, pagination, errors, URL/ID helpers
  tools/                one file per tool, plus registry
  mcp.ts                MCP server construction (transport-agnostic tool registration)
test/
docs/
  privacy.md            what is stored (encrypted OAuth grant only) and what is not
  self-hosting.md       fork, register FreeAgent app, configure, deploy
.github/workflows/
  ci.yml                PRs and pushes: install, lint, typecheck, test (no secrets)
  deploy.yml            push to main: tests, then deploy (environment: production)
wrangler.jsonc
LICENSE                 MIT
README.md
SECURITY.md             how to report vulnerabilities
```

### Deployment and secrets

- **Worker secrets** (set once with `wrangler secret put`, never in GitHub): `FREEAGENT_CLIENT_ID`, `FREEAGENT_CLIENT_SECRET`, `COOKIE_ENCRYPTION_KEY`, and `ALLOWED_FREEAGENT_EMAILS`. The allowlist is a secret rather than a var so that a deploy can never silently reset it.
- **Per-deployment config without committing it:** the committed `wrangler.jsonc` holds only shared settings and placeholders. `deploy.yml` writes the deployment's values (Worker name, `OAUTH_KV` namespace ID, public server URL, `FREEAGENT_ENV`) from GitHub environment variables (non-secret `vars` on the `production` environment) into a generated config file before deploying. Forks set their own environment variables and never edit tracked files, so pulling from upstream does not conflict. Local `wrangler dev` uses a gitignored local config.
- **Startup check:** if `ALLOWED_FREEAGENT_EMAILS` is unset the Worker refuses all sign-ins unless `ALLOW_ANY_FREEAGENT_USER` is explicitly `true`, so a misconfigured personal deployment fails closed.
- **GitHub secrets**, scoped to a `production` environment restricted to the `main` branch: `CLOUDFLARE_API_TOKEN` (Workers edit permissions only) and `CLOUDFLARE_ACCOUNT_ID`.
- **Workflows:** `ci.yml` runs on `pull_request` and `push` with no secrets. `deploy.yml` runs only on `push` to `main` and `workflow_dispatch`, uses `cloudflare/wrangler-action`, and never uses `pull_request_target`. Third-party actions are pinned to commit SHAs; Dependabot keeps actions and npm dependencies current.
- The KV namespace ID for `OAUTH_KV` is committed in `wrangler.jsonc`; it is not a secret.

### Testing

- Unit tests (Vitest with the Cloudflare Workers pool) for the FreeAgent client: URL building, pagination, 429 handling, error mapping, ID helpers, with `fetch` mocked.
- Tool tests: each tool's parameter validation and the request it produces, against recorded fixture responses based on the FreeAgent documentation examples.
- Auth tests: callback handling, allowlist refusal, token refresh through `tokenExchangeCallback` including `invalid_grant`.
- Manual end-to-end check against a FreeAgent sandbox account before the first production deploy, documented as a checklist in `docs/self-hosting.md`.

## Left to the builder

- Exact Zod schemas and description wording for each tool, within the conventions above.
- Which noisy fields to trim from responses, as long as no meaningful data is dropped.
- Exact packages and versions (`@modelcontextprotocol/server` versus `@modelcontextprotocol/sdk`, `agents` version), following the current Cloudflare documentation at build time.
- Linting and formatting tools.
- Whether a resource listed in the docs index turns out not to support a filter; drop the filter and note it.
