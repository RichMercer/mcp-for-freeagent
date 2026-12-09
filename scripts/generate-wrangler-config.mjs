// Builds wrangler.generated.jsonc from wrangler.jsonc and deployment variables.
// Usage: WORKER_NAME=... OAUTH_KV_ID=... PUBLIC_URL=... FREEAGENT_ENV=... [ENABLE_WRITE_TOOLS=true] npm run config:generate
// Worker secrets (client ID, client secret, allowlist) are never written here; set them with `wrangler secret put`.

/** Remove JSONC comments and trailing commas without touching string contents. */
export function stripJsonc(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end === -1) throw new Error("Unterminated block comment in JSONC");
      i = end + 2;
    } else {
      out += c;
      i++;
    }
  }
  // Drop commas that directly precede a closing bracket (outside strings).
  let result = "";
  for (let k = 0; k < out.length; k++) {
    const c = out[k];
    if (c === '"') {
      let j = k + 1;
      while (j < out.length && out[j] !== '"') j += out[j] === "\\" ? 2 : 1;
      result += out.slice(k, j + 1);
      k = j;
    } else if (c === ",") {
      let j = k + 1;
      while (j < out.length && /\s/.test(out[j])) j++;
      if (out[j] === "}" || out[j] === "]") continue;
      result += c;
    } else {
      result += c;
    }
  }
  return result;
}

export function parseJsonc(text) {
  return JSON.parse(stripJsonc(text));
}

const ENVIRONMENTS = ["production", "sandbox"];

/**
 * @param {Record<string, any>} base parsed wrangler.jsonc
 * @param {{ WORKER_NAME?: string; OAUTH_KV_ID?: string; PUBLIC_URL?: string; FREEAGENT_ENV?: string; ENABLE_WRITE_TOOLS?: string }} vars
 */
export function generateConfig(base, vars) {
  for (const key of ["WORKER_NAME", "OAUTH_KV_ID", "PUBLIC_URL", "FREEAGENT_ENV"]) {
    if (!vars[key] || !vars[key].trim()) throw new Error(`Missing required variable ${key}`);
  }
  const { WORKER_NAME, OAUTH_KV_ID, PUBLIC_URL, FREEAGENT_ENV } = vars;
  if (!ENVIRONMENTS.includes(FREEAGENT_ENV)) {
    throw new Error(`FREEAGENT_ENV must be "production" or "sandbox", got "${FREEAGENT_ENV}"`);
  }
  // An unset GitHub variable arrives as an empty string, so empty or unset means off.
  const enableWriteTools = vars.ENABLE_WRITE_TOOLS ? vars.ENABLE_WRITE_TOOLS : "false";
  if (enableWriteTools !== "true" && enableWriteTools !== "false") {
    throw new Error('ENABLE_WRITE_TOOLS must be "true" or "false"');
  }
  // Same rule as readConfig in src/config.ts, so a value the Worker would refuse fails here, before deploy:
  // after dropping trailing slashes it must be exactly an https origin (lowercase host, no path or query).
  const publicUrl = PUBLIC_URL.trim().replace(/\/+$/, "");
  let url;
  try {
    url = new URL(publicUrl);
  } catch {
    throw new Error("PUBLIC_URL must be an https URL such as https://mcp.example.com");
  }
  if (url.protocol !== "https:") throw new Error("PUBLIC_URL must use https");
  if (url.origin !== publicUrl) {
    throw new Error("PUBLIC_URL must be only an origin with a lowercase host, such as https://mcp.example.com");
  }

  const config = structuredClone(base);
  config.name = WORKER_NAME.trim();
  config.kv_namespaces = (config.kv_namespaces ?? []).map((ns) =>
    ns.binding === "OAUTH_KV" ? { ...ns, id: OAUTH_KV_ID.trim() } : ns,
  );
  const rest = { ...config.vars };
  delete rest.ALLOWED_FREEAGENT_EMAILS;
  config.vars = { ...rest, FREEAGENT_ENV, PUBLIC_URL: publicUrl, ENABLE_WRITE_TOOLS: enableWriteTools };
  return config;
}

// Run directly: read wrangler.jsonc, write wrangler.generated.jsonc (both in the repository root).
if (typeof process !== "undefined" && process.argv?.[1]?.endsWith("generate-wrangler-config.mjs")) {
  const { readFileSync, writeFileSync } = await import("node:fs");
  const base = parseJsonc(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"));
  try {
    const config = generateConfig(base, process.env);
    writeFileSync(new URL("../wrangler.generated.jsonc", import.meta.url), JSON.stringify(config, null, 2) + "\n");
    console.log("Wrote wrangler.generated.jsonc");
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
