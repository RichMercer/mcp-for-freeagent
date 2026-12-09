# mcp-for-freeagent phase 2: write tools

Status: draft for review. Builds on `2026-12-09-freeagent-mcp-design.md` (phase 1), which stays binding where this document does not change it.

## Intent

Phase 1 gave an MCP client read-only access to a FreeAgent account. Phase 2 lets the client do everyday bookkeeping: create and update bills, expenses and contacts, create custom categories, explain (categorise) bank transactions, and attach receipt or invoice files. A person working with Claude should be able to say "record this bill and attach the PDF" or "categorise these transactions" and have it done, with the client asking before each change.

## Goals

- Write tools for core bookkeeping, each with a strict input schema that accepts only what that action needs.
- Nothing the tools do is irreversible: every change can be corrected or removed in FreeAgent afterwards.
- Write access is opt-in twice: the operator enables it for the deployment, and the person connecting chooses it on the consent page. Grants made in phase 1, or made read-only, never gain write tools.
- Read tools keep `readOnlyHint: true`, so clients can still auto-allow them while asking before each write.
- Each write returns the record FreeAgent created or changed, so the result can be checked.

## Non-goals

- Deleting anything (bills, expenses, contacts, explanations, attachments, categories, bill items).
- Anything that sends email, files a return, or moves money: invoices, estimates, credit notes, payroll, VAT or self-assessment filing, payments.
- Creating bank transactions (explaining with `bank_account` instead of `bank_transaction`, and statement upload).
- Batch create (the expenses batch form) and multi-file uploads in one call.
- Fetching attachment files from a URL. Files arrive as base64 in the tool call. A URL source is a possible later addition.
- Changes to the read tools beyond what the shared code needs.

## Anti-goals (a failure even if it works)

- A connection the person approved as read-only can write.
- A write tool silently removes data: a bill item dropped, an existing attachment replaced, an explanation overwritten without being asked.
- The server itself causes a duplicate bill, expense or explanation, by retrying, or by leaving the model unsure whether a change happened.
- A FreeAgent validation failure comes back as an unhelpful "rejected the request" with no way for the model to fix its input.

## Constraints

- Everything in phase 1's constraints still holds: Cloudflare Workers free plan (10 ms CPU per request), no logging of tokens, props or bodies, fixed error copy, allowlist checked on every request.
- FreeAgent has no OAuth scopes. Any FreeAgent token can write anything the FreeAgent user's permission level allows. This server's tool selection is the only safety boundary.
- FreeAgent API facts used here (from dev.freeagent.com, December 2026):
  - Create is `POST` to the collection, update is `PUT` to the record, each with a root key (`bill`, `expense`, `contact`, `bank_transaction_explanation`, `category`). Create returns 201 with a `Location` header; update returns 200. Update pages describe the payload as the attributes to be updated, which implies partial bodies.
  - Bills: required `contact`, `reference`, `dated_on`, `due_on`, `bill_items` (1 to 40). Each item needs `description` and `total_value`, usually `category` and `sales_tax_rate`. On update, an item with a `url` edits that item, an item without one is added, and `"_destroy": 1` deletes it. `status` is derived from explanations and cannot be set. A single `attachment` object (base64 `data`, `file_name`, `content_type`, optional `description`; 5 MB maximum; png, jpeg, gif, pdf).
  - Expenses: required `user`, `category`, `dated_on`, `description`, and `gross_value` unless the category is `Mileage` (then `mileage` and `vehicle_type`). A negative `gross_value` is money owed to the claimant. Same `attachment` object as bills.
  - Contacts: `organisation_name`, or both `first_name` and `last_name`. `status` is `Active` or `Hidden`.
  - Bank transaction explanations: required `bank_transaction` (or `bank_account`, excluded here), `dated_on`, `gross_value`. The type is chosen by `category`, or by `paid_bill`, `paid_invoice` or `transfer_bank_account` in place of a category. A transfer creates a linked explanation on the other account. Explanations can be locked (`is_locked`).
  - Explanation attachments: `POST /bank_transaction_explanations/:id/attachments` with `{"attachments": [...]}` adds files without touching existing ones (10 per call, 50 per explanation). The `PUT` form of the same path can delete, and `DELETE` removes all; neither is used.
  - Categories: `POST /categories` with `description`, `nominal_code` and `category_group`. Each group has a nominal code range (income 001 to 049, cost_of_sales 096 to 199, admin_expenses 200 to 399, current_assets 671 to 720, liabilities 731 to 780, equities 921 to 960).
  - The 422 validation body format is not documented.
  - No email or irreversible side effect is documented for any create or update used here.

## Approaches considered

