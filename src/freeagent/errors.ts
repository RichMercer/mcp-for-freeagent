export type FreeAgentErrorKind =
  | "auth"
  | "permission"
  | "not_found"
  | "rate_limited"
  | "bad_request"
  | "upstream";

const DEFAULT_RETRY_SECONDS = 60;

// Messages are fixed per kind. Response bodies are never included.
export function messageFor(kind: FreeAgentErrorKind, status: number | "network", retryAfterSeconds?: number): string {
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
  }
}

export class FreeAgentError extends Error {
  readonly status: number;
  readonly kind: FreeAgentErrorKind;
  readonly retryAfterSeconds?: number;

  constructor(kind: FreeAgentErrorKind, status: number, retryAfterSeconds?: number, network = false) {
    super(messageFor(kind, network ? "network" : status, retryAfterSeconds));
    this.name = "FreeAgentError";
    this.kind = kind;
    this.status = status;
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds;
  }
}
