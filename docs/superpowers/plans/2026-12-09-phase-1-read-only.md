# mcp-for-freeagent Phase 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A read-only remote MCP server for the FreeAgent API on Cloudflare Workers, with OAuth sign-in and automated deployment from GitHub Actions.

**Architecture:** One stateless Worker. `@cloudflare/workers-oauth-provider` acts as the MCP-side OAuth server and stores grants (with FreeAgent tokens encrypted in `props`) in KV; a custom default handler runs the consent page and the FreeAgent OAuth round trip; `/mcp` is a stateless Streamable HTTP MCP handler whose tools call a small FreeAgent client module.

**Tech Stack:** TypeScript (strict), Node 22, Cloudflare Workers, Wrangler 4, `@cloudflare/workers-oauth-provider`, `agents` (`createMcpHandler`), the MCP TypeScript SDK package the current Cloudflare docs import `McpServer` from, `zod`, Vitest with `@cloudflare/vitest-pool-workers`, GitHub Actions with `cloudflare/wrangler-action`.

**Spec:** `docs/superpowers/specs/2026-12-09-freeagent-mcp-design.md`

## Global Constraints

- Project, package and Worker name: `mcp-for-freeagent`. License: MIT.
- User-Agent on every FreeAgent request: `mcp-for-freeagent/<package version> (+https://github.com/RichMercer/mcp-for-freeagent)`.
- FreeAgent base URLs: `https://api.freeagent.com/v2` (production) and `https://api.sandbox.freeagent.com/v2` (sandbox). OAuth: `/approve_app` and `/token_endpoint` under those bases; token requests use HTTP Basic with client ID and secret.
- `per_page=100` on every list call; `limit` default 100, maximum 1000.
- 429: retry once if `Retry-After` is 5 seconds or less, otherwise fail with a rate-limit error. Never loop.
- Never log or return tokens, `props`, request headers or FreeAgent response bodies. Errors carry status and a short fixed message only.
- No FreeAgent data persisted anywhere. KV holds only OAuth grants (library managed) and short-lived sign-in state.
- Grants: `access: "read"`, `grantVersion: 1`, OAuth scope `read`, refresh token idle TTL 90 days.
- Sign-in fails closed: no `ALLOWED_FREEAGENT_EMAILS` and `ALLOW_ANY_FREEAGENT_USER` not `"true"` means every sign-in is refused.
- Every FreeAgent tool has `annotations: { readOnlyHint: true }`; `disconnect` has `readOnlyHint: false, destructiveHint: false`.
- Public repository: no secrets, no personal account details, and no references to any individual's own workflows in code, comments, docs or commit messages. Describe features generically.
- Prose in docs and comments: no em or en dashes; write ranges as "10 to 20". Never imply FreeAgent made, endorses or supports the project.
- Deploys run only on `push` to `main` or `workflow_dispatch` through the `production` environment; never `pull_request_target`. Third-party actions pinned to commit SHAs.

## Review Focus

1. A user whose FreeAgent permission level is too low for a resource gets a 403; the tool must say plainly which permission is missing rather than a generic failure. (Task 3, Task 5)
2. The user revokes the app inside FreeAgent, so the upstream refresh fails with `invalid_grant`; the MCP grant must be revoked so the client re-authenticates, not left retrying forever. (Task 8)
3. A list endpoint returns no records, or omits the collection key entirely; the tool must return `items: []`, `total: 0`, not throw. (Task 3)
4. `has_attachment` over a long date range: matches are sparse, so the scan must stop at a page cap and report `truncated: true` with how many records were scanned, not run until the Worker's subrequest limit. (Task 6)
5. Allowlist entries and FreeAgent emails differ in case or surrounding whitespace; matching must be case-insensitive and trimmed, and an empty-string list counts as unset. (Task 8)

---

### Task 1: Project scaffold and CI

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `wrangler.jsonc`, `wrangler.local.example.jsonc`, `src/version.ts`, `test/version.test.ts`, `LICENSE`, `README.md` (stub: name, one-paragraph description, "unofficial, not affiliated with FreeAgent" notice), `.github/workflows/ci.yml`, `.github/dependabot.yml`
- Modify: `.gitignore` (already ignores `wrangler.local.jsonc` and `wrangler.generated.jsonc`)

