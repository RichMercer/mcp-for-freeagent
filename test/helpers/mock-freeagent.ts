import { FreeAgentClient } from "../../src/freeagent/client";
import { apiBase } from "../../src/freeagent/env";
import type { ToolContext } from "../../src/tools/types";

type Route = unknown | ((url: URL) => Response);

// Routes are keyed by pathname relative to the sandbox API base, e.g. "/contacts".
export function mockFreeAgent(routes: Record<string, Route>): { fetch: typeof fetch; calls: URL[] } {
  const calls: URL[] = [];
  const basePath = new URL(apiBase("sandbox")).pathname;
  const mock = async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    calls.push(url);
    const key = url.pathname.startsWith(basePath) ? url.pathname.slice(basePath.length) : url.pathname;
    if (!Object.prototype.hasOwnProperty.call(routes, key)) return new Response("{}", { status: 404 });
    const route = routes[key];
    if (typeof route === "function") return (route as (u: URL) => Response)(url);
    return new Response(JSON.stringify(route), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { fetch: mock as typeof fetch, calls };
}

export function makeCtx(fetchImpl: typeof fetch): ToolContext {
  return {
    client: new FreeAgentClient({ accessToken: "test-token", env: "sandbox", fetch: fetchImpl, sleep: async () => {} }),
    env: "sandbox",
    revokeOwnGrant: vi.fn(async () => undefined),
  };
}
