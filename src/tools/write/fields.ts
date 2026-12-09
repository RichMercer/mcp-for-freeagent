import { z } from "zod";
import { InvalidInputError, jsonResult, resourceFilter, trimNestedAttachments } from "../common";
import type { ToolContext, ToolResult } from "../types";

const toText = (v: unknown) => (typeof v === "number" ? String(v) : v);

// Models often send numbers for money; FreeAgent wants decimal strings.
export const money = () =>
  z.preprocess(toText, z.string().regex(/^-?\d+(\.\d{1,2})?$/, "Use a decimal amount with at most two decimal places, e.g. 12.50"));

export const rate = () =>
  z.preprocess(toText, z.string().regex(/^\d+(\.\d+)?$/, "Use a non-negative decimal number, e.g. 20 or 7.5"));

export const date = () => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

// FreeAgent's bills and expenses docs omit Monthly from this list; its recurring invoices docs include it.
const RECURRING = ["Weekly", "Two Weekly", "Four Weekly", "Monthly", "Two Monthly", "Quarterly", "Biannually", "Annually", "2-Yearly"] as const;

export const recurring = (what: string) =>
  z
    .enum(RECURRING)
    .describe(`How often FreeAgent creates this ${what} again: Weekly, Two Weekly, Four Weekly, Monthly, Two Monthly, Quarterly, Biannually, Annually or 2-Yearly.`);

export const recurringEndDate = (what: string) =>
  date().describe(`When the ${what} stops repeating, YYYY-MM-DD. Leave out to repeat with no end date.`);

export const ecStatus = () =>
  z
    .enum(["UK/Non-EC", "EC Goods", "EC Services", "Reverse Charge"])
    .describe("VAT status for reporting: UK/Non-EC, EC Goods, EC Services or Reverse Charge.");

export const salesTaxStatus = () => z.enum(["TAXABLE", "EXEMPT", "OUT_OF_SCOPE"]).describe("TAXABLE, EXEMPT or OUT_OF_SCOPE.");

// Converts an ID or resource URL to a full resource URL; undefined passes through.
export function ref(
  ctx: ToolContext,
  collection: string,
  value: string | number | undefined,
  label: string,
): string | undefined {
  return resourceFilter(ctx, collection, value, label);
}

export function requireSomeField(args: Record<string, unknown>, keys: string[]): void {
  if (!keys.some((k) => args[k] !== undefined)) throw new InvalidInputError("Give at least one field to change.");
}

export function recordResult(body: unknown, key: string): ToolResult {
  const record = body !== null && typeof body === "object" && key in body ? (body as Record<string, unknown>)[key] : body;
  return jsonResult(trimNestedAttachments(record));
}

export const WRITE_CREATE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false } as const;
export const WRITE_UPDATE = { ...WRITE_CREATE, idempotentHint: true } as const;