**Interfaces:**
- Produces: `VERSION: string`, `REPO_URL: string`, `USER_AGENT: string` from `src/version.ts`; npm scripts `test`, `typecheck`, `lint`, `dev` (`wrangler dev -c wrangler.local.jsonc`).

- [ ] **Step 1: Create the toolchain files.** `package.json` with `"type": "module"`, `"private": true`, `engines.node >= 22`; dev dependencies `typescript`, `wrangler`, `vitest`, `@cloudflare/vitest-pool-workers`, `@cloudflare/workers-types`, plus a linter of your choice. `wrangler.jsonc`: `name` `mcp-for-freeagent`, `main` `src/index.ts`, `compatibility_date` today, `compatibility_flags` `["nodejs_compat", "global_fetch_strictly_public"]`, `kv_namespaces` `[{ "binding": "OAUTH_KV", "id": "REPLACED_AT_DEPLOY" }]`, `vars` `{ "FREEAGENT_ENV": "sandbox", "PUBLIC_URL": "REPLACED_AT_DEPLOY" }`. The example local config mirrors it with comments on what to fill in.

- [ ] **Step 2: Write the failing test** `test/version.test.ts`:

```ts
import { USER_AGENT, VERSION } from "../src/version";
import pkg from "../package.json";
it("builds the user agent from the package version", () => {
  expect(VERSION).toBe(pkg.version);
  expect(USER_AGENT).toMatch(/^mcp-for-freeagent\/\d+\.\d+\.\d+ \(\+https:\/\/github\.com\/RichMercer\/mcp-for-freeagent\)$/);
});
```

- [ ] **Step 3: Run** `npm test`. Expected: FAIL, module not found.
- [ ] **Step 4: Implement `src/version.ts`.** `VERSION` imported from `package.json`; `REPO_URL` is `https://github.com/RichMercer/mcp-for-freeagent`.
- [ ] **Step 5: Run** `npm test && npm run typecheck`. Expected: PASS, no type errors. (`src/index.ts` may be a stub `export default { fetch: () => new Response("ok") }` until Task 9.)
- [ ] **Step 6: Add CI.** `ci.yml` on `pull_request` and `push`: checkout, setup-node 22 with npm cache, `npm ci`, `npm run lint`, `npm run typecheck`, `npm test`. No secrets, `permissions: contents: read`. `dependabot.yml` weekly for `npm` and `github-actions`. Add the MIT `LICENSE` (copyright "mcp-for-freeagent contributors").
- [ ] **Step 7: Commit** `chore: scaffold project, CI and licence`.

### Task 2: Environment and ID helpers

**Files:**
- Create: `src/freeagent/env.ts`, `src/freeagent/ids.ts`, `test/freeagent/ids.test.ts`, `test/freeagent/env.test.ts`

**Interfaces:**
- Produces:
  - `type FreeAgentEnv = "production" | "sandbox"`
  - `parseFreeAgentEnv(value: string | undefined): FreeAgentEnv` (throws on anything else; undefined means `"sandbox"`)
  - `apiBase(env: FreeAgentEnv): string`, `authorizeUrl(env): string`, `tokenUrl(env): string`
  - `toId(value: string | number): string` (accepts a bare ID or any FreeAgent resource URL, production or sandbox, and returns the last path segment)
  - `toResourceUrl(env: FreeAgentEnv, collection: string, id: string | number): string`

- [ ] **Step 1: Write failing tests:**

```ts
expect(toId("123")).toBe("123");
expect(toId(123)).toBe("123");
expect(toId("https://api.freeagent.com/v2/contacts/123")).toBe("123");
expect(toId("https://api.sandbox.freeagent.com/v2/categories/609-1")).toBe("609-1");
expect(() => toId("https://evil.example/v2/contacts/1")).toThrow();
expect(() => toId("")).toThrow();
expect(toResourceUrl("sandbox", "contacts", 5)).toBe("https://api.sandbox.freeagent.com/v2/contacts/5");
expect(parseFreeAgentEnv(undefined)).toBe("sandbox");
expect(() => parseFreeAgentEnv("prod")).toThrow();
expect(tokenUrl("production")).toBe("https://api.freeagent.com/v2/token_endpoint");
```

