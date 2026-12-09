import { z } from "zod";
import { getOrList, idParam, limitParam, updatedSinceParam } from "./common";
import type { ToolDef } from "./types";

const shape = {
  id: idParam,
  view: z
    .enum(["all", "active", "clients", "suppliers", "active_projects", "completed_projects", "open_clients", "open_suppliers", "hidden"])
    .optional()
    .describe(
      "Which contacts: active (default), all, clients, suppliers, active_projects (clients with active projects), completed_projects (clients with completed invoices), open_clients (open invoices), open_suppliers (open bills), hidden.",
    ),
  sort: z
    .string()
    .regex(/^-?(name|created_at|updated_at)$/, "Use name, created_at or updated_at, optionally prefixed with -")
    .optional()
    .describe("Sort by name (default), created_at or updated_at. Prefix with - for descending."),
  updated_since: updatedSinceParam,
  limit: limitParam,
};

export const contactsTool: ToolDef<typeof shape> = {
  name: "contacts",
  description:
    "Clients and suppliers, or one contact by id. Filter with view, sort and updated_since. Requires FreeAgent access level: Time.",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async ({ id, view, sort, updated_since, limit }, ctx) =>
    getOrList(ctx, {
      path: "/contacts",
      collectionKey: "contacts",
      singularKey: "contact",
      id,
      query: { view, sort, updated_since },
      limit,
    }),
};
