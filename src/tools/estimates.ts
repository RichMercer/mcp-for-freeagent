import { z } from "zod";
import { dateParams, getOrList, idParam, limitParam, updatedSinceParam, refParam, resourceFilter } from "./common";
import type { ToolDef } from "./types";

const shape = {
  id: idParam,
  view: z
    .enum(["all", "recent", "draft", "non_draft", "sent", "approved", "rejected", "invoiced"])
    .optional()
    .describe("all (default), recent, draft, non_draft, sent, approved, rejected or invoiced."),
  contact: refParam("Contact ID or URL."),
  project: refParam("Project ID or URL."),
  invoice: refParam("Invoice ID or URL."),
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
        contact: resourceFilter(ctx, "contacts", a.contact, "contact"),
        project: resourceFilter(ctx, "projects", a.project, "project"),
        invoice: resourceFilter(ctx, "invoices", a.invoice, "invoice"),
        nested_estimate_items: a.nested_estimate_items,
        from_date: a.from_date,
        to_date: a.to_date,
        updated_since: a.updated_since,
      },
      limit: a.limit,
    }),
};