- [ ] **Step 2: Run** `npx vitest run test/freeagent`. Expected: FAIL.
- [ ] **Step 3: Implement** both files. `toId` rejects URLs whose host is not one of the two FreeAgent API hosts, and IDs that are not `[A-Za-z0-9-]+`.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat: add FreeAgent environment and ID helpers`.

### Task 3: FreeAgent client

**Files:**
- Create: `src/freeagent/errors.ts`, `src/freeagent/client.ts`, `test/freeagent/client.test.ts`

**Interfaces:**
- Consumes: `apiBase`, `FreeAgentEnv` (Task 2), `USER_AGENT` (Task 1)
- Produces:
  - `type FreeAgentErrorKind = "auth" | "permission" | "not_found" | "rate_limited" | "bad_request" | "upstream"`
  - `class FreeAgentError extends Error { status: number; kind: FreeAgentErrorKind; retryAfterSeconds?: number }`
  - `type Query = Record<string, string | number | boolean | undefined>` (undefined values are dropped)
  - `interface ListResult<T> { items: T[]; total: number | null; truncated: boolean; scanned: number }`
  - `class FreeAgentClient { constructor(opts: { accessToken: string; env: FreeAgentEnv; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> }); get<T>(path: string, query?: Query): Promise<T>; list<T>(path: string, collectionKey: string, query: Query, limit: number, filter?: (item: T) => boolean, maxPages?: number): Promise<ListResult<T>> }`

- [ ] **Step 1: Write failing tests** with an injected `fetch` mock and a `sleep` spy:

```ts
it("sends auth, accept and user agent headers", ...)        // Authorization: Bearer tok, Accept: application/json, User-Agent: USER_AGENT
it("drops undefined query values", ...)                    // get("/contacts", { view: undefined, sort: "name" }) -> ?sort=name
it("pages with per_page=100 until limit", ...)              // 3 pages of 100, limit 250 -> items.length 250, truncated true, fetch called 3 times
it("stops when a page is short", ...)                      // page 1 has 40 -> 1 call, truncated false
it("reads X-Total-Count", ...)                             // header "260" -> total 260; absent -> null
it("treats a missing collection key as empty", ...)        // body {} -> items [], total 0 when header absent and page empty, truncated false
it("applies filter and counts scanned", ...)               // 2 pages of 100, filter keeps 3 -> items.length 3, scanned 200
it("stops at maxPages and marks truncated", ...)           // maxPages 2, every page full -> 2 calls, truncated true
it("retries once on 429 with Retry-After <= 5", ...)       // 429 Retry-After 2 then 200 -> sleep(2000) once, result ok
it("does not retry 429 with Retry-After > 5", ...)         // throws FreeAgentError kind "rate_limited", retryAfterSeconds 60, sleep not called
it("does not retry a second 429", ...)                     // 429, 429 -> throws rate_limited, fetch called twice
it("maps 401/403/404/422/500", ...)                        // kinds auth, permission, not_found, bad_request, upstream
it("never includes the response body in the message", ...) // 500 with body "secret-ish" -> error.message does not contain it
```

- [ ] **Step 2: Run** `npx vitest run test/freeagent/client.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Error messages are fixed strings per kind, for example `permission`: "Your FreeAgent user does not have permission to access this. Ask the account owner to raise your access level." `total` is `X-Total-Count` when present; when absent and the first page is empty it is `0`, otherwise `null`. When `filter` is given, `total` reports matched count only if the scan finished, else `null`. `maxPages` defaults to 10.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat: add FreeAgent API client with paging, rate limit and error mapping`.

### Task 4: Tool framework and MCP server builder

**Files:**
- Create: `src/tools/types.ts`, `src/tools/common.ts`, `src/tools/registry.ts`, `src/tools/disconnect.ts`, `src/mcp.ts`, `test/tools/framework.test.ts`, `test/helpers/mock-freeagent.ts`

**Interfaces:**
- Consumes: `FreeAgentClient`, `FreeAgentError`, `ListResult`, `toId` (Tasks 2 and 3)
- Produces:
  - `interface ToolContext { client: FreeAgentClient; env: FreeAgentEnv; revokeOwnGrant: () => Promise<void> }`
  - `interface ToolDef<S extends z.ZodRawShape> { name: string; description: string; inputSchema: S; annotations: { readOnlyHint: boolean; destructiveHint?: boolean }; handler: (args: z.infer<z.ZodObject<S>>, ctx: ToolContext) => Promise<ToolResult> }`
  - `type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean }`
  - `common.ts`: zod fragments `idParam`, `dateParams` (`from_date`, `to_date` as `YYYY-MM-DD` regex), `updatedSinceParam`, `limitParam` (int 1 to 1000, default 100); `jsonResult(value: unknown): ToolResult`; `errorResult(err: unknown): ToolResult` (FreeAgentError message, else "Unexpected error"); `listResult<T>(r: ListResult<T>, trim?: (t: T) => T): ToolResult` (adds `hint` "More records exist; narrow the date range or raise limit (max 1000)." when truncated); `getOrList(ctx, spec: { path: string; collectionKey: string; singularKey: string; id?: string; query: Query; limit: number; trim?: (t: unknown) => unknown }): Promise<ToolResult>`
  - `registry.ts`: `export const tools: ToolDef<any>[]` (tasks 5 to 7 append imports)
  - `mcp.ts`: `buildMcpServer(ctx: ToolContext): McpServer` registering every tool, wrapping handlers so thrown errors become `errorResult`
  - `test/helpers/mock-freeagent.ts`: `mockFreeAgent(routes: Record<string, unknown | ((url: URL) => Response)>): { fetch: typeof fetch; calls: URL[] }` and `makeCtx(fetch): ToolContext`

- [ ] **Step 1: Write failing tests:**

```ts
it("registers every tool with a unique snake_case name", ...)          // names match /^[a-z_]+$/, no duplicates
it("marks every tool except disconnect read only", ...)
it("getOrList with id calls /path/:id and unwraps singularKey", ...)
it("getOrList accepts a resource URL as id", ...)                      // id "https://api.freeagent.com/v2/bills/9" -> GET /bills/9
it("converts thrown FreeAgentError into isError result", ...)          // 403 -> isError true, text contains "permission"
it("disconnect calls revokeOwnGrant and confirms", ...)
```

- [ ] **Step 2: Run** `npx vitest run test/tools`. Expected: FAIL.
- [ ] **Step 3: Implement.** `disconnect` description: "Disconnect this MCP client from FreeAgent. Deletes the stored FreeAgent sign-in for this connection; FreeAgent data is not changed. You will need to sign in again to use these tools."
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat: add tool framework and MCP server builder`.

