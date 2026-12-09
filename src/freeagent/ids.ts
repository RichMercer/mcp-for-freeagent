import { type FreeAgentEnv, apiBase } from "./env";

const ID_PATTERN = /^[A-Za-z0-9-]+$/;
const API_HOSTS = new Set(["api.freeagent.com", "api.sandbox.freeagent.com"]);

// Accepts a bare ID or a FreeAgent resource URL and returns the ID.
// URLs must be https on one of the FreeAgent API hosts; query strings and trailing slashes are ignored.
export function toId(value: string | number): string {
  const raw = String(value);
  if (!raw.includes("://")) {
    if (!ID_PATTERN.test(raw)) throw new Error("Invalid FreeAgent ID");
    return raw;
  }

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Invalid FreeAgent URL");
  }
  if (url.protocol !== "https:" || !API_HOSTS.has(url.hostname)) {
    throw new Error("URL is not a FreeAgent API URL");
  }

  const segments = url.pathname.split("/").filter((segment) => segment !== "");
  const id = segments[segments.length - 1];
  if (id === undefined || !ID_PATTERN.test(id)) throw new Error("Invalid FreeAgent ID");
  return id;
}

export function toResourceUrl(env: FreeAgentEnv, collection: string, id: string | number): string {
  return `${apiBase(env)}/${collection}/${toId(id)}`;
}
