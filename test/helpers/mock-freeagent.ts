import { FreeAgentClient } from "../../src/freeagent/client";
import { apiBase } from "../../src/freeagent/env";
import type { ToolContext } from "../../src/tools/types";

type Route = unknown | ((url: URL, init?: RequestInit) => Response);

export interface RecordedRequest {
  method: string;
  url: URL;
  body: unknown;
}

// Routes are keyed by pathname relative to the sandbox API base, e.g. "/contacts".
// A key may carry a method prefix ("POST /bills"); method-specific keys are checked first.
export function mockFreeAgent(routes: Record<string, Route>): {
  fetch: typeof fetch;
  calls: URL[];
  requests: RecordedRequest[];
} {
  const calls: URL[] = [];
  const requests: RecordedRequest[] = [];
  const basePath = new URL(apiBase("sandbox")).pathname;
  const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(routes, key);
  const mock = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(url);
    let body: unknown;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    requests.push({ method, url, body });
    const path = url.pathname.startsWith(basePath) ? url.pathname.slice(basePath.length) : url.pathname;
    const key = has(`${method} ${path}`) ? `${method} ${path}` : path;
    if (!has(key)) return new Response("{}", { status: 404 });
    const route = routes[key];
    if (typeof route === "function") return (route as (u: URL, i?: RequestInit) => Response)(url, init);
    return new Response(JSON.stringify(route), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { fetch: mock as typeof fetch, calls, requests };
}

export function makeCtx(fetchImpl: typeof fetch, opts: { canWrite?: boolean; userUrl?: string } = {}): ToolContext {
  return {
    client: new FreeAgentClient({ accessToken: "test-token", env: "sandbox", fetch: fetchImpl, sleep: async () => {} }),
    env: "sandbox",
    revokeOwnGrant: vi.fn(async () => undefined),
    canWrite: opts.canWrite ?? false,
    userUrl: opts.userUrl ?? "https://api.sandbox.freeagent.com/v2/users/1",
  };
}
