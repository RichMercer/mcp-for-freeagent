export type FreeAgentErrorKind =
  | "auth"
  | "permission"
  | "not_found"
  | "rate_limited"
  | "bad_request"
  | "upstream"
  | "validation"
  | "outcome_unknown"
  | "accepted_unreadable"
  | "write_rejected";

const DEFAULT_RETRY_SECONDS = 60;

// Messages are fixed per kind. Response bodies are never included.
export function messageFor(kind: FreeAgentErrorKind, status: number | "network", retryAfterSeconds?: number, detail?: string): string {
  switch (kind) {
    case "auth":
      return "FreeAgent rejected the sign-in for this connection. Reconnect to FreeAgent and try again.";
    case "permission":
      return "Your FreeAgent user does not have permission to access this. Ask the account owner to raise your access level.";
    case "not_found":
      return "FreeAgent could not find that record.";
    case "rate_limited":
      return `FreeAgent's rate limit was reached. Wait about ${retryAfterSeconds ?? DEFAULT_RETRY_SECONDS} seconds and try again.`;
    case "bad_request":
      return "FreeAgent rejected the request parameters. Check the filters and IDs and try again.";
    case "upstream":
      return `FreeAgent returned an unexpected error (status ${status}). Try again shortly.`;
    case "validation":
      return `FreeAgent rejected the change: ${detail ?? "no detail given"}`;
    case "outcome_unknown":
      return `FreeAgent did not confirm the change (${status === "network" ? "no response" : `status ${status}`}). It may or may not have been made: check with the matching read tool before trying again.`;
    case "accepted_unreadable":
      return "FreeAgent accepted the change but its reply could not be read. The change was probably made: check with the matching read tool before trying again.";
    case "write_rejected":
      return "FreeAgent rejected the change. Check the values and IDs and try again.";
  }
}

export class FreeAgentError extends Error {
  readonly status: number;
  readonly kind: FreeAgentErrorKind;
  readonly retryAfterSeconds?: number;

  constructor(kind: FreeAgentErrorKind, status: number, retryAfterSeconds?: number, network = false, detail?: string) {
    super(messageFor(kind, network ? "network" : status, retryAfterSeconds, detail));
    this.name = "FreeAgentError";
    this.kind = kind;
    this.status = status;
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds;
  }
}
