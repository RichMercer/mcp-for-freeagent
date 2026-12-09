import { z } from "zod";
import { toResourceUrl } from "../freeagent/ids";
import { dateParams, getOrList, idParam, limitParam, updatedSinceParam } from "./common";
import type { ToolDef } from "./types";

const shape = {
  kind: z.enum(["one_off", "recurring"]).default("one_off").describe("one_off (default) or recurring invoices."),
  id: idParam,
  view: z
    .string()
    .optional()
    .describe(
      "One-off: all (default), recent_open_or_overdue, open, overdue, open_or_overdue, draft, paid, scheduled_to_email, thank_you_emails, reminder_emails, last_N_months (for example last_3_months). Recurring: draft, active, inactive.",
    ),
  contact: z.union([z.string(), z.number()]).optional().describe("Contact ID or URL."),
  project: z.union([z.string(), z.number()]).optional().describe("One-off only: project ID or URL."),
  sort: z
    .string()
    .regex(/^-?(created_at|updated_at)$/, "Use created_at or updated_at, optionally prefixed with -")
    .optional()
    .describe("One-off only: created_at (default) or updated_at. Prefix with - for descending."),
  nested_invoice_items: z.boolean().optional().describe("One-off only: include invoice items in each invoice."),
  ...dateParams,
  updated_since: updatedSinceParam.describe("One-off only: records updated at or after this ISO 8601 timestamp."),
  limit: limitParam,
};

export const invoicesTool: ToolDef<typeof shape> = {
  name: "invoices",
  description:
    "Sales invoices (one_off, default) or recurring invoice templates (recurring), or one by id. Filter by view, contact, project, sort and dates. Requires FreeAgent access level: Estimates and Invoices.",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async (a, ctx) => {
    const contact = a.contact === undefined ? undefined : toResourceUrl(ctx.env, "contacts", a.contact);
    if (a.kind === "recurring") {
      return getOrList(ctx, {
        path: "/recurring_invoices",
        collectionKey: "recurring_invoices",
        singularKey: "recurring_invoice",
        id: a.id,
        query: { view: a.view, contact },
        limit: a.limit,
      });
    }
    return getOrList(ctx, {
      path: "/invoices",
      collectionKey: "invoices",
      singularKey: "invoice",
      id: a.id,
      query: {
        view: a.view,
        contact,
        project: a.project === undefined ? undefined : toResourceUrl(ctx.env, "projects", a.project),
        sort: a.sort,
        nested_invoice_items: a.nested_invoice_items,
        from_date: a.from_date,
        to_date: a.to_date,
        updated_since: a.updated_since,
      },
      limit: a.limit,
    });
  },
};
