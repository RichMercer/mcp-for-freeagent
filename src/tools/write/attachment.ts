import { z } from "zod";
import { hasAttachment, InvalidInputError, pathId } from "../common";
import type { ToolContext } from "../types";

export const MAX_ATTACHMENT_BYTES = 1_048_576;

export const attachmentInput = z.strictObject({
  file_name: z.string().min(1).describe("File name including extension, e.g. receipt.pdf."),
  content_type: z
    .enum(["application/pdf", "image/png", "image/jpeg", "image/gif"])
    .describe("MIME type: application/pdf, image/png, image/jpeg or image/gif."),
  data: z.string().describe("The file contents as base64. Whitespace and line breaks are ignored. At most 1 MB once decoded."),
  description: z.string().optional().describe("Optional description of the file."),
});

export type AttachmentInput = z.infer<typeof attachmentInput>;

export interface FreeAgentAttachment {
  data: string;
  file_name: string;
  content_type: string;
  description?: string;
}

// FreeAgent's documentation names the PDF type application/x-pdf.
const SENT_CONTENT_TYPE: Record<string, string> = { "application/pdf": "application/x-pdf" };

// Base64 of MAX_ATTACHMENT_BYTES is 1,398,104 characters; allow half as much again for line breaks.
const MAX_RAW_CHARACTERS = Math.ceil(1.5 * 1_398_104);
const TOO_LARGE = "The file is larger than 1 MB, the most this server accepts.";

export function toFreeAgentAttachment(input: AttachmentInput): FreeAgentAttachment {
  if (input.data.length > MAX_RAW_CHARACTERS) throw new InvalidInputError(TOO_LARGE);
  const data = input.data.replace(/\s+/g, "");
  if (data === "" || !/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4 !== 0) {
    throw new InvalidInputError("The file data is not valid base64.");
  }
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  // Size comes from the length alone; the data is never decoded.
  if ((data.length * 3) / 4 - padding > MAX_ATTACHMENT_BYTES) {
    throw new InvalidInputError(TOO_LARGE);
  }
  const out: FreeAgentAttachment = {
    data,
    file_name: input.file_name,
    content_type: SENT_CONTENT_TYPE[input.content_type] ?? input.content_type,
  };
  if (input.description !== undefined) out.description = input.description;
  return out;
}

// This server never replaces an attachment, so a record that has one is refused before any change.
export async function assertNoAttachment(ctx: ToolContext, kind: "bill" | "expense", id: string): Promise<void> {
  const collection = kind === "bill" ? "bills" : "expenses";
  const body = await ctx.client.get<Record<string, unknown>>(`/${collection}/${pathId(id, kind)}`);
  const record = body !== null && typeof body === "object" ? body[kind] : undefined;
  if (record === null || typeof record !== "object") {
    throw new InvalidInputError(`Could not read that ${kind} to check for an existing attachment, so nothing was changed.`);
  }
  if (hasAttachment(record)) {
    throw new InvalidInputError(
      `That ${kind} already has an attachment. This server never replaces attachments; remove the existing one in FreeAgent first if it should be replaced.`,
    );
  }
}
