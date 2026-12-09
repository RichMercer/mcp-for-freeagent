// No form-action: Chromium applies it to every redirect after the post, which would block Deny (a redirect to
// the client) and any onward FreeAgent redirect. The library's SameSite=Lax __Host- cookie already stops forged posts.
export const CONSENT_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

const PAGE_CSP = CONSENT_CSP;

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ENTITIES[c]);
}

const STYLE = `body{font-family:system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1rem;line-height:1.5;color:#1a1a1a}
h1{font-size:1.4rem}.note{color:#555;font-size:.9rem}.warn{background:#fff4e5;padding:.5rem .75rem;border-radius:4px}
button{font-size:1rem;padding:.5rem 1.2rem;margin-right:.5rem;cursor:pointer}
fieldset{border:1px solid #ccc;border-radius:4px;margin:0 0 1rem;padding:.5rem .75rem}label{display:block;margin:.25rem 0}`;

export interface ConsentOptions {
  clientName: string;
  clientDomain?: string;
  redirectHost: string;
  redirectIsLoopback: boolean;
  formAction: string;
  handle: string;
  privacyUrl: string;
  // Offer a choice between read-only and read and write. Off: the page asks for read-only access only.
  offerWrite?: boolean;
  // Headers from the library's beginConsent(): the binding cookie and anti-framing headers.
  headers?: Headers;
}

export function renderConsent(opts: ConsentOptions): Response {
  const name = escapeHtml(opts.clientName);
  const origin = opts.clientDomain
    ? `It is published by <strong>${escapeHtml(opts.clientDomain)}</strong>.`
    : "This app registered itself, so its name is not verified.";
  const loopback = opts.redirectIsLoopback
    ? `<p class="warn"><strong>This sends access to an app on your computer.</strong> Continue only if you just started connecting from it.</p>`
    : "";
  const heading = opts.offerWrite
    ? `Allow ${name} access to your FreeAgent account?`
    : `Allow ${name} read-only access to your FreeAgent account?`;
  const summary = opts.offerWrite
    ? `If you allow this, ${name} will get the access you choose through this server.`
    : `If you allow this, ${name} will get read-only access to your FreeAgent account through this server.`;
  const choice = opts.offerWrite
    ? `<fieldset>
<legend>Access</legend>
<label><input type="radio" name="access" value="read" checked> Read-only</label>
<label><input type="radio" name="access" value="write"> Read and write</label>
<p class="note">Can also create and change bills, expenses, contacts and categories, explain bank transactions and attach files. It cannot delete anything, send emails, file returns or make payments.</p>
</fieldset>
`
    : "";
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect ${name} to FreeAgent</title>
<style>${STYLE}</style>
</head>
<body>
<h1>${heading}</h1>
<p>${origin} Access will be sent to <strong>${escapeHtml(opts.redirectHost)}</strong>.</p>
${loopback}
<p>${summary} You will sign in with FreeAgent next.</p>
<p>Your data is fetched from FreeAgent when a tool runs and is not stored. See the <a href="${escapeHtml(opts.privacyUrl)}">privacy notice</a>.</p>
<form method="post" action="${escapeHtml(opts.formAction)}">
<input type="hidden" name="handle" value="${escapeHtml(opts.handle)}">
${choice}<button type="submit" name="decision" value="approve">Allow</button>
<button type="submit" name="decision" value="deny">Deny</button>
</form>
<p class="note">mcp-for-freeagent is an unofficial project and is not affiliated with or endorsed by FreeAgent.</p>
</body>
</html>`;

  const headers = new Headers(opts.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Content-Security-Policy", CONSENT_CSP);
  headers.set("X-Frame-Options", "DENY");
  headers.set("Cache-Control", "no-store");
  headers.set("Referrer-Policy", "no-referrer");
  return new Response(html, { status: 200, headers });
}

// A small fixed-text error page. Callers pass fixed copy only: never tokens, codes or upstream bodies.
export function errorPage(status: number, title: string, message: string, headers?: Headers): Response {
  const h = new Headers(headers);
  h.delete("Location");
  h.set("Content-Type", "text/html; charset=utf-8");
  h.set("Content-Security-Policy", PAGE_CSP);
  h.set("X-Frame-Options", "DENY");
  h.set("Cache-Control", "no-store");
  h.set("Referrer-Policy", "no-referrer");
  const body = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p></body>
</html>`;
  return new Response(body, { status, headers: h });
}