### Endpoint reference for Tasks 5 to 7

Paths are relative to the API base. Before implementing each tool, open its FreeAgent docs page (`https://dev.freeagent.com/docs/<slug>`) and confirm the path, collection key and filters. Where the docs differ, follow the docs, drop unsupported filters, and note it in the commit message. Each tool's description names the minimum FreeAgent access level from its docs page.

| Tool | Path(s) | Selector param |
| --- | --- | --- |
| `company` | `/company`, `/users/me`, `/company/business_categories`, `/company/tax_timeline` | `section`: `details` (default), `me`, `business_categories`, `tax_timeline` |
| `users` | `/users` | |
| `contacts` | `/contacts` | |
| `projects` | `/projects`, `/tasks` | `kind`: `projects` (default), `tasks` |
| `timeslips` | `/timeslips` | |
| `invoices` | `/invoices`, `/recurring_invoices` | `kind`: `one_off` (default), `recurring` |
| `estimates` | `/estimates` | |
| `credit_notes` | `/credit_notes`, `/credit_note_reconciliations` | `kind`: `credit_notes` (default), `reconciliations` |
| `bills` | `/bills` | |
| `expenses` | `/expenses` | |
| `bank_accounts` | `/bank_accounts`, `/bank_feeds` | `kind`: `accounts` (default), `feeds` |
| `bank_transactions` | `/bank_transactions` | |
| `bank_transaction_explanations` | `/bank_transaction_explanations` | |
| `attachments` | `/attachments/:id` | |
| `categories` | `/categories` | |
| `accounting_reports` | `/accounting/profit_and_loss/summary`, `/accounting/balance_sheet`, `/accounting/trial_balance/summary`, `/cashflow` | `report` (required) |
| `accounting_transactions` | `/accounting/transactions`, `/journal_sets` | `kind`: `transactions` (default), `journal_sets` |
| `tax` | `/vat_returns`, `/sales_tax_periods`, `/corporation_tax_returns`, `/users/:user/self_assessment_returns`, MTD income tax and final accounts reports per docs | `kind` (required), `user` |
| `payroll` | `/payroll/:year`, `/payroll/:year/:period`, `/payroll_profiles/:year` | `kind`, `year`, `period`, `user` |
| `assets_and_stock` | capital assets, capital asset types, depreciation profiles, stock items, price list items, hire purchases, properties | `kind` (required) |
| `reference_data` | currencies, CIS bands, CIS settings, tracking groups, email addresses, notes | `kind` (required); notes also need `contact` or `project` |

