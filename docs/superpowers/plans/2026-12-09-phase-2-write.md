# Phase 2 Write Tools Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add ten opt-in write tools (contacts, categories, bills, expenses, bank transaction explanations, attachments) that only connections granted write access can see or call.

**Architecture:** `FreeAgentClient` gains `post` and `put` with write-specific error handling. Write access is a second OAuth scope chosen on the consent page and recorded in grant props; the API handler computes `canWrite` per request and `buildMcpServer` registers write tools only when it is true. Write tools live in `src/tools/write/`, separate from read tools.

**Tech Stack:** TypeScript 6, Cloudflare Workers, `@cloudflare/workers-oauth-provider` 1.4.1, `@modelcontextprotocol/server` 2.4.0, zod 4, Vitest 5 with `@cloudflare/vitest-plugin`.

**Spec:** `docs/superpowers/specs/2026-12-09-phase-2-write-design.md` (builds on `docs/superpowers/specs/2026-12-09-freeagent-mcp-design.md`).

## Global Constraints

- No em dash (U+2014) or en dash (U+2013) anywhere: code, comments, tool descriptions, docs, commit messages. Ranges are written "10 to 20".
- No personal use cases in any file, comment, test name, commit or doc.
- Never log tokens, props, request bodies or response bodies. Error messages shown to users are fixed copy, except FreeAgent validation messages extracted as specified in Task 1.
- Never send `_destroy` to FreeAgent. Never call any `DELETE` endpoint. Never use the `PUT /bank_transaction_explanations/:id/attachments` form.
- `ENABLE_WRITE_TOOLS` enables writes only when exactly the string `"true"`; anything else means off.
- Write access requires all three: `ENABLE_WRITE_TOOLS` on, grant scope includes `"write"`, props `access === "write"`.
- Attachments: decoded size at most 1,048,576 bytes; content types `application/pdf`, `image/png`, `image/jpeg`, `image/gif`.
- Write tool annotations: `readOnlyHint: false`, `destructiveHint: false`; `idempotentHint: true` only for `update_contact`, `update_expense`, `update_bank_transaction_explanation`; `false` for every other write tool.
- Writes are never retried except a 429 under the existing rule (Retry-After of 5 seconds or less, once).
- Do not use `sed -i` (it left stray `*.ts-E` files in phase 1). Use the editor tools.
- Version becomes `0.2.0`.
- Commit attribution line: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A client asks for `scope=read write` in the authorize URL, but the person picks Read-only.** The grant must be read-only: `approveConsent` is always given an explicit scope list, never the client's. (Task 3 test.)
2. **Token refresh of a write grant** must keep `access: "write"` and the `write` scope; a read grant must stay read. (Task 3 test.)
3. **The operator turns `ENABLE_WRITE_TOOLS` off while a client has a cached tool list** and calls a write tool by name. The call must be refused without calling FreeAgent. (Task 2 test.)
4. **Models often wrap base64 in newlines or send numbers for money and IDs.** Whitespace is stripped from base64 before checks; numeric money, rates and IDs are converted to strings. (Tasks 4 and 5 tests.)
5. **An `update_bill` item `url` pointing at another host or not a URL** must be refused before any request. (Task 6 test.)

---

## File Structure

