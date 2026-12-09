import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export interface Env {
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  FREEAGENT_CLIENT_ID: string;
  FREEAGENT_CLIENT_SECRET: string;
  ALLOWED_FREEAGENT_EMAILS?: string;
  ALLOW_ANY_FREEAGENT_USER?: string;
  FREEAGENT_ENV?: string;
  PUBLIC_URL: string;
}

// Stored encrypted in the grant by the OAuth library; handlers receive it as ctx.props.
export interface GrantProps {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  email: string;
  userUrl: string;
  access: "read";
  grantVersion: 1;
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
    p.access === "read" &&
    p.grantVersion === 1
  );
}
