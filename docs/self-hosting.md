# Self-hosting

You run your own copy of mcp-for-freeagent on Cloudflare Workers, deployed from GitHub Actions. Start with the FreeAgent sandbox, check it end to end, then switch to production. You need a Cloudflare account, a GitHub account and a FreeAgent developer account.

Placeholders used below: `<PUBLIC_URL>` is the Worker's public origin, for example `https://mcp-for-freeagent.<your-subdomain>.workers.dev` (no path, lowercase host, https). Pick it before step 1, because FreeAgent needs it.

## 1. Fork and clone

Fork https://github.com/RichMercer/mcp-for-freeagent on GitHub, then:

```sh
git clone https://github.com/<you>/mcp-for-freeagent.git
cd mcp-for-freeagent
npm ci
npx wrangler login
```

## 2. Register a FreeAgent app (sandbox first)

1. Create a sandbox account and an app at https://dev.freeagent.com (use the sandbox for now).
2. Set the redirect URI to `<PUBLIC_URL>/callback`.
3. Note the OAuth identifier (client ID) and OAuth secret.

## 3. Create the KV namespace

```sh
npx wrangler kv namespace create OAUTH_KV
```

Copy the `id` it prints; it becomes the `OAUTH_KV_ID` variable in step 6.

## 4. Set the Worker secrets

The Worker needs a name before secrets can be set. Deploy once with a locally generated config (this also creates the Worker):

```sh
export WORKER_NAME=mcp-for-freeagent
export OAUTH_KV_ID=<id from step 3>
export PUBLIC_URL=<PUBLIC_URL>
export FREEAGENT_ENV=sandbox
npm run config:generate
npx wrangler deploy -c wrangler.generated.jsonc
```

Then set each secret (you are prompted for the value):

```sh
npx wrangler secret put FREEAGENT_CLIENT_ID -c wrangler.generated.jsonc
npx wrangler secret put FREEAGENT_CLIENT_SECRET -c wrangler.generated.jsonc
npx wrangler secret put ALLOWED_FREEAGENT_EMAILS -c wrangler.generated.jsonc
```

`ALLOWED_FREEAGENT_EMAILS` is a comma-separated list of the FreeAgent sign-in emails allowed to connect, for example `me@example.com,partner@example.com`. Sign-in fails closed: with no allowlist, every sign-in is refused. The list is checked on every request, not only at sign-in: removing an email takes effect at that user's next request.

Optional: set the secret `ALLOW_ANY_FREEAGENT_USER` to exactly `true` to let any FreeAgent user sign in. Only do that if you accept that anyone with a FreeAgent account can connect to your deployment and read their own data through it.

`wrangler.generated.jsonc` is git-ignored. Secrets live in Cloudflare and never pass through GitHub Actions.

## 5. Create a Cloudflare API token and find your account ID

1. In the Cloudflare dashboard go to My Profile, API Tokens, Create Token.
2. Use the "Edit Cloudflare Workers" template (under Permission policies, Custom, "Edit Cloudflare Workers"). Scope it to your account and, where offered, to only the resources needed.
3. Copy the token. Find your account ID on the Workers and Pages overview page.

Source: https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/

## 6. Configure the GitHub `production` environment

In the fork: Settings, Environments, New environment, named `production`.

1. Under Deployment branches and tags, choose "Selected branches and tags" and add `main`.
2. Add these environment secrets:
   - `CLOUDFLARE_API_TOKEN`: the token from step 5.
   - `CLOUDFLARE_ACCOUNT_ID`: your account ID.
3. Add these environment variables:
   - `OAUTH_KV_ID`: the id from step 3.
   - `PUBLIC_URL`: `<PUBLIC_URL>`.
   - `FREEAGENT_ENV`: `sandbox` for now.

4. Optional: add `ENABLE_WRITE_TOOLS` as an environment variable, `true` or `false`. Empty or missing means `false`: the write tools are off and no connection can use them. See "Write access" below.

5. Add `WORKER_NAME` as a repository variable, not an environment variable: Settings, Secrets and variables, Actions, Variables, New repository variable. Set it to `mcp-for-freeagent` (or your chosen name; it must match the name used in section 4). The Deploy job runs only when this variable is set, so a fork without it skips deploys instead of failing on every push. A job-level condition cannot read environment variables, which is why this one lives at repository level.

Pushes to `main` (and manual runs of the Deploy workflow) now test, generate the config and deploy. The workflow fails with a message naming any missing or invalid variable.

### Write access

