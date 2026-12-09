import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export interface Env {
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  FREEAGENT_CLIENT_ID: string;
  FREEAGENT_CLIENT_SECRET: string;
  ALLOWED_FREEAGENT_EMAILS?: string;
  ALLOW_ANY_FREEAGENT_USER?: string;
  FREEAGENT_ENV?: string;
  // Write tools are offered only when this is exactly "true"; anything else, including unset, means off.
  ENABLE_WRITE_TOOLS?: string;
  PUBLIC_URL: string;
}

// Stored encrypted in the grant by the OAuth library; handlers receive it as ctx.props.
export interface GrantProps {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  email: string;
  userUrl: string;
  // The access the person chose at consent. Write tools also need the write scope and ENABLE_WRITE_TOOLS.
  access: "read" | "write";
  grantVersion: 1;
}

// An opaque, stable user ID for the OAuth library. The library embeds userId in tokens and KV keys, so it
// must not be the email: it is the first 32 lowercase hex chars of SHA-256 of the FreeAgent user URL.
export async function userIdFor(userUrl: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(userUrl)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 32);
}

export function isGrantProps(value: unknown): value is GrantProps {
  if (typeof value !== "object" || value === null) return false;
  const p = value as Record<string, unknown>;
  return (
    typeof p.accessToken === "string" &&
    typeof p.refreshToken === "string" &&
    typeof p.expiresAt === "number" &&
    Number.isFinite(p.expiresAt) &&
    typeof p.email === "string" &&
    typeof p.userUrl === "string" &&
    (p.access === "read" || p.access === "write") &&
    p.grantVersion === 1
  );
}
