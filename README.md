# mcp-for-freeagent

A remote MCP (Model Context Protocol) server for the FreeAgent API, running on Cloudflare Workers. After you sign in with FreeAgent through OAuth, MCP clients can read accounting data from your FreeAgent account. By default a connection is read-only. Write tools are off unless you turn them on, and they only create and update records; nothing here deletes FreeAgent data.

> Unofficial: this project is not affiliated with, endorsed by or supported by FreeAgent. FreeAgent is a trademark of FreeAgent Central Ltd.

## Tools

Each tool reads from FreeAgent, and most list tools can also fetch one record by id. Your FreeAgent access level decides which tools return data.

- `company`: company details, the signed-in user's profile, business categories and the tax timeline.
- `users`: users on the FreeAgent account.
- `contacts`: clients and suppliers.
- `projects`: projects and their tasks.
- `timeslips`: time entries.
- `invoices`: sales invoices and recurring invoice templates.
- `estimates`: sales estimates (quotes).
- `credit_notes`: sales credit notes and credit note reconciliations.
- `bills`: purchase bills from suppliers.
- `expenses`: expense claims and receipts.
- `bank_accounts`: bank accounts and bank feeds.
- `bank_transactions`: transactions in one bank account.
- `bank_transaction_explanations`: how bank transactions were categorised.
- `attachments`: attachment metadata and short-lived download links.
- `categories`: accounting categories grouped as admin expenses, cost of sales, income and general.
- `accounting_reports`: profit and loss, balance sheet, trial balance and cashflow.
- `accounting_transactions`: ledger transactions, manual journal sets and opening balances.
- `tax`: VAT, sales tax, corporation tax, Self Assessment, Making Tax Digital and final accounts filings.
- `payroll`: UK payroll periods, payments, payslips and employee profiles.
- `assets_and_stock`: capital assets, stock items, price list items, hire purchases and properties.
- `reference_data`: CIS bands and settings, tracking groups, verified sender email addresses and notes.
- `disconnect`: deletes your stored FreeAgent sign-in for this connection.

## Write tools

Eleven tools create or update records in FreeAgent. They exist only on a connection with write access.

- `create_contact`, `update_contact`: clients and suppliers.
- `create_category`: a new accounting category.
- `create_bill`, `update_bill`: purchase bills and their items, optionally set to repeat, and optionally with a file attached on creation.
- `create_expense`, `update_expense`: expense claims, including mileage (reclaimed at HMRC approved rates by default), optionally set to repeat, and optionally with a receipt attached on creation.
- `explain_bank_transaction`, `update_bank_transaction_explanation`: categorise a bank transaction, link it to a bill, an invoice or a transfer, or record it as money paid to or received from a user.
- `create_journal_set`: a manual journal that moves amounts between categories. The entries must add up to zero, which is checked before anything is sent. Journals cannot be edited or deleted through the server.
- `attach_file`: attach a PDF, PNG, JPEG or GIF to a bill, an expense or a bank transaction explanation.

Write access needs all three of these:

1. The deployment owner sets the `ENABLE_WRITE_TOOLS` variable to `true` (see [docs/self-hosting.md](docs/self-hosting.md)). It is off by default.
2. On the consent page you choose "Read and write" instead of "Read-only".
3. The connection's grant records that choice. A read-only connection never sees the write tools, and a call to one is refused without contacting FreeAgent.

What the write tools never do: delete anything, send emails, file returns, make payments, replace an existing attachment, or retry a failed write (apart from one wait on a rate limit of a few seconds). Attachments are limited to 1 MB, because files pass through the conversation as base64.

Existing connections stay read-only. To upgrade one, run the `disconnect` tool (or remove the connector in your client), connect again and choose "Read and write".

## Use it

There is no shared hosted instance. You deploy your own copy to your own Cloudflare account and restrict it to the FreeAgent users you list. Follow [docs/self-hosting.md](docs/self-hosting.md). For what is stored and where, see [docs/privacy.md](docs/privacy.md).

## Development

```sh
npm ci
npm test
npm run typecheck
npm run lint
```

Copy `wrangler.local.example.jsonc` to `wrangler.local.jsonc` and fill it in to run `npm run dev`. Put local secrets in `.dev.vars`.

## Security

Report vulnerabilities privately; see [SECURITY.md](SECURITY.md).

## Licence

MIT. See [LICENSE](LICENSE).
