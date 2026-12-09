import { z } from "zod";
import { InvalidInputError, idString, pathId } from "../common";
import type { ToolDef } from "../types";
import { recordResult, requireSomeField, WRITE_CREATE, WRITE_UPDATE } from "./fields";

const text = (what: string) => z.string().optional().describe(what);

const contactFields = {
  organisation_name: text("Organisation name."),
  first_name: text("First name."),
  last_name: text("Last name."),
  email: text("Email address."),
  billing_email: text("Email address for invoices."),
  phone_number: text("Phone number."),
  mobile: text("Mobile number."),
  address1: text("Address line 1."),
  address2: text("Address line 2."),
  address3: text("Address line 3."),
  town: text("Town or city."),
  region: text("Region or county."),
  postcode: text("Postcode."),
  country: text("Country name."),
  contact_name_on_invoices: z.boolean().optional().describe("Show the person's name on invoices."),
  default_payment_terms_in_days: z.number().int().min(0).max(365).optional().describe("Default payment terms in days (0 to 365)."),
  locale: text("Language of invoices and emails, e.g. en."),
  sales_tax_registration_number: text("Sales tax (VAT) registration number."),
  charge_sales_tax: z.enum(["Auto", "Always", "Never"]).optional().describe("Whether to charge sales tax: Auto, Always or Never."),
};

const CONTACT_KEYS = Object.keys(contactFields);

function pick(args: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (args[k] !== undefined) out[k] = args[k];
  return out;
}

const createShape = contactFields;

export const createContactTool: ToolDef<typeof createShape> = {
  name: "create_contact",
  description:
    "Creates a new client or supplier contact in FreeAgent. Give organisation_name, or both first_name and last_name. Cannot delete contacts. Use contacts to check whether the contact already exists.",
  inputSchema: createShape,
  annotations: WRITE_CREATE,
  write: true,
  handler: async (args, ctx) => {
    const a = args as Record<string, unknown>;
    if (!a.organisation_name && !(a.first_name && a.last_name)) {
      throw new InvalidInputError("Give organisation_name, or both first_name and last_name.");
    }
    const body = await ctx.client.post<unknown>("/contacts", { contact: pick(a, CONTACT_KEYS) });
    return recordResult(body, "contact");
  },
};

const updateShape = {
  id: idString().describe("The contact ID or resource URL. Use contacts to find the ID."),
  ...contactFields,
  status: z.enum(["Active", "Hidden"]).optional().describe("Active, or Hidden to hide the contact."),
};

export const updateContactTool: ToolDef<typeof updateShape> = {
  name: "update_contact",
  description:
    "Changes the given fields of an existing contact in FreeAgent; fields not given are left as they are. Setting status to Hidden hides the contact. Cannot delete contacts. Use contacts to find the ID.",
  inputSchema: updateShape,
  annotations: WRITE_UPDATE,
  write: true,
  handler: async (args, ctx) => {
    const a = args as Record<string, unknown>;
    const id = pathId(args.id, "contact");
    const keys = [...CONTACT_KEYS, "status"];
    requireSomeField(a, keys);
    const fields = pick(a, keys);
    const body = await ctx.client.put<unknown>(`/contacts/${id}`, { contact: fields });
    return recordResult(body, "contact");
  },
};
