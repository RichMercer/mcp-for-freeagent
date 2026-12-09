import type { Env } from "./types";

export type AccessDecision = { allowed: true } | { allowed: false; reason: "not_configured" | "not_listed" };

export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

// Fails closed: with no list and no explicit opt-in, nobody can sign in.
export function checkAccess(env: Env, email: string): AccessDecision {
  const normalised = normaliseEmail(email);
  if (env.ALLOW_ANY_FREEAGENT_USER === "true" && normalised !== "") return { allowed: true };
  const listed = (env.ALLOWED_FREEAGENT_EMAILS ?? "")
    .split(",")
    .map(normaliseEmail)
    .filter((e) => e !== "");
  if (listed.length === 0) return { allowed: false, reason: "not_configured" };
  if (normalised !== "" && listed.includes(normalised)) return { allowed: true };
  return { allowed: false, reason: "not_listed" };
}