By default the server is read-only. To offer the write tools (see the README), set the `ENABLE_WRITE_TOOLS` environment variable on the `production` environment to `true` and re-run the Deploy workflow. It is a plain variable, not a secret, and only the exact value `true` turns writes on. The write tools cannot delete anything, send emails, file returns or make payments.

The switch only makes write access available. Each connection still has to ask for it: on the consent page, choose "Read and write". Connections made before you turned the switch on stay read-only. To upgrade one, call the `disconnect` tool (or remove the connector in your MCP client), connect again and choose "Read and write". Setting the variable back to `false` and redeploying turns the write tools off for every connection at the next request.

### Protect the free plan's KV write limit

Each sign-in, client registration and token refresh writes to KV, and the Workers free plan allows 1000 KV writes per day. `/register` and `/authorize` can be called without signing in, so add a Cloudflare rate limiting rule for them: in the Cloudflare dashboard open your zone, Security, WAF, Rate limiting rules, and match requests whose URI path is `/register` or `/authorize` on your Worker's hostname, with a low limit per IP address (for example 10 requests per minute) and the action Block. Rate limiting rules need the Worker on a custom domain in a zone you control.

## 7. Sandbox end-to-end checklist

Use the MCP Inspector:

```sh
npx @modelcontextprotocol/inspector
```

1. Choose the Streamable HTTP transport and enter `<PUBLIC_URL>/mcp`.
2. Run the OAuth sign-in. Check the consent page appears, then sign in to FreeAgent with a sandbox user on your allowlist.
3. Call `company` and check it returns the sandbox company.
4. Call `bank_accounts` and check it returns the sandbox accounts.
5. Call `bank_transaction_explanations` for an account with an explanation that has an attachment, and check the explanation attachment field shape: FreeAgent documents a single `attachment` object, and `has_attachment` also accepts an `attachments` array. Confirm `has_attachment: true` returns that explanation.
6. Check whether FreeAgent invalidates used refresh tokens: wait until the connection refreshes (FreeAgent access tokens typically last an hour, and this server asks clients to refresh 5 minutes before that), then call a tool again and check it still works. If FreeAgent rotates refresh tokens, two simultaneous refreshes of one connection can race; the server treats a rejected refresh within 120 seconds of a successful one as temporary rather than revoking the connection.
7. Call `disconnect`.
8. Call any tool again and confirm the request is rejected with 401.

A user not on the allowlist must be refused at sign-in. Removing a signed-in user's email from `ALLOWED_FREEAGENT_EMAILS` must refuse their next tool call with 401.

Browser-based MCP clients served from origins other than localhost or the Worker's own host are refused by the MCP handler's Origin check. Server-side connectors, such as Claude's custom connectors, send no Origin header and are unaffected.

## 8. Switch to production

1. In FreeAgent, register a production app at https://dev.freeagent.com with the same redirect URI `<PUBLIC_URL>/callback`.
2. Replace the two secrets with the production values:

   ```sh
   npx wrangler secret put FREEAGENT_CLIENT_ID -c wrangler.generated.jsonc
   npx wrangler secret put FREEAGENT_CLIENT_SECRET -c wrangler.generated.jsonc
   ```

3. From your MCP client, call `disconnect` now, while the server still points at the sandbox: existing sandbox sign-ins will not work against production.
4. Change the `FREEAGENT_ENV` variable in the `production` GitHub environment to `production`.
5. Re-run the Deploy workflow (Actions, Deploy, Run workflow).
6. Reconnect from your MCP client and sign in with your production FreeAgent account.

## 9. Add it to Claude

In Claude, open Settings, Connectors, add a custom connector, and enter `<PUBLIC_URL>/mcp`. Sign in with FreeAgent when prompted. Other MCP clients that support remote servers with OAuth work the same way using that URL.

## Troubleshooting

- 500 from the Worker: a secret or variable is missing or invalid (`PUBLIC_URL` still `REPLACED_AT_DEPLOY`, `FREEAGENT_ENV` not `sandbox` or `production`, or an empty FreeAgent secret).
- FreeAgent shows a redirect error: the app's redirect URI must equal `<PUBLIC_URL>/callback` exactly.
- Everyone is refused at sign-in: set `ALLOWED_FREEAGENT_EMAILS`.
- Remove access at any time: call `disconnect`, revoke the app in FreeAgent, or delete the Worker and KV namespace.

This project is unofficial and not affiliated with or endorsed by FreeAgent. FreeAgent is a trademark of FreeAgent Central Ltd.