Filters (`view`, `contact`, `project`, `user`, `task`, `sort`, `bank_account`, dates) are plain strings or IDs passed through `toId` where they reference a resource; FreeAgent expects resource URLs for `contact`, `project`, `user`, `task` and `bank_account` filters, so tools convert IDs with `toResourceUrl`. `view` is a string whose description lists the documented values.

### Task 5: Company, people and sales tools

**Files:**
- Create: `src/tools/company.ts`, `users.ts`, `contacts.ts`, `projects.ts`, `timeslips.ts`, `invoices.ts`, `estimates.ts`, `credit_notes.ts`; `test/tools/sales.test.ts`
- Modify: `src/tools/registry.ts`

**Interfaces:**
- Consumes: `ToolDef`, `getOrList`, zod fragments, `mockFreeAgent`, `makeCtx` (Task 4); `toResourceUrl` (Task 2)
- Produces: eight `ToolDef` exports named after the tool (`companyTool`, `usersTool`, ...), registered in `tools`.

- [ ] **Step 1: Write failing tests** asserting the exact request each tool makes:

```ts
it("invoices lists recurring with contact as URL", ...)  // {kind:"recurring", contact:"12"} -> GET /recurring_invoices?contact=https://api.sandbox.freeagent.com/v2/contacts/12&per_page=100&page=1
it("invoices passes view and dates", ...)               // {view:"overdue", from_date:"2026-01-01"} -> view=overdue&from_date=2026-01-01
it("invoices rejects a bad date", ...)                  // from_date:"01/01/2026" -> schema error
it("projects kind tasks requires no project but passes it", ...)
it("company section me calls /users/me", ...)
it("contacts 403 says permission", ...)                 // isError, text contains "permission"
it("credit_notes reconciliations path", ...)
```

- [ ] **Step 2: Run** `npx vitest run test/tools/sales.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the eight tools per the endpoint reference.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat: add company, contact, project and sales read tools`.

### Task 6: Purchases and banking tools

**Files:**
- Create: `src/tools/bills.ts`, `expenses.ts`, `bank_accounts.ts`, `bank_transactions.ts`, `bank_transaction_explanations.ts`, `attachments.ts`, `categories.ts`; `test/tools/banking.test.ts`
- Modify: `src/tools/registry.ts`

**Interfaces:**
- Consumes: as Task 5; `FreeAgentClient.list` with `filter` and `maxPages` (Task 3)
- Produces: seven `ToolDef` exports, registered.

- [ ] **Step 1: Write failing tests:**

```ts
it("bank_transactions requires bank_account", ...)                 // missing -> schema error
it("bank_transactions passes view unexplained and last_uploaded", ...)
it("explanations has_attachment false keeps empty attachments only", ...) // 3 records, attachments [], [{url}], undefined -> 2 kept
it("explanations has_attachment stops at maxPages 20 and reports scanned", ...) // every page full, no matches -> truncated true, scanned 2000, hint present
it("explanations without has_attachment uses plain paging", ...)
it("attachments requires id and keeps content_src", ...)
it("list results drop content_src fields from nested attachments", ...)
it("categories returns grouped categories in one call", ...)       // no paging params
it("bills passes nested_bill_items=true", ...)
```

- [ ] **Step 2: Run** `npx vitest run test/tools/banking.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `has_attachment` uses `list` with a filter on `(attachments ?? []).length > 0` and `maxPages: 20`; its description says it scans up to 2,000 explanations and that a date range makes it faster. `categories` calls `get("/categories")` and returns the body unchanged, with an optional `group` param selecting one key. The trim function for list results removes `content_src`, `content_src_medium`, `content_src_small` and `expires_at` from any nested attachment objects.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat: add bill, expense, banking, attachment and category read tools`.