1. **One tool per action with strict inputs. Chosen.** About ten tools such as `create_bill` and `explain_bank_transaction`. Each schema accepts only that action's fields, read tools stay read-only, and clients can set permissions per tool. Costs a longer tool list.
2. **An `action` parameter on the existing resource tools** (`bills` with list, get, create, update). Fewer tools, but each becomes part read, part write, so a client must either ask before every read or auto-allow every write. Rejected because it undoes the read-only marking.
3. **Preview then confirm**: every write returns a preview and a code, and a second call applies it. Doubles every step. Rejected because every change in scope can be undone and the client already asks before each write tool runs.

## Design

### Write access: opt-in by operator and by person

- **Operator switch.** A new non-secret setting `ENABLE_WRITE_TOOLS` (`"true"` to enable; anything else, including unset, means off). It is a Worker var written by the config generator from a GitHub environment variable of the same name, alongside `FREEAGENT_ENV`. Off by default, so existing self-hosters stay read-only until they choose otherwise.
- **Scopes.** The OAuth provider advertises `scopesSupported: ["read", "write"]`; `requiredScopes` stays `["read"]`.
- **Consent page.** When the switch is on, the page offers a choice with "Read-only" selected by default:
  - Read-only: as today.
  - Read and write: the page states plainly what that allows ("create and change bills, expenses, contacts and categories, explain bank transactions and attach files") and what it never does ("it cannot delete anything, send emails, file returns or make payments").
  The heading and body copy match the choice the page offers. When the switch is off, the page is unchanged.
- **Carrying the choice.** The choice is a form field on the consent POST. It must survive the round trip to FreeAgent and back to `/callback`, so it is stored with the approved request, not taken from the callback URL. The OAuth library supports this: `approveConsent(request, handle, { scope })` accepts the chosen scopes (including ones the client did not request), and `beginUpstream` keeps the approved request server-side until `finishUpstream` returns it at the callback. The choice must not be forgeable by editing a URL or cookie.
- **The grant.** `completeAuthorization` is given `scope: ["read"]` or `["read", "write"]`, and props carry `access: "read"` or `access: "write"`. `GrantProps.access` becomes `"read" | "write"`; `grantVersion` stays `1`, and `isGrantProps` accepts both values. Phase 1 grants (`access: "read"`) keep working unchanged.
- **Per request.** The API handler computes `canWrite = ENABLE_WRITE_TOOLS on AND scope includes "write" AND props.access === "write"`. `buildMcpServer` registers write tools only when `canWrite` is true, so a read-only connection never sees them in `tools/list`. Each write handler checks `canWrite` again before calling FreeAgent (defence in depth). Turning the switch off removes write tools from every connection at its next request.
- **Upgrading.** A person on a read-only connection gets write access by running `disconnect` (or removing the connector) and connecting again with "Read and write" chosen. Token refresh never changes the access level.

### FreeAgent client

- Add `post(path, body)` and `put(path, body)` to `FreeAgentClient`, sending JSON with the existing headers and user agent.
- **No retry that could duplicate.** A 429 before processing is still retried once under the existing rule (FreeAgent did not act on it). Network errors and 5xx on `POST` are never retried, and the error message says the change may or may not have been made and to check before trying again. `PUT` follows the same rule for simplicity.
- **Validation errors.** On 400 or 422 from a write, the error carries FreeAgent's validation messages so the model can correct its input. Extract only message strings from the body's `errors` field, whatever its shape (object, array or nested), join them, and cap the result at 500 characters. If none can be extracted, a write falls back to the fixed copy "FreeAgent rejected the change. Check the values and IDs and try again." Nothing else from the body is surfaced, and nothing is logged. Read requests keep the fixed `bad_request` message.
- **Response.** Return the parsed record from the response body. If a 201 has no usable body, `GET` the `Location` URL (only if it passes `toId` host checks) and return that.
- **Accepted but unreadable.** Once FreeAgent has accepted a write (2xx), any failure to read the reply (unreadable or non-JSON body, no usable Location, or a failing follow-up GET) returns "FreeAgent accepted the change but its reply could not be read. The change was probably made: check with the matching read tool before trying again."

### Write tools

All take IDs or resource URLs for references (using the phase 1 `idString()` helper and `toResourceUrl`), dates as `YYYY-MM-DD`, and money as decimal strings or numbers sent to FreeAgent as strings. Unknown fields are rejected by the schema. Each returns the record as compact JSON.

