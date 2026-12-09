import { z } from "zod";
import { jsonResult } from "./common";
import type { ToolDef } from "./types";

const SECTIONS = {
  details: { path: "/company", key: "company" },
  me: { path: "/users/me", key: "user" },
  business_categories: { path: "/company/business_categories", key: "business_categories" },
  tax_timeline: { path: "/company/tax_timeline", key: "timeline_items" },
} as const;

const shape = {
  section: z
    .enum(["details", "me", "business_categories", "tax_timeline"])
    .default("details")
    .describe(
      "details: the company record (default). me: the signed-in user's profile. business_categories: the company's business categories. tax_timeline: upcoming tax events.",
    ),
};

export const companyTool: ToolDef<typeof shape> = {
  name: "company",
  description:
    "Company details, the signed-in user's profile, business categories, or the tax timeline, chosen with section. Requires FreeAgent access level: Time (details, me and business_categories) or Tax, Accounting and Users (tax_timeline).",
  inputSchema: shape,
  annotations: { readOnlyHint: true },
  handler: async ({ section }, ctx) => {
    const { path, key } = SECTIONS[section];
    const body = await ctx.client.get<Record<string, unknown>>(path);
    return jsonResult(body !== null && typeof body === "object" && key in body ? body[key] : body);
  },
};
