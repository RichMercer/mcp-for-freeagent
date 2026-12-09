import { z } from "zod";
import { dateParams, getOrList, idParam, limitParam, refParam, resourceFilter, trimNestedAttachments, updatedSinceParam } from "./common";
import type { ToolDef } from "./types";

const shape = {
  id: idParam,
  view: z
    .enum(["all", "open", "overdue", "open_or_overdue", "open_or_overdue_payments", "open_or_overdue_refunds", "paid", "recurring", "hire_purchase", "cis"])
    .optional()
    .describe("all (default), open, overdue, open_or_overdue, open_or_overdue_payments, open_or_overdue_refunds, paid, recurring, hire_purchase or cis."),
  contact: refParam("Contact ID or URL."),
  project: refParam("Project ID or URL."),
  nested_bill_items: z.boolean().optional().describe("Include bill items in each bill (larger response)."),
  ...dateParams,
  updated_since: updatedSinceParam,
  limit: limitParam,
};

export const billsTool: ToolDef<typeof shape> = {
  name: "bills",
  description:
    "Purchase bills from suppliers, or one bill by id. Filter by view, contact, project, date range and updated_since. Requires FreeAgent access level: Bills.",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async (a, ctx) =>
    getOrList(ctx, {
      path: "/bills",
      collectionKey: "bills",
      singularKey: "bill",
      id: a.id,
      query: {
        view: a.view,
        contact: resourceFilter(ctx, "contacts", a.contact, "contact"),
        project: resourceFilter(ctx, "projects", a.project, "project"),
        nested_bill_items: a.nested_bill_items,
        from_date: a.from_date,
        to_date: a.to_date,
        updated_since: a.updated_since,
      },
      limit: a.limit,
      trim: trimNestedAttachments,
    }),
};