- Modify `src/freeagent/errors.ts`: new kinds `validation` and `outcome_unknown`; optional detail on `FreeAgentError`.
- Modify `src/freeagent/client.ts`: `post`, `put`, validation-message extraction, write error rules, `Location` fallback.
- Modify `test/helpers/mock-freeagent.ts`: record method and JSON body; method-specific routes; `makeCtx` options.
- Modify `src/auth/types.ts`, `src/config.ts`, `src/api-handler.ts`, `src/index.ts`, `src/mcp.ts`, `src/tools/types.ts`: access plumbing.
- Modify `src/auth/consent.ts`, `src/auth/handler.ts`: consent choice and scoped grant.
- Modify `scripts/generate-wrangler-config.mjs`, `wrangler.jsonc`, `.github/workflows/deploy.yml`: the switch.
- Modify `src/tools/common.ts`: export `hasAttachment` (moved from `bank_transaction_explanations.ts`).
- Create `src/tools/write/fields.ts`: shared zod fields and helpers for write tools.
- Create `src/tools/write/attachment.ts`: attachment schema and conversion.
- Create `src/tools/write/contacts.ts`, `categories.ts`, `bills.ts`, `expenses.ts`, `explanations.ts`, `attach_file.ts`.
- Create `src/tools/write/registry.ts`: `writeTools` array.
- Tests: `test/freeagent/client.test.ts` (extend), `test/auth/consent.test.ts`, `test/auth/handler.test.ts`, `test/auth/token-exchange.test.ts` (extend), `test/worker.test.ts` (extend), `test/scripts/generate-config.test.ts` (extend), new `test/tools/write/*.test.ts`.
- Docs: `README.md`, `docs/self-hosting.md`, `docs/privacy.md`, `SECURITY.md`, `src/version.ts`, `package.json`.

---

### Task 1: Client writes and write errors

**Files:**
- Modify: `src/freeagent/errors.ts`, `src/freeagent/client.ts`, `test/helpers/mock-freeagent.ts`
- Test: `test/freeagent/client.test.ts`

**Interfaces:**
- Produces:
  - `FreeAgentErrorKind` adds `"validation" | "outcome_unknown"`.
  - `new FreeAgentError(kind, status, retryAfterSeconds?, network?, detail?: string)`.
  - `FreeAgentClient.post<T>(path: string, body: unknown): Promise<T>` and `put<T>(path: string, body: unknown): Promise<T>`, returning the parsed response body.
  - `validationDetail(body: unknown): string | undefined` exported from `client.ts`.
  - Mock: `mockFreeAgent(routes)` returns `{ fetch, calls: URL[], requests: { method: string; url: URL; body: unknown }[] }`. A route key may be `"/path"` (any method) or `"POST /path"` / `"PUT /path"` (method-specific, checked first). A function route receives `(url: URL, init?: RequestInit)`.
  - Mock: `makeCtx(fetchImpl, opts?: { canWrite?: boolean; userUrl?: string })` (fields added in Task 2; add the parameter now and ignore it until then if needed).

- [ ] **Step 1: Write the failing tests** in `test/freeagent/client.test.ts`:
  - `post sends JSON with method POST, Content-Type application/json, bearer token and user agent, and returns the parsed body`.
  - `put sends method PUT to the record path`.
  - `a 422 with {"errors":{"error":{"message":"Reference has already been taken"}}} throws kind validation with message "FreeAgent rejected the change: Reference has already been taken"`.
  - `validationDetail handles errors as an array of {message}, as {field: [strings]}, and as a plain string`, joining distinct messages with "; ".
  - `validationDetail caps the joined text at 500 characters, ending with "..."`, and returns `undefined` when there is no `errors` field.
  - `a 422 with no extractable message falls back to the bad_request copy` (`messageFor("bad_request", 422)`).
  - `a 500 on post throws kind outcome_unknown with message "FreeAgent did not confirm the change (status 500). It may or may not have been made: check with the matching read tool before trying again." and fetch is called once`.
  - `a network error on post throws outcome_unknown with "(no response)" in place of "(status N)" and is not retried`.
  - `a 429 with Retry-After 2 on post is retried once` (existing rule).
  - `a 201 with an empty body and a Location on the API host is followed with a GET and that body is returned`; `a Location on another host throws upstream`.
  - `get still maps 422 to the fixed bad_request copy` (reads unchanged).

- [ ] **Step 2: Run** `npx vitest run test/freeagent/client.test.ts`. Expected: new tests FAIL.

