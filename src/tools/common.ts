import { z } from "zod";
import type { ListResult, Query } from "../freeagent/client";
import { FreeAgentError } from "../freeagent/errors";
import { toId, toResourceUrl } from "../freeagent/ids";
import type { ToolContext, ToolResult } from "./types";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

// IDs and resource URLs are published as a single string type so that clients
// with a single-type schema dialect accept them; a bare numeric ID is still
// accepted and converted to a string before validation.
export const idString = () => z.preprocess((v) => (typeof v === "number" ? String(v) : v), z.string());

export const idParam = idString()
  .optional()
  .describe("A FreeAgent ID or resource URL. When given, returns that single record.");

export const dateParams = {
  from_date: z.string().regex(DATE, "Use YYYY-MM-DD").optional().describe("Start date, YYYY-MM-DD."),
  to_date: z.string().regex(DATE, "Use YYYY-MM-DD").optional().describe("End date, YYYY-MM-DD."),
};

export const updatedSinceParam = z
  .string()
  .optional()
  .describe("Only records updated at or after this ISO 8601 timestamp.");

export const limitParam = z
  .number()
  .int()
  .min(1)
  .max(1000)
  .default(100)
  .describe("Maximum records to return (1 to 1000, default 100).");

export function jsonResult(value: unknown): ToolResult {
  // Compact: indentation costs CPU on the Worker and tokens in the client.
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

// Thrown for bad caller input; its message is safe to show to the user.
export class InvalidInputError extends Error {}

export const refParam = (description: string) => idString().optional().describe(description);

export function resourceFilter(
  ctx: ToolContext,
  collection: string,
  value: string | number | undefined,
  label: string,
): string | undefined {
  if (value === undefined) return undefined;
  try {
    return toResourceUrl(ctx.env, collection, value);
  } catch {
    throw new InvalidInputError(`That ${label} is not a valid FreeAgent ID or URL.`);
  }
}

// Validates an ID before it is interpolated into a request path.
export function pathId(value: string | number, label: string): string {
  try {
    return toId(value);
  } catch {
    throw new InvalidInputError(`That ${label} is not a valid FreeAgent ID or URL.`);
  }
}

export function errorResult(err: unknown): ToolResult {
  const message =
    err instanceof FreeAgentError || err instanceof InvalidInputError ? err.message : "Unexpected error";
  return { content: [{ type: "text", text: message }], isError: true };
}

const ATTACHMENT_FIELDS = ["content_src", "content_src_medium", "content_src_small", "expires_at"];

function stripAttachment(a: unknown): unknown {
  if (a === null || typeof a !== "object" || Array.isArray(a)) return a;
  const copy = { ...(a as Record<string, unknown>) };
  for (const f of ATTACHMENT_FIELDS) delete copy[f];
  return copy;
}

// Removes short-lived download URLs from nested attachments without mutating the input.
export function trimNestedAttachments<T>(record: T): T {
  if (record === null || typeof record !== "object") return record;
  const copy = { ...(record as Record<string, unknown>) };
  if (Array.isArray(copy.attachments)) copy.attachments = copy.attachments.map(stripAttachment);
  if (copy.attachment !== undefined) copy.attachment = stripAttachment(copy.attachment);
  return copy as T;
}

export function listResult<T>(r: ListResult<T>, trim?: (t: T) => T, hint?: string): ToolResult {
  const out: Record<string, unknown> = {
    items: trim ? r.items.map(trim) : r.items,
    total: r.total,
    truncated: r.truncated,
    scanned: r.scanned,
  };
  if (r.truncated) out.hint = hint ?? "More records exist; narrow the date range or raise limit (max 1000).";
  return jsonResult(out);
}

export interface GetOrListSpec {
  path: string;
  collectionKey: string;
  singularKey: string;
  id?: string | number | undefined;
  query: Query;
  limit: number;
  trim?: (t: unknown) => unknown;
}

export async function getOrList(ctx: ToolContext, spec: GetOrListSpec): Promise<ToolResult> {
  if (spec.id !== undefined) {
    let id: string;
    try {
      id = toId(spec.id);
    } catch {
      return errorResult(new InvalidInputError("That ID is not a valid FreeAgent ID or URL."));
    }
    const body = await ctx.client.get<Record<string, unknown>>(`${spec.path}/${id}`);
    return jsonResult(body !== null && typeof body === "object" && spec.singularKey in body ? body[spec.singularKey] : body);
  }
  const result = await ctx.client.list<unknown>(spec.path, spec.collectionKey, spec.query, spec.limit);
  return listResult(result, spec.trim);
}

// FreeAgent's documentation shows a single attachment object; an attachments array is accepted as well.
export function hasAttachment(record: unknown): boolean {
  if (record === null || typeof record !== "object") return false;
  const { attachment, attachments } = record as { attachment?: unknown; attachments?: unknown };
  const single = attachment !== null && typeof attachment === "object" && !Array.isArray(attachment);
  return single || (Array.isArray(attachments) && attachments.length > 0);
}