### Task 7: Accounting, tax, payroll and reference tools

**Files:**
- Create: `src/tools/accounting_reports.ts`, `accounting_transactions.ts`, `tax.ts`, `payroll.ts`, `assets_and_stock.ts`, `reference_data.ts`; `test/tools/accounting.test.ts`
- Modify: `src/tools/registry.ts`

**Interfaces:**
- Consumes: as Task 5
- Produces: six `ToolDef` exports, registered. After this task `tools.length` is 22 (21 FreeAgent tools plus `disconnect`).

- [ ] **Step 1: Write failing tests:**

```ts
it("accounting_reports profit_and_loss passes dates", ...)
it("accounting_reports requires report", ...)
it("tax self_assessment requires user", ...)               // kind self_assessment_returns without user -> isError explaining user is needed
it("payroll period requires year", ...)
it("reference_data notes requires contact or project", ...)
it("assets_and_stock kind stock_items path", ...)
it("registry has 22 tools", ...)
```

- [ ] **Step 2: Run** `npx vitest run test/tools/accounting.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** per the endpoint reference. Report tools return the FreeAgent body unchanged (no paging).
- [ ] **Step 4: Run** `npm test`. Expected: all PASS.
- [ ] **Step 5: Commit** `feat: add accounting, tax, payroll, asset and reference read tools`.

### Task 8: FreeAgent sign-in, consent and token refresh

**Files:**
- Create: `src/auth/types.ts`, `src/auth/freeagent-oauth.ts`, `src/auth/allowlist.ts`, `src/auth/state.ts`, `src/auth/consent.ts`, `src/auth/handler.ts`, `src/auth/token-exchange.ts`; `test/auth/*.test.ts`

**Interfaces:**
- Consumes: `authorizeUrl`, `tokenUrl`, `apiBase`, `parseFreeAgentEnv` (Task 2); `FreeAgentClient` (Task 3)
- Produces:
  - `interface Env { OAUTH_KV: KVNamespace; OAUTH_PROVIDER: OAuthHelpers; FREEAGENT_CLIENT_ID: string; FREEAGENT_CLIENT_SECRET: string; COOKIE_ENCRYPTION_KEY: string; ALLOWED_FREEAGENT_EMAILS?: string; ALLOW_ANY_FREEAGENT_USER?: string; FREEAGENT_ENV?: string; PUBLIC_URL: string }`
  - `interface GrantProps { accessToken: string; refreshToken: string; expiresAt: number; email: string; userUrl: string; access: "read"; grantVersion: 1 }`
  - `freeagent-oauth.ts`: `buildFreeAgentAuthorizeUrl(env: Env, state: string): string`; `exchangeCode(env: Env, code: string, fetchFn?): Promise<FreeAgentTokens>`; `refreshFreeAgentTokens(env: Env, refreshToken: string, fetchFn?): Promise<FreeAgentTokens>` where `FreeAgentTokens = { accessToken; refreshToken; expiresAt }`; throws `UpstreamAuthError { kind: "invalid_grant" | "temporary" }`
  - `allowlist.ts`: `checkAccess(env: Env, email: string): { allowed: true } | { allowed: false; reason: "not_configured" | "not_listed" }`
  - `state.ts`: `saveState(env, oauthReqInfo): Promise<{ state: string; cookie: string }>` (KV key `state:<uuid>`, TTL 600 s; cookie is an HMAC of the state using `COOKIE_ENCRYPTION_KEY`, `HttpOnly; Secure; SameSite=Lax; Path=/callback; Max-Age=600`), `consumeState(env, state, cookieHeader): Promise<AuthRequest | null>` (single use; deletes the key)
  - `consent.ts`: `renderConsent(opts: { clientName: string; formAction: string; privacyUrl: string }): Response`
  - `handler.ts`: `defaultHandler: ExportedHandler<Env>` serving `GET /authorize` (consent page), `POST /authorize` (save state, redirect to FreeAgent), `GET /callback` (consume state, exchange code, fetch `/users/me`, check access, `completeAuthorization` with `scope: ["read"]`, `props: GrantProps`, `userId: email`), `GET /` (short plain text pointing to the repo)
  - `token-exchange.ts`: `tokenExchangeCallback(options, env): Promise<{ accessTokenProps?: GrantProps; newProps?: GrantProps; accessTokenTTL?: number } | void>`

- [ ] **Step 1: Write failing tests:**

```ts
// allowlist
expect(checkAccess(env({ ALLOWED_FREEAGENT_EMAILS: " Me@Example.com , b@x.io " }), "me@example.COM ")).toEqual({ allowed: true });
expect(checkAccess(env({ ALLOWED_FREEAGENT_EMAILS: "" }), "a@b.c")).toEqual({ allowed: false, reason: "not_configured" });
expect(checkAccess(env({ ALLOW_ANY_FREEAGENT_USER: "true" }), "a@b.c")).toEqual({ allowed: true });
expect(checkAccess(env({ ALLOW_ANY_FREEAGENT_USER: "yes" }), "a@b.c").allowed).toBe(false);
// oauth
it("authorize URL has client_id, response_type=code, redirect_uri PUBLIC_URL/callback, state", ...)
it("token requests use Basic auth and form body", ...)
it("400 invalid_grant from FreeAgent -> UpstreamAuthError invalid_grant", ...)
it("5xx or network error -> UpstreamAuthError temporary", ...)
// state
it("state is single use", ...)
it("state with wrong cookie is rejected", ...)
// callback
it("callback refuses a non-allowlisted user with 403 and stores no grant", ...)
it("callback completes authorization with read scope and GrantProps", ...)
// consent
it("consent page says unofficial, read-only, not stored, escapes client name", ...)  // clientName "<script>" rendered escaped
// token exchange
it("refresh grant refreshes upstream when expiresAt is within 5 minutes and returns newProps", ...)
it("refresh grant keeps props when upstream token is still fresh", ...)
it("access token TTL is upstream remaining lifetime minus 300 s", ...)
it("invalid_grant upstream throws OAuthError invalid_grant", ...)
it("temporary upstream failure throws OAuthError temporarily_unavailable", ...)
```

- [ ] **Step 2: Run** `npx vitest run test/auth`. Expected: FAIL.
- [ ] **Step 3: Implement.** Use the library's `parseAuthRequest`, `lookupClient` and `completeAuthorization` on `env.OAUTH_PROVIDER`, and its `OAuthError`, as the current workers-oauth-provider docs (`docs/upstream-sign-in.md`) describe. Consent copy must include: the client name; "read-only access to your FreeAgent account"; "mcp-for-freeagent is an unofficial project and is not affiliated with or endorsed by FreeAgent"; "Your data is fetched from FreeAgent when a tool runs and is not stored"; a link to `docs/privacy.md` on GitHub.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat: add FreeAgent sign-in, consent page and token refresh`.

### Task 9: Worker entry and MCP endpoint

**Files:**
- Create/replace: `src/index.ts`; `test/worker.test.ts`

**Interfaces:**
- Consumes: `defaultHandler`, `tokenExchangeCallback`, `Env`, `GrantProps` (Task 8); `buildMcpServer`, `ToolContext` (Task 4); `FreeAgentClient` (Task 3); `parseFreeAgentEnv` (Task 2)
- Produces: the Worker default export.

- [ ] **Step 1: Write failing tests** using `SELF.fetch` from `cloudflare:test`:

```ts
it("serves OAuth authorization server metadata with scope read", ...)  // /.well-known/oauth-authorization-server -> scopes_supported contains "read"
it("serves protected resource metadata for /mcp", ...)
it("rejects /mcp without a token with 401 and WWW-Authenticate", ...)
it("GET / returns the project pointer", ...)
```

- [ ] **Step 2: Run** `npx vitest run test/worker.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** `new OAuthProvider({ apiRoute: "/mcp", apiHandler, defaultHandler, authorizeEndpoint: "/authorize", tokenEndpoint: "/token", clientRegistrationEndpoint: "/register", scopesSupported: ["read"], refreshTokenTTL: 90 * 24 * 3600, tokenExchangeCallback })`, enabling Client ID Metadata Documents if the installed version supports it. `apiHandler` builds a `FreeAgentClient` from `ctx.props.accessToken` and `parseFreeAgentEnv(env.FREEAGENT_ENV)`, a `ToolContext` whose `revokeOwnGrant` revokes the current grant through `env.OAUTH_PROVIDER` (look up the grant ID from the auth context as the library documents), then serves `buildMcpServer(ctx)` with `createMcpHandler`.
- [ ] **Step 4: Run** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Manual check.** `npm run dev` with a local config pointing at the FreeAgent sandbox; connect with MCP Inspector (`npx @modelcontextprotocol/inspector`), sign in, and call `company`, `bank_accounts` and `disconnect`. Expected: data from the sandbox account, then 401 after disconnect.
- [ ] **Step 6: Commit** `feat: wire OAuth provider and MCP endpoint`.

### Task 10: Deployment workflow and documentation

**Files:**
- Create: `scripts/generate-wrangler-config.mjs`, `test/scripts/generate-config.test.ts`, `.github/workflows/deploy.yml`, `docs/self-hosting.md`, `docs/privacy.md`, `SECURITY.md`
- Modify: `README.md`, `package.json` (script `config:generate`)

**Interfaces:**
- Produces: `generateConfig(base: object, vars: { WORKER_NAME: string; OAUTH_KV_ID: string; PUBLIC_URL: string; FREEAGENT_ENV: string }): object`, exported from the script, which also writes `wrangler.generated.jsonc` when run directly. Reads the base `wrangler.jsonc` with a JSONC-tolerant parser.

- [ ] **Step 1: Write failing tests:**

```ts
it("replaces name, KV id and vars", ...)
it("throws naming the missing variable", ...)            // missing OAUTH_KV_ID -> error message contains "OAUTH_KV_ID"
it("rejects FREEAGENT_ENV other than production or sandbox", ...)
it("rejects PUBLIC_URL that is not https", ...)
it("never emits ALLOWED_FREEAGENT_EMAILS as a var", ...)
```

- [ ] **Step 2: Run** `npx vitest run test/scripts`. Expected: FAIL.
- [ ] **Step 3: Implement** the script.
- [ ] **Step 4: Run** the tests. Expected: PASS.
- [ ] **Step 5: Write `deploy.yml`.** Triggers `push` to `main` and `workflow_dispatch`; `concurrency: deploy-production`; job `environment: production`; `permissions: contents: read`; steps: checkout, setup-node 22, `npm ci`, `npm test`, `npm run config:generate` with `env` from `vars.WORKER_NAME`, `vars.OAUTH_KV_ID`, `vars.PUBLIC_URL`, `vars.FREEAGENT_ENV`, then `cloudflare/wrangler-action` (SHA pinned) with `apiToken: ${{ secrets.CLOUDFLARE_API_TOKEN }}`, `accountId: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}`, `command: deploy -c wrangler.generated.jsonc`. No Worker secrets pass through Actions.
- [ ] **Step 6: Write the docs.**
  - `docs/self-hosting.md`: register a FreeAgent app (redirect URI `<PUBLIC_URL>/callback`, sandbox first); create the KV namespace; `wrangler secret put` for `FREEAGENT_CLIENT_ID`, `FREEAGENT_CLIENT_SECRET`, `COOKIE_ENCRYPTION_KEY` (with a generation command) and `ALLOWED_FREEAGENT_EMAILS`; create the Cloudflare API token with the Workers edit permissions Cloudflare's CI/CD docs list; set up the GitHub `production` environment limited to `main` with the two secrets and four variables; the sandbox end-to-end checklist from Task 9 Step 5; switching to production; adding the server URL (`<PUBLIC_URL>/mcp`) to Claude as a custom connector.
  - `docs/privacy.md`: what is stored (the encrypted OAuth grant containing FreeAgent tokens and the user's email), where (Cloudflare KV for the deployment's owner), how long (until disconnect, 90 days unused, or revocation in FreeAgent), what is not stored (any FreeAgent accounting data), and that data returned by tools goes to the user's MCP client and its AI provider.
  - `SECURITY.md`: report vulnerabilities through GitHub private vulnerability reporting.
  - `README.md`: what it is, the unofficial notice and FreeAgent attribution, tool list (one line each), "Use it" pointing to self-hosting, local development, licence.
- [ ] **Step 7: Check docs prose** with `grep -rnP "[\x{2013}\x{2014}]" README.md docs SECURITY.md`. Expected: no output.
- [ ] **Step 8: Commit** `feat: add deploy workflow, config generation and docs`.
