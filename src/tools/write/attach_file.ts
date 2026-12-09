import { z } from "zod";
import { idString, jsonResult, pathId } from "../common";
import type { ToolDef } from "../types";
import { assertNoAttachment, attachmentInput, toFreeAgentAttachment } from "./attachment";
import { recordResult, WRITE_CREATE } from "./fields";

const shape = {
  target: z.enum(["bill", "expense", "bank_transaction_explanation"]).describe("What to attach the file to."),
  id: idString().describe("The ID or resource URL of the bill, expense or bank transaction explanation."),
  file: attachmentInput,
};

const DOWNLOAD_FIELDS = new Set(["content_src", "content_src_medium", "content_src_small", "expires_at"]);

// Removes short-lived download URLs wherever they appear, whatever shape FreeAgent answers with.
function stripDownloadUrls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripDownloadUrls);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([k]) => !DOWNLOAD_FIELDS.has(k))
      .map(([k, v]) => [k, stripDownloadUrls(v)]),
  );
}

function explanationResult(body: unknown): unknown {
  const wrapper = body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {};
  return stripDownloadUrls("attachments" in wrapper ? wrapper.attachments : "attachment" in wrapper ? wrapper.attachment : body);
}

export const attachFileTool: ToolDef<typeof shape> = {
  name: "attach_file",
  description:
    "Attaches a file (PDF, PNG, JPEG or GIF) to a bill, an expense or a bank transaction explanation in FreeAgent. Never replaces an attachment: a bill or expense that already has one is refused. Files travel through the conversation as base64, so small files work best; the limit is 1 MB.",
  inputSchema: shape,
  annotations: WRITE_CREATE,
  write: true,
  handler: async (args, ctx) => {
    const id = pathId(args.id, args.target.replaceAll("_", " "));
    const attachment = toFreeAgentAttachment(args.file);
    if (args.target === "bank_transaction_explanation") {
      const body = await ctx.client.post<unknown>(`/bank_transaction_explanations/${id}/attachments`, {
        attachments: [attachment],
      });
      return jsonResult(explanationResult(body));
    }
    await assertNoAttachment(ctx, args.target, id);
    const collection = args.target === "bill" ? "bills" : "expenses";
    const body = await ctx.client.put<unknown>(`/${collection}/${id}`, { [args.target]: { attachment } });
    return recordResult(body, args.target);
  },
};
