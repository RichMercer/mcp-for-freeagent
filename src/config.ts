import type { Env } from "./auth/types";
import { parseFreeAgentEnv, type FreeAgentEnv } from "./freeagent/env";

export interface Config {
  publicUrl: string;
  freeAgentEnv: FreeAgentEnv;
  writeEnabled: boolean;
}

// Thrown for a missing or invalid setting. The message names the setting, never its value.
export class ConfigError extends Error {}

function isLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname === "[::1]" || /^127(\.\d{1,3}){3}$/.test(hostname);
}

export function readConfig(env: Env): Config {
  if (!env.OAUTH_KV) throw new ConfigError("OAUTH_KV");
  if (typeof env.FREEAGENT_CLIENT_ID !== "string" || env.FREEAGENT_CLIENT_ID === "") {
    throw new ConfigError("FREEAGENT_CLIENT_ID");
  }
  if (typeof env.FREEAGENT_CLIENT_SECRET !== "string" || env.FREEAGENT_CLIENT_SECRET === "") {
    throw new ConfigError("FREEAGENT_CLIENT_SECRET");
  }
  let freeAgentEnv: FreeAgentEnv;
  try {
    freeAgentEnv = parseFreeAgentEnv(env.FREEAGENT_ENV);
  } catch {
    throw new ConfigError("FREEAGENT_ENV");
  }
  // Same normalisation as callbackUrl(): trailing slashes are dropped.
  const publicUrl = typeof env.PUBLIC_URL === "string" ? env.PUBLIC_URL.replace(/\/+$/, "") : "";
  let parsed: URL;
  try {
    parsed = new URL(publicUrl);
  } catch {
    throw new ConfigError("PUBLIC_URL");
  }
  const schemeOk = parsed.protocol === "https:" || (parsed.protocol === "http:" && isLoopback(parsed.hostname));
  if (!schemeOk || parsed.origin !== publicUrl) throw new ConfigError("PUBLIC_URL");
  // Only the exact string "true" turns writes on; any other value leaves them off rather than failing.
  const writeEnabled = env.ENABLE_WRITE_TOOLS === "true";
  return { publicUrl, freeAgentEnv, writeEnabled };
}