- [ ] **Step 3: Implement.** Refactor the private `request` into `request(method, path, query?, body?)`. For `GET` keep today's behaviour exactly. For `POST`/`PUT`: 400 or 422 reads the body (if JSON) and throws `validation` with `validationDetail(body)`, or `bad_request` when it returns `undefined`; status 500 and above, and network errors, throw `outcome_unknown`; other statuses map as today. Messages: `validation` is `FreeAgent rejected the change: ${detail}`; `outcome_unknown` is the text in Step 1. `validationDetail` walks `body.errors` (depth at most 5, at most 20 strings), collects strings (object values, array items, `message` fields), drops duplicates, joins with "; ", and truncates to 497 characters plus "...". Extend the mock as in Interfaces.

- [ ] **Step 4: Run** `npm test`. Expected: all pass (existing tests use `calls`, which is kept).

- [ ] **Step 5: Commit** `feat: add write requests to the FreeAgent client`.

---

### Task 2: Write access plumbing and the switch

**Files:**
- Modify: `src/auth/types.ts`, `src/config.ts`, `src/tools/types.ts`, `src/mcp.ts`, `src/api-handler.ts`, `src/index.ts`, `scripts/generate-wrangler-config.mjs`, `wrangler.jsonc`, `.github/workflows/deploy.yml`, `test/helpers/mock-freeagent.ts`
- Create: `src/tools/write/registry.ts` (exports `writeTools: ToolDef<any>[] = []`, filled by later tasks)
- Test: `test/worker.test.ts`, `test/scripts/generate-config.test.ts`, `test/tools/framework.test.ts`

**Interfaces:**
- Produces:
  - `Env.ENABLE_WRITE_TOOLS?: string`.
  - `GrantProps.access: "read" | "write"`; `isGrantProps` accepts both; `grantVersion` stays `1`.
  - `Config.writeEnabled: boolean` from `readConfig` (`env.ENABLE_WRITE_TOOLS === "true"`).
  - `ToolContext` adds `canWrite: boolean` and `userUrl: string`.
  - `ToolDef` adds optional `write?: true`; `annotations` adds optional `idempotentHint?: boolean`.
  - `WRITE_SCOPE = "write"` exported from `api-handler.ts` next to `SCOPE`.
  - `buildMcpServer(ctx)` registers `tools`, plus `writeTools` when `ctx.canWrite`. Write tools are registered with `z.strictObject(tool.inputSchema)` so unknown fields are rejected; read tools keep `z.object`.
  - `runTool` returns `errorResult(new InvalidInputError("Write access is not enabled for this connection."))` without calling the handler when `tool.write && !ctx.canWrite`.

