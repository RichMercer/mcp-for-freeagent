import { z } from "zod";
import { errorResult, getOrList, idParam, InvalidInputError, jsonResult, limitParam, refParam, resourceFilter } from "./common";
import type { ToolDef } from "./types";

const shape = {
  kind: z
    .enum(["cis_bands", "cis_settings", "tracking_groups", "email_addresses", "notes"])
    .describe(
      "cis_bands (UK CIS subcontractors), cis_settings, tracking_groups, email_addresses (verified senders) or notes (needs contact or project).",
    ),
  id: idParam,
  contact: refParam("notes only: contact ID or URL. Provide contact or project unless id is given."),
  project: refParam("notes only: project ID or URL. Provide contact or project unless id is given."),
  include_hidden: z.boolean().optional().describe("tracking_groups only: include hidden groups."),
  order_by: z.enum(["name", "status", "labels_count"]).optional().describe("tracking_groups only: name (default), status or labels_count."),
  reverse: z.boolean().optional().describe("tracking_groups only: true for descending order."),
  limit: limitParam,
};

export const referenceDataTool: ToolDef<typeof shape> = {
  name: "reference_data",
  description:
    "Reference data: CIS bands and settings, tracking groups, verified sender email addresses, and notes on a contact or project. Requires FreeAgent access level: Estimates and Invoices (cis_bands), Full Access (cis_settings), My Money (tracking_groups), Time (email_addresses) or Contacts and Projects (notes).",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async (a, ctx) => {
    switch (a.kind) {
      case "cis_settings": {
        const body = await ctx.client.get<Record<string, unknown>>("/cis_settings");
        return jsonResult(body !== null && typeof body === "object" && "cis_settings" in body ? body.cis_settings : body);
      }
      case "cis_bands":
        return getOrList(ctx, { path: "/cis_bands", collectionKey: "available_bands", singularKey: "cis_band", query: {}, limit: a.limit });
      case "email_addresses":
        return getOrList(ctx, { path: "/email_addresses", collectionKey: "email_addresses", singularKey: "email_address", query: {}, limit: a.limit });
      case "tracking_groups":
        return getOrList(ctx, {
          path: "/tracking_groups",
          collectionKey: "tracking_groups",
          singularKey: "tracking_group",
          id: a.id,
          query: { include_hidden: a.include_hidden, order_by: a.order_by, reverse: a.reverse },
          limit: a.limit,
        });
      case "notes": {
        const contact = resourceFilter(ctx, "contacts", a.contact, "contact");
        const project = resourceFilter(ctx, "projects", a.project, "project");
        if (a.id === undefined && contact === undefined && project === undefined) {
          return errorResult(new InvalidInputError("notes requires contact or project (or id)."));
        }
        return getOrList(ctx, { path: "/notes", collectionKey: "notes", singularKey: "note", id: a.id, query: { contact, project }, limit: a.limit });
      }
    }
  },
};
