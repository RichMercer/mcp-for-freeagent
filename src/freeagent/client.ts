import { apiBase, type FreeAgentEnv } from "./env";
import { FreeAgentError, type FreeAgentErrorKind } from "./errors";
import { USER_AGENT } from "../version";

export type Query = Record<string, string | number | boolean | undefined>;

export interface ListResult<T> {
  items: T[];
  total: number | null;
  truncated: boolean;
  scanned: number;
  // Set only when truncated: "limit" when enough items matched, "maxPages" when the page cap ended the scan.
  stoppedBy?: "limit" | "maxPages";
}

const PER_PAGE = 100;
const MAX_AUTO_RETRY_SECONDS = 5;

function kindForStatus(status: number): FreeAgentErrorKind {
  if (status === 401) return "auth";
  if (status === 403) return "permission";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  if (status === 400 || status === 422) return "bad_request";
  return "upstream";
}

const MAX_DETAIL_CHARS = 500;
const MAX_DETAIL_DEPTH = 5;
const MAX_DETAIL_STRINGS = 20;

// Extracts human-readable validation text from a FreeAgent error body. Only strings under `errors` are used.
export function validationDetail(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || !("errors" in body)) return undefined;
  const found: string[] = [];
  const walk = (value: unknown, depth: number): void => {
    if (found.length >= MAX_DETAIL_STRINGS || depth > MAX_DETAIL_DEPTH) return;
    if (typeof value === "string") {
      const text = value.trim();
      if (text && !found.includes(text)) found.push(text);
    } else if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
    } else if (typeof value === "object" && value !== null) {
      for (const item of Object.values(value)) walk(item, depth + 1);
    }
  };
  walk((body as { errors: unknown }).errors, 1);
  if (found.length === 0) return undefined;
  const joined = found.join("; ");
  return joined.length > MAX_DETAIL_CHARS ? `${joined.slice(0, MAX_DETAIL_CHARS - 3)}...` : joined;
}

function parseRetryAfter(value: string | null): number | undefined {
  if (value === null) return undefined;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

export class FreeAgentClient {
  private readonly accessToken: string;
  private readonly base: string;
  private readonly doFetch: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: {
    accessToken: string;
    env: FreeAgentEnv;
    fetch?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
  }) {
    this.accessToken = opts.accessToken;
    this.base = apiBase(opts.env);
    this.doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async get<T>(path: string, query?: Query): Promise<T> {
    const { body } = await this.request("GET", path, query);
    return body as T;
  }

  async post<T>(path: string, body: unknown): Promise<T> {
    return (await this.request("POST", path, undefined, body)).body as T;
  }

  async put<T>(path: string, body: unknown): Promise<T> {
    return (await this.request("PUT", path, undefined, body)).body as T;
  }

  async list<T>(
    path: string,
    collectionKey: string,
    query: Query,
    limit: number,
    filter?: (item: T) => boolean,
    maxPages = 10,
  ): Promise<ListResult<T>> {
    const matched: T[] = [];
    let scanned = 0;
    let headerTotal: number | null = null;
    let truncated = false;
    let stoppedBy: ListResult<T>["stoppedBy"];

    for (let page = 1; page <= maxPages; page++) {
      const { body, headers } = await this.request("GET", path, { ...query, page, per_page: PER_PAGE });
      const raw = (body as Record<string, unknown> | null)?.[collectionKey];
      const pageItems = (Array.isArray(raw) ? raw : []) as T[];
      if (page === 1) {
        const h = headers.get("X-Total-Count");
        const n = h === null ? NaN : Number(h);
        headerTotal = Number.isFinite(n) ? n : null;
      }
      scanned += pageItems.length;
      for (const item of pageItems) {
        if (!filter || filter(item)) matched.push(item);
      }
      const full = pageItems.length >= PER_PAGE;
      let excess = false;
      if (matched.length > limit) {
        matched.length = limit;
        excess = true;
      }
      if (!full && !excess) break;
      if (matched.length >= limit || page === maxPages) {
        truncated = full || excess;
        if (truncated) stoppedBy = matched.length >= limit ? "limit" : "maxPages";
        break;
      }
    }

    let total: number | null;
    if (filter) total = truncated ? null : matched.length;
    else if (headerTotal !== null) total = headerTotal;
    else total = truncated ? null : matched.length;

    const result: ListResult<T> = { items: matched, total, truncated, scanned };
    if (stoppedBy !== undefined) result.stoppedBy = stoppedBy;
    return result;
  }

  private async request(
    method: "GET" | "POST" | "PUT",
    path: string,
    query?: Query,
    reqBody?: unknown,
  ): Promise<{ body: unknown; headers: Headers }> {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined) params.set(k, String(v));
    }
    const qs = params.toString();
    const url = `${this.base}${path}${qs ? `?${qs}` : ""}`;
    const write = method !== "GET";

    let res = await this.send(method, url, reqBody);
    if (res.status === 429) {
      const retry = parseRetryAfter(res.headers.get("Retry-After"));
      if (retry !== undefined && retry <= MAX_AUTO_RETRY_SECONDS) {
        await this.sleep(retry * 1000);
        res = await this.send(method, url, reqBody);
      }
    }

    if (!res.ok) {
      if (write && (res.status === 400 || res.status === 422)) {
        let detail: string | undefined;
        try {
          detail = validationDetail(await res.json());
        } catch {
          detail = undefined;
        }
        if (detail !== undefined) throw new FreeAgentError("validation", res.status, undefined, false, detail);
        throw new FreeAgentError("write_rejected", res.status);
      }
      if (write && res.status >= 500) throw new FreeAgentError("outcome_unknown", res.status);
      const kind = kindForStatus(res.status);
      const retry = res.status === 429 ? parseRetryAfter(res.headers.get("Retry-After")) : undefined;
      throw new FreeAgentError(kind, res.status, retry ?? (res.status === 429 ? 60 : undefined));
    }

    // The write was accepted, so any failure from here on must not look like a failed write.
    if (write) {
      try {
        return await this.readAccepted(res);
      } catch {
        throw new FreeAgentError("accepted_unreadable", res.status);
      }
    }

    let text: string;
    try {
      text = await res.text();
    } catch {
      throw new FreeAgentError("upstream", res.status);
    }
    try {
      return { body: JSON.parse(text), headers: res.headers };
    } catch {
      throw new FreeAgentError("upstream", res.status);
    }
  }

  private async readAccepted(res: Response): Promise<{ body: unknown; headers: Headers }> {
    const text = await res.text();
    if (text.trim() === "") {
      // Some writes return an empty body and a Location for the record; follow it only on the API host.
      const location = res.headers.get("Location");
      if (location !== null && location.startsWith(`${this.base}/`)) {
        return await this.request("GET", location.slice(this.base.length));
      }
      throw new Error("no body");
    }
    return { body: JSON.parse(text), headers: res.headers };
  }

  private async send(method: string, url: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.accessToken}`,
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    };
    const init: RequestInit = { headers };
    if (method !== "GET") {
      init.method = method;
      init.body = JSON.stringify(body);
      headers["Content-Type"] = "application/json";
    }
    try {
      return await this.doFetch(url, init);
    } catch {
      throw new FreeAgentError(method === "GET" ? "upstream" : "outcome_unknown", 0, undefined, true);
    }
  }
}