- [ ] **Step 1: Write failing tests.**
  - `framework.test.ts`: `runTool refuses a write tool when canWrite is false and makes no FreeAgent request` (use a stub `ToolDef` with `write: true`); `buildMcpServer lists write tools only when canWrite` (stub `writeTools` via a test-only tool, or assert on the registration count with a temporary stub; builder's choice).
  - `worker.test.ts` (use the existing `obtainToken(props, scope)` and the configuration-override pattern in "Worker configuration errors"):
    - `a write grant with ENABLE_WRITE_TOOLS "true" lists 22 read tools plus every write tool`.
    - `a read grant with the switch on lists only the 22 read tools`.
    - `a write grant with the switch off lists only the 22 read tools`.
    - `a grant with access "write" but only the read scope lists only the 22 read tools`.
    - `existing phase 1 props ({access: "read", grantVersion: 1}) still work`.
    - `metadata advertises scopes_supported ["read", "write"]`.
  - `generate-config.test.ts`: `ENABLE_WRITE_TOOLS unset or empty (an unset GitHub variable arrives as an empty string) becomes "false"`, `"true" and "false" pass through`, `any other value throws "ENABLE_WRITE_TOOLS must be \"true\" or \"false\""`.

- [ ] **Step 2: Run** `npm test`. Expected: new tests FAIL.

- [ ] **Step 3: Implement.** `api-handler.ts` computes `canWrite = writeEnabled && ctx.auth.scope.includes(WRITE_SCOPE) && props.access === "write"` and passes `canWrite` and `props.userUrl` into `ToolContext`. `index.ts` sets `scopesSupported: [SCOPE, WRITE_SCOPE]`, `requiredScopes` unchanged. `wrangler.jsonc` vars gain `"ENABLE_WRITE_TOOLS": "false"`. The generator accepts optional `ENABLE_WRITE_TOOLS` and writes it into `vars`. `deploy.yml` passes `ENABLE_WRITE_TOOLS: ${{ vars.ENABLE_WRITE_TOOLS }}` beside `FREEAGENT_ENV`. `makeCtx` sets `canWrite` (default `false`) and `userUrl` (default `https://api.sandbox.freeagent.com/v2/users/1`).

- [ ] **Step 4: Run** `npm test && npm run typecheck && npm run lint`. Expected: all pass.

- [ ] **Step 5: Commit** `feat: gate write tools on a deployment switch and the grant's scope`.

---

### Task 3: Consent choice and scoped grants

**Files:**
- Modify: `src/auth/consent.ts`, `src/auth/handler.ts`
- Test: `test/auth/consent.test.ts`, `test/auth/handler.test.ts`, `test/auth/token-exchange.test.ts`

**Interfaces:**
- Consumes: `Config.writeEnabled`, `WRITE_SCOPE` (Task 2).
- Produces: `ConsentOptions.offerWrite: boolean`. Form field `access` with values `read` and `write`.

- [ ] **Step 1: Write failing tests.**
  - `consent.test.ts`:
    - `without offerWrite the page is unchanged: heading "Allow X read-only access to your FreeAgent account?" and no access field`.
    - `with offerWrite the heading is "Allow X access to your FreeAgent account?", two radios named access, read checked by default`.
    - `with offerWrite the page contains "create and change bills, expenses, contacts and categories, explain bank transactions and attach files" and "It cannot delete anything, send emails, file returns or make payments."`.
  - `handler.test.ts` (real library helpers):
    - `with the switch on and access=write, the grant has scope ["read","write"] and props.access "write"`.
    - `with access=read, the grant has scope ["read"] and access "read"`.
    - `when the client requested scope "read write" and the person chose read, the grant is read-only` (Review Focus 1).
    - `with the switch off, access=write is ignored and the grant is read-only`.
    - `an access value other than read or write returns the "Cannot continue" page`.
    - `a missing access field means read`.
  - `token-exchange.test.ts`: `refreshing a write grant keeps access "write"`; `refreshing a read grant keeps access "read"` (Review Focus 2).

- [ ] **Step 2: Run** `npx vitest run test/auth`. Expected: new tests FAIL.

- [ ] **Step 3: Implement.** `showConsent` passes `offerWrite: readConfig(env).writeEnabled`. `submitConsent` reads `access` (missing means `read`; values other than `read`/`write` give the error page) and always calls `oauth.approveConsent(request, handle, { scope })` with `["read","write"]` only when the switch is on and `access === "write"`, otherwise `["read"]`. `callback` derives `access` from `original.scope.includes("write") && writeEnabled` and passes matching `scope` to `completeAuthorization` and `access` in props. The radio copy: "Read-only" and "Read and write". Under the write radio: "Can also create and change bills, expenses, contacts and categories, explain bank transactions and attach files. It cannot delete anything, send emails, file returns or make payments." The existing read-only paragraph becomes "If you allow this, X will get the access you choose through this server." when `offerWrite`.

- [ ] **Step 4: Run** `npm test`. Expected: all pass.

- [ ] **Step 5: Commit** `feat: let the person choose read or read and write access on consent`.

---

### Task 4: Shared write fields, contacts and categories

**Files:**
- Create: `src/tools/write/fields.ts`, `src/tools/write/contacts.ts`, `src/tools/write/categories.ts`
- Modify: `src/tools/write/registry.ts`
- Test: `test/tools/write/contacts.test.ts`, `test/tools/write/categories.test.ts`

**Interfaces:**
- Produces (`fields.ts`):
  - `money()`: zod; accepts a number or a string matching `^-?\d+(\.\d{1,2})?$`; outputs a string.
  - `rate()`: zod; number or string matching `^\d+(\.\d+)?$`; outputs a string.
  - `date()`: zod string `YYYY-MM-DD`.
  - `ref(ctx, collection, value, label): string` (wraps `resourceFilter`, throws `InvalidInputError` on a bad value; returns `undefined` for `undefined`).
  - `requireSomeField(args: Record<string, unknown>, keys: string[]): void` throws `InvalidInputError("Give at least one field to change.")` when none of `keys` is defined.
  - `recordResult(body: unknown, key: string): ToolResult` returns `jsonResult(trimNestedAttachments(body[key] ?? body))`.
  - `WRITE_CREATE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false }`, `WRITE_UPDATE = { ...WRITE_CREATE, idempotentHint: true }`.
- Produces tools: `createContactTool`, `updateContactTool`, `createCategoryTool`, each with `write: true`.

- [ ] **Step 1: Write failing tests.**
  - `create_contact posts {"contact": {...}} to /contacts and returns the created contact` (assert `requests[0].method`, path and body).
  - `create_contact with neither organisation_name nor both names returns "Give organisation_name, or both first_name and last_name." and makes no request`.
  - `update_contact puts only the given fields to /contacts/:id`; `accepts status Hidden`; `with no fields returns "Give at least one field to change."`.
  - `create_contact rejects an unknown field` (parse with `z.strictObject(tool.inputSchema)`).
  - `default_payment_terms_in_days given as a number is sent as a number`; `money() turns 12.5 into "12.5"` (unit test on fields).
  - `create_category posts {"category": {description, nominal_code, category_group}}`.
  - `create_category with nominal_code 050 in income returns "nominal_code for income must be between 001 and 049." and makes no request`; one passing case per group at each range boundary.
  - `create_category with tax_reporting_name for income returns "tax_reporting_name, allowable_for_tax and auto_sales_tax_rate apply only to cost_of_sales and admin_expenses."`.
  - `annotations match WRITE_CREATE / WRITE_UPDATE and descriptions contain no em or en dash`.

- [ ] **Step 2: Run** `npx vitest run test/tools/write`. Expected: FAIL.

- [ ] **Step 3: Implement** the fields and tools. Contact fields: `organisation_name`, `first_name`, `last_name`, `email`, `billing_email`, `phone_number`, `mobile`, `address1`, `address2`, `address3`, `town`, `region`, `postcode`, `country`, `contact_name_on_invoices` (boolean), `default_payment_terms_in_days` (integer 0 to 365), `locale`, `sales_tax_registration_number`, `charge_sales_tax` (`Auto`, `Always`, `Never`); update adds `id` (required) and `status` (`Active`, `Hidden`). Category groups and ranges: income 001 to 049, cost_of_sales 096 to 199, admin_expenses 200 to 399, current_assets 671 to 720, liabilities 731 to 780, equities 921 to 960. Descriptions say what changes, that the tool cannot delete, and which read tool finds IDs. Add the three tools to `writeTools`.

- [ ] **Step 4: Run** `npm test && npm run typecheck && npm run lint`. Expected: pass.

- [ ] **Step 5: Commit** `feat: add contact and category write tools`.

---

### Task 5: Attachments and attach_file

**Files:**
- Create: `src/tools/write/attachment.ts`, `src/tools/write/attach_file.ts`
- Modify: `src/tools/common.ts` (export `hasAttachment(record: unknown): boolean`, moved from `bank_transaction_explanations.ts`, which then imports it), `src/tools/write/registry.ts`
- Test: `test/tools/write/attachment.test.ts`

**Interfaces:**
- Produces:
  - `attachmentInput`: `z.strictObject({ file_name, content_type: enum of the four types, data: string, description?: string })`.
  - `toFreeAgentAttachment(input): { data, file_name, content_type, description? }`: strips all whitespace from `data`, then checks `^[A-Za-z0-9+/]*={0,2}$` and length divisible by 4 (else `InvalidInputError("The file data is not valid base64.")`), then decoded size `len * 3 / 4 - padding` at most 1,048,576 (else `InvalidInputError("The file is larger than 1 MB, the most this server accepts.")`). `application/pdf` is sent as `application/x-pdf` (the FreeAgent docs' value; confirmed or corrected in the manual check).
  - `assertNoAttachment(ctx, kind: "bill" | "expense", id: string): Promise<void>`: GETs the record and throws `InvalidInputError("That ${kind} already has an attachment. This server never replaces attachments; remove the existing one in FreeAgent first if it should be replaced.")` when `hasAttachment` is true.
  - `attachFileTool` (`attach_file`): input `target` (`bill`, `expense`, `bank_transaction_explanation`), `id`, `file: attachmentInput`. Bill or expense: `assertNoAttachment`, then `PUT /bills/:id` `{"bill": {"attachment": ...}}` (or expense). Explanation: `POST /bank_transaction_explanations/:id/attachments` `{"attachments": [ ... ]}`. Returns the updated record (or the attachments list for explanations).

- [ ] **Step 1: Write failing tests.**
  - `base64 wrapped in newlines and spaces is accepted and sent without whitespace` (Review Focus 4).
  - `invalid characters, and length not divisible by 4, are refused with the base64 message`.
  - `exactly 1,048,576 decoded bytes is accepted; one byte more is refused` (build data with `"A".repeat(n)` and padding, without real files).
  - `application/pdf is sent as application/x-pdf`.
  - `attach_file to a bill with an existing attachment object is refused and no PUT is sent`; same for an `attachments` array with one item; same for an expense.
  - `attach_file to a bill without an attachment GETs then PUTs {"bill": {"attachment": ...}}`.
  - `attach_file to an explanation POSTs to /bank_transaction_explanations/:id/attachments and never uses PUT on that path`.
  - existing `bank_transaction_explanations` `has_attachment` tests still pass.

- [ ] **Step 2: Run** `npx vitest run test/tools`. Expected: new tests FAIL.

- [ ] **Step 3: Implement** as in Interfaces. Tool description includes: "Files travel through the conversation as base64, so small files work best; the limit is 1 MB." Add to `writeTools`.

- [ ] **Step 4: Run** `npm test && npm run typecheck && npm run lint`. Expected: pass.

- [ ] **Step 5: Commit** `feat: add attach_file without ever replacing an attachment`.

---

### Task 6: Bills

**Files:**
- Create: `src/tools/write/bills.ts`
- Modify: `src/tools/write/registry.ts`
- Test: `test/tools/write/bills.test.ts`

**Interfaces:**
- Consumes: `fields.ts` (Task 4), `attachmentInput`, `toFreeAgentAttachment` (Task 5).
- Produces: `createBillTool` (`create_bill`, `WRITE_CREATE`), `updateBillTool` (`update_bill`, `WRITE_CREATE` annotations, because adding items is not idempotent).

- [ ] **Step 1: Write failing tests.**
  - `create_bill posts {"bill": {contact URL, reference, dated_on, due_on, bill_items: [...]}}` with `contact: 5` sent as `https://api.sandbox.freeagent.com/v2/contacts/5` and item `category: 285` sent as `.../categories/285`.
  - `bill_items must have 1 to 40 items` (0 and 41 refused by the schema).
  - `create_bill with attachment sends it inline in the same POST` (one request).
  - `payment_reference longer than 18 characters, or with punctuation, is refused`.
  - `update_bill sends only given top-level fields`; `an item with url keeps that url; an item without url is sent with url ""`.
  - `update_bill item url on another host, or a bare word, returns "That bill item URL is not a FreeAgent URL." with no request` (Review Focus 5).
  - `update_bill has no attachment field` (strict parse rejects it).
  - `update_bill annotations have idempotentHint false and the description says items without a url are added each time`.

- [ ] **Step 2: Run** `npx vitest run test/tools/write/bills.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement.** Item fields: `description` (required on create), `total_value` (`money()`, required on create), `category`, `sales_tax_rate` (`rate()`), `sales_tax_status` (`TAXABLE`, `EXEMPT`, `OUT_OF_SCOPE`), `quantity` (`rate()`), `unit`, `project`. Bill fields: `contact`, `reference`, `dated_on`, `due_on`, `bill_items`, optional `payment_reference` (`^[A-Za-z0-9 ]{1,18}$`), `currency` (3 uppercase letters), `comments`, `project`, `input_total_values_inc_tax` (boolean), `ec_status` (`UK/Non-EC`, `EC Goods`, `EC Services`, `Reverse Charge`), and on create only `attachment`. Update items accept optional `url`, which must contain `://` and pass `toId`; new items get `url: ""`. Item fields on update are all optional.

- [ ] **Step 4: Run** `npm test && npm run typecheck && npm run lint`. Expected: pass.

- [ ] **Step 5: Commit** `feat: add create_bill and update_bill`.

---

### Task 7: Expenses

**Files:**
- Create: `src/tools/write/expenses.ts`
- Modify: `src/tools/write/registry.ts`
- Test: `test/tools/write/expenses.test.ts`

**Interfaces:**
- Produces: `createExpenseTool` (`create_expense`, `WRITE_CREATE`), `updateExpenseTool` (`update_expense`, `WRITE_UPDATE`).

- [ ] **Step 1: Write failing tests.**
  - `create_expense defaults user to ctx.userUrl` and `accepts an explicit user ID, sent as a users URL`.
  - `a normal expense sends category URL and gross_value as a string`.
  - `a mileage expense sends category "Mileage", mileage, vehicle_type and optional engine_type and engine_size, and no gross_value`.
  - `giving both mileage and category or gross_value returns "Give either category and gross_value, or mileage, not both."`; `giving neither returns "Give category and gross_value, or mileage."`.
  - `attachment is sent inline on create`.
  - `update_expense puts only given fields; has no user or attachment field; with no fields returns "Give at least one field to change."`.
  - `the gross_value description explains that a negative value is money owed to the person claiming`.

- [ ] **Step 2: Run.** Expected: FAIL.

- [ ] **Step 3: Implement.** Fields: `user`, `dated_on`, `description`, `category`, `gross_value` (`money()`), `mileage: z.strictObject({ miles: rate(), vehicle_type: enum Car|Motorcycle|Bicycle, engine_type?: enum Petrol|Diesel|LPG|Electric|"Electric (Home charger)"|"Electric (Public charger)", engine_size?: string })`, `sales_tax_rate`, `manual_sales_tax_amount` (`money()`), `currency`, `receipt_reference`, `project`, `attachment` (create only). Mileage `miles` is sent as `mileage`.

- [ ] **Step 4: Run** `npm test && npm run typecheck && npm run lint`. Expected: pass.

- [ ] **Step 5: Commit** `feat: add create_expense and update_expense`.

---

### Task 8: Bank transaction explanations

**Files:**
- Create: `src/tools/write/explanations.ts`
- Modify: `src/tools/write/registry.ts`
- Test: `test/tools/write/explanations.test.ts`

**Interfaces:**
- Produces: `explainBankTransactionTool` (`explain_bank_transaction`, `WRITE_CREATE`), `updateExplanationTool` (`update_bank_transaction_explanation`, `WRITE_UPDATE`).

- [ ] **Step 1: Write failing tests.**
  - `explain_bank_transaction GETs the transaction, then POSTs {"bank_transaction_explanation": {bank_transaction URL, dated_on, gross_value, description, category URL}}`.
  - one test each for `paid_bill` (bills URL), `paid_invoice` (invoices URL), `transfer_bank_account` (bank_accounts URL), with no `category` sent.
  - `giving two targets, or none, returns "Give exactly one of category, paid_bill, paid_invoice or transfer_bank_account."` with no request.
  - `a transaction with unexplained_amount "0.0" is refused with "That bank transaction is already fully explained. Use update_bank_transaction_explanation to change an existing explanation." and no POST`; a missing `unexplained_amount` proceeds.
  - `bank_account is not an accepted field` (strict parse rejects it).
  - `with attachment, a second POST goes to /bank_transaction_explanations/:id/attachments`.
  - `when that attachment POST fails, the result is not an error: it contains the explanation and attachment_error "The explanation was created, but the file was not attached: <FreeAgent message>. Add it with attach_file."`.
  - `a 500 on the explanation POST returns the outcome_unknown message`.
  - `update_bank_transaction_explanation puts only given fields; allows at most one target; with no fields returns "Give at least one field to change."`.
  - `a 422 on update surfaces FreeAgent's message (for example a locked explanation)`.

- [ ] **Step 2: Run.** Expected: FAIL.

- [ ] **Step 3: Implement.** Fields: `bank_transaction` (required on create), `dated_on`, `gross_value` (`money()`), `description`, the four targets, `sales_tax_rate`, `sales_tax_status`, `project`, `receipt_reference`, `attachment` (create only). The explanation ID for the attachment call comes from the created record's `url` via `toId`.

- [ ] **Step 4: Run** `npm test && npm run typecheck && npm run lint`. Expected: pass.

- [ ] **Step 5: Commit** `feat: add explain_bank_transaction and update_bank_transaction_explanation`.

---

### Task 9: Cross-cutting checks, docs and version

**Files:**
- Test: `test/tools/write/safety.test.ts`, `test/worker.test.ts`, `test/version.test.ts`
- Modify: `README.md`, `docs/self-hosting.md`, `docs/privacy.md`, `SECURITY.md`, `src/version.ts`, `package.json`

- [ ] **Step 1: Write failing tests.**
  - `safety.test.ts`: `writeTools has exactly these ten names` (`create_contact`, `update_contact`, `create_category`, `create_bill`, `update_bill`, `create_expense`, `update_expense`, `explain_bank_transaction`, `update_bank_transaction_explanation`, `attach_file`); `every write tool has write: true, readOnlyHint false, destructiveHint false, and idempotentHint true only for the three named in Global Constraints`; `no write tool name collides with a read tool`; `running every write tool with representative valid input sends no request with method DELETE and no body containing the key "_destroy"` (scan bodies recursively); `no description contains an em or en dash`.
  - `worker.test.ts`: `a write grant can call create_contact end to end and FreeAgent receives a POST with the grant's token`.
  - `version.test.ts`: version is `0.2.0`.

- [ ] **Step 2: Run.** Expected: the version test FAILS; others pass or fail on the gaps they find, which are fixed here.

- [ ] **Step 3: Update docs and version.**
  - README: a "Write tools" section listing the ten tools; how write access is turned on (operator switch, then "Read and write" on the consent page); what it never does; that existing connections reconnect to upgrade.
  - `docs/self-hosting.md`: the `ENABLE_WRITE_TOOLS` GitHub environment variable (`true` or `false`, default off) and the reconnect step.
  - `docs/privacy.md`: writes send the data in the tool call to FreeAgent; attachment files pass through and are not stored.
  - `SECURITY.md`: write access is the main risk; the three-part check is the boundary.
  - Version `0.2.0` in `src/version.ts` and `package.json`.

- [ ] **Step 4: Run** `npm test && npm run typecheck && npm run lint`, then scan every changed file for U+2013 and U+2014. Expected: all pass, no dashes.

- [ ] **Step 5: Commit** `docs: document write tools and bump to 0.2.0`.

---

## After merge (manual, operator)

Not a coding task; listed so it is not forgotten. Set the `ENABLE_WRITE_TOOLS` variable to `true` on the GitHub `production` environment, deploy, disconnect and reconnect choosing "Read and write", then follow the spec's manual check: create, update and hide a contact; create and update a small bill; explain one transaction and attach a PDF close to 1 MB, noting its CPU time in the Cloudflare dashboard; tidy up in FreeAgent. Record the real 422 body shape and whether `application/x-pdf` or `application/pdf` worked, and update the spec.
