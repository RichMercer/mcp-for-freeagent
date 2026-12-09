# mcp-for-freeagent

A remote MCP (Model Context Protocol) server for the FreeAgent API, running on Cloudflare Workers. After you sign in with FreeAgent through OAuth, MCP clients can read accounting data from your FreeAgent account. Phase 1 is read-only: it never creates, changes or deletes FreeAgent data.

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
