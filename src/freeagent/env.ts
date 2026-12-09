export type FreeAgentEnv = "production" | "sandbox";

const API_BASES: Record<FreeAgentEnv, string> = {
  production: "https://api.freeagent.com/v2",
  sandbox: "https://api.sandbox.freeagent.com/v2",
};

// An unset FREEAGENT_ENV falls back to sandbox so a misconfigured deploy never talks to production.
export function parseFreeAgentEnv(value: string | undefined): FreeAgentEnv {
  if (value === undefined || value === "sandbox") return "sandbox";
  if (value === "production") return "production";
  throw new Error(`Unknown FreeAgent environment: ${value}`);
}

export function apiBase(env: FreeAgentEnv): string {
  return API_BASES[env];
}

export function authorizeUrl(env: FreeAgentEnv): string {
  return `${apiBase(env)}/approve_app`;
}

export function tokenUrl(env: FreeAgentEnv): string {
  return `${apiBase(env)}/token_endpoint`;
}
