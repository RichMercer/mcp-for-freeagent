import { z } from "zod";
import { toResourceUrl } from "../freeagent/ids";
import { dateParams, getOrList, idParam, limitParam, updatedSinceParam } from "./common";
import type { ToolDef } from "./types";

const shape = {
  id: idParam,
  view: z
    .enum(["all", "recent", "draft", "non_draft", "sent", "approved", "rejected", "invoiced"])
    .optional()
    .describe("all (default), recent, draft, non_draft, sent, approved, rejected or invoiced."),
  contact: z.union([z.string(), z.number()]).optional().describe("Contact ID or URL."),
  project: z.union([z.string(), z.number()]).optional().describe("Project ID or URL."),
  invoice: z.union([z.string(), z.number()]).optional().describe("Invoice ID or URL."),
  nested_estimate_items: z.boolean().optional().describe("Include estimate items in each estimate."),
  ...dateParams,
  updated_since: updatedSinceParam,
  limit: limitParam,
};

export const estimatesTool: ToolDef<typeof shape> = {
  name: "estimates",
  description:
    "Sales estimates (quotes), or one estimate by id. Filter by view, contact, project, invoice, date range and updated_since. Requires FreeAgent access level: Estimates and Invoices.",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async (a, ctx) =>
    getOrList(ctx, {
      path: "/estimates",
      collectionKey: "estimates",
      singularKey: "estimate",
      id: a.id,
      query: {
        view: a.view,
        contact: a.contact === undefined ? undefined : toResourceUrl(ctx.env, "contacts", a.contact),
        project: a.project === undefined ? undefined : toResourceUrl(ctx.env, "projects", a.project),
        invoice: a.invoice === undefined ? undefined : toResourceUrl(ctx.env, "invoices", a.invoice),
        nested_estimate_items: a.nested_estimate_items,
        from_date: a.from_date,
        to_date: a.to_date,
        updated_since: a.updated_since,
      },
      limit: a.limit,
    }),
};