| Tool | FreeAgent call | Notes |
| --- | --- | --- |
| `create_contact` | `POST /contacts` | Requires `organisation_name`, or `first_name` and `last_name` (checked in the handler with a clear message). Optional: email, billing email, phone, mobile, address lines, town, region, postcode, country, payment terms, locale, sales tax registration number, charge sales tax. |
| `update_contact` | `PUT /contacts/:id` | Same optional fields plus `status` (`Active` or `Hidden`). At least one field required. |
| `create_category` | `POST /categories` | `category_group`, `nominal_code`, `description`; for cost of sales and admin expenses also optional `tax_reporting_name`, `allowable_for_tax`, `auto_sales_tax_rate`. The handler checks the nominal code is three digits inside the group's range before calling FreeAgent. |
| `create_bill` | `POST /bills` | `contact`, `reference`, `dated_on`, `due_on`, `bill_items` (1 to 40: `description`, `total_value`, optional `category`, `sales_tax_rate`, `sales_tax_status`, `manual_sales_tax_amount`, `quantity`, `unit`, `project`). Optional `payment_reference`, `currency`, `comments`, `project`, `input_total_values_inc_tax`, `ec_status`. Optional `recurring` (Weekly, Two Weekly, Four Weekly, Monthly, Two Monthly, Quarterly, Biannually, Annually or 2-Yearly) and `recurring_end_date`, also on `update_bill`; FreeAgent's bills and expenses docs omit Monthly, so it is taken from the recurring invoices docs. Optional `attachment` (see Attachments). Not offered: rebilling, stock, property, hire purchase. |
| `update_bill` | `PUT /bills/:id` | Any top-level field from `create_bill` except `attachment`. `bill_items` may edit an existing item (given its ID or URL) or add a new one (no ID). Items cannot be removed; `_destroy` is never sent. Items not listed are left alone. |
| `create_expense` | `POST /expenses` | `user` (defaults to the connected user's URL from props), `dated_on`, `description`, and either `category` plus `gross_value`, or `mileage: { miles, vehicle_type, engine_type?, engine_size?, reclaim? }`. `reclaim` defaults to true and is sent as `reclaim_mileage: 1` (AMAP rates), because FreeAgent's own default of 0 rebills without reclaiming anything. Optional `sales_tax_rate`, `sales_tax_status`, `ec_status`, `manual_sales_tax_amount`, `currency`, `receipt_reference`, `project`, `recurring`, `recurring_end_date` (same values as bills), `attachment`. The description explains the sign of `gross_value`. Not offered: rebilling, stock, property, `have_vat_receipt`. |
| `update_expense` | `PUT /expenses/:id` | Any field from `create_expense` except `attachment` and `user`. |
| `explain_bank_transaction` | `POST /bank_transaction_explanations` | `bank_transaction`, `dated_on` and `gross_value` (all required; no defaults are filled in from the transaction), `description`, and exactly one of `category`, `paid_bill`, `paid_invoice`, `transfer_bank_account`; or `paid_user` on its own (a smart user payment) or with a `category` (another kind of user payment), per FreeAgent's docs. `paid_user` with a bill, invoice or transfer is refused. Optional `sales_tax_rate`, `sales_tax_status`, `ec_status`, `foreign_currency_value` (for foreign currency bills and invoices), `project`, `receipt_reference`. A partial `gross_value` gives a split explanation, which FreeAgent supports. Optional `attachment`, added with a second call after the explanation is created. |
| `update_bank_transaction_explanation` | `PUT /bank_transaction_explanations/:id` | `dated_on`, `gross_value`, `description`, the target fields under the same rule (at most one of the four, `paid_user` alone or with a category), tax fields including `ec_status`, `foreign_currency_value`, `project`. At least one field required. Locked explanations are rejected by FreeAgent and that message is surfaced. |
| `attach_file` | see below | Adds one file to a bill, an expense or a bank transaction explanation. |
| `create_journal_set` | `POST /journal_sets` | Added after phase 2. `dated_on`, `description`, and 2 to 100 `journal_entries` (`category`, `debit_value` with negative for a credit, optional `description`, `user` for user categories, `capital_asset_type` for categories 601 to 607). The handler refuses zero entries and any set whose entries do not add up to exactly zero (summed in pence) before sending. `tag` is never sent, because FreeAgent makes tagged sets read-only in its app. Not offered: update (the docs do not say how entries left out of a PUT are treated; test on a live journal first), delete, opening balances, `bank_account` (FreeAgent no longer allows it), stock and property. |

### Attachments

- **Input:** `file_name`, `content_type` (`application/pdf`, `image/png`, `image/jpeg`, `image/gif`), base64 `data`, optional `description`. Decoded size at most 1 MB (about 1.4 MB of base64), checked from the base64 length before anything else. The base64 is checked for valid characters and padding, not decoded.
- **Why 1 MB, not FreeAgent's 5 MB (decided):** the free plan's 10 ms CPU limit stays. A 5 MB file is about 6.7 MB of base64 in the JSON-RPC body, and parsing, validating and re-serialising that would likely exceed 10 ms. 1 MB covers most invoices and receipts, and files that large are already impractical to pass through the model's context. If the limit bites, the options are a URL source, the paid plan, or moving host (already accepted as the fallback in phase 1). The manual check measures CPU time on a 1 MB upload in the Cloudflare dashboard and the cap is lowered if it is close to 10 ms. The content type sent to FreeAgent for PDFs is whatever FreeAgent accepts (the docs list `application/x-pdf`; confirm `application/pdf` on the first real upload and map if needed).
- **Never replace.** Bills and expenses hold a single attachment, and the docs do not say what an update with a new one does to the old. So `attach_file` (and the `attachment` field on `create_bill` and `create_expense`) first reads the bill or expense and refuses with a clear message if it already has an attachment. On create there is nothing to replace.
- **Explanations** use `POST /bank_transaction_explanations/:id/attachments`, which only adds.
- **Practical size.** Files pass through the model's context as base64, so in practice small files work best. The tool description says so. A server-side fetch from a URL is the likely next step if larger files are needed, and is out of scope here.

### Duplicate prevention

FreeAgent has no idempotency key, so the server cannot make creates safe to repeat. It does three things, and the rest is left to the client asking before each write:

- **No server retries** of a write except the 429 case above.
- **Clear "outcome unknown" errors.** A network error, timeout or 5xx on a write returns: the change may or may not have been made; check with the matching read tool before trying again.
- **Partial success is reported, not hidden.** When `explain_bank_transaction`, `create_bill` or `create_expense` creates the record but its attachment step fails, the tool returns success with the new record's ID and a note that the attachment failed and can be added with `attach_file`. It never returns an error that would invite a retry of the whole call.
- **One cheap guard:** `explain_bank_transaction` first reads the bank transaction and refuses if its `unexplained_amount` is zero (it is already fully explained). This blocks the most likely duplicate at the cost of one GET.

Not done (decided): searching for an existing bill with the same contact and reference before creating. It costs a list call on every create and FreeAgent may already reject it; revisit if duplicates appear in practice.

### Annotations

- Read tools: unchanged (`readOnlyHint: true`).
- `create_*`, `explain_bank_transaction`, `attach_file`: `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`.
- `update_contact`, `update_expense`, `update_bank_transaction_explanation`: `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`.
- `update_bill`: `idempotentHint: false`, because an item sent without an ID is added, and repeating the call adds it again. Its description says so.
- `ToolDef.annotations` gains the optional `idempotentHint`.

### Tool descriptions

Each write tool's description says what it changes in FreeAgent, that it cannot delete, and points to the read tool for finding IDs (for example "use `contacts` to find the contact ID"). Copy stays generic: no example scenarios tied to any one person's use.

## Testing

- **Unit tests per write tool** with a mocked fetch: exact method, path and body sent; references converted to resource URLs; unknown fields rejected; `_destroy` never present in any request body (a single test that runs every write tool's handler with representative input and scans all request bodies).
- **Attachments:** refusal when a bill or expense already has an attachment (both field shapes from phase 1's `has_attachment`); 1 MB cap; invalid base64; explanation attachments use the POST path; record created but attachment failed returns success with the ID and the note.
- **Duplicate guard:** `explain_bank_transaction` refuses a transaction with `unexplained_amount` of zero; a 5xx or network error on any write returns the outcome-unknown message.
- **Client:** `post`/`put` send JSON; validation messages extracted from several `errors` shapes and capped; fallback copy when the body has no messages; no retry on 5xx or network error for POST; 201 without body falls back to `Location`.
- **Access gating (worker e2e with real library tokens):** read-only grant does not list write tools and cannot call one; write grant lists them; write grant with the switch off lists none; phase 1 props shape still accepted; the consent choice cannot be changed by editing the callback URL.
- **Consent page:** no choice when the switch is off; choice present with read-only default when on; write copy present.
- **Manual check after deploy:** on the operator's own account, create a contact, update it, set it to Hidden; create and update a small bill; explain one transaction and attach a PDF close to 1 MB (and note its CPU time); then tidy up in the FreeAgent UI. This also confirms the 422 body shape and the PDF content type, and the doc is updated with what was found.

## Docs

- README: write tools listed separately from read tools; how write access is enabled and chosen; what it never does.
- `docs/self-hosting.md`: `ENABLE_WRITE_TOOLS`, off by default, and the reconnect step to upgrade a connection.
- `docs/privacy.md`: writes send the data in the tool call to FreeAgent; attachment files pass through and are not stored.
- `SECURITY.md`: write access is the main risk; the gating above is the boundary.
- Version bumps to 0.2.0.

## Left to the builder

- The exact mechanism for carrying the consent choice through FreeAgent sign-in, within the rule that it is server-side and unforgeable.
- File layout for the write tools (for example `src/tools/write/*.ts` with a separate registry list).
- How the validation-message extractor walks unknown shapes, within the 500-character cap.
- Field-level schema details not pinned above (string lengths, enum lists copied from FreeAgent docs).
