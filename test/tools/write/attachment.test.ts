import { z } from "zod";
import { runTool } from "../../../src/mcp";
import { attachFileTool } from "../../../src/tools/write/attach_file";
import { toFreeAgentAttachment } from "../../../src/tools/write/attachment";
import { writeTools } from "../../../src/tools/write/registry";
import { makeCtx, mockFreeAgent } from "../../helpers/mock-freeagent";

async function run(args: Record<string, unknown>, routes: Record<string, unknown>) {
  const { fetch, requests } = mockFreeAgent(routes);
  const parsed = z.strictObject(attachFileTool.inputSchema).parse(args);
  const res = await runTool(attachFileTool, parsed, makeCtx(fetch, { canWrite: true }));
  return { res, requests };
}

const file = (over: Record<string, unknown> = {}) => ({
  file_name: "r.png",
  content_type: "image/png",
  data: "QUJD",
  ...over,
});

const MAX = 1_048_576;
// n decoded bytes as base64 made of "A" characters (zero bytes) plus padding.
function b64OfSize(n: number): string {
  const full = Math.floor(n / 3);
  const rem = n % 3;
  return "A".repeat(full * 4) + (rem === 1 ? "AA==" : rem === 2 ? "AAA=" : "");
}

describe("toFreeAgentAttachment", () => {
  it("accepts base64 wrapped in newlines and spaces and sends it without whitespace", () => {
    const out = toFreeAgentAttachment({ file_name: "a.png", content_type: "image/png", data: "QU\nJD\r\n QUJD " });
    expect(out.data).toBe("QUJDQUJD");
  });

  it.each(["QU*D", "QUJ", "QUJDQ", "QU=D", "=QUJ"])("refuses %j with the base64 message", (data) => {
    expect(() => toFreeAgentAttachment({ file_name: "a", content_type: "image/png", data })).toThrow(
      "The file data is not valid base64.",
    );
  });

  it("refuses empty or whitespace-only data with the base64 message", () => {
    for (const data of ["", " \n\t "]) {
      expect(() => toFreeAgentAttachment({ file_name: "a", content_type: "image/png", data })).toThrow(
        "The file data is not valid base64.",
      );
    }
  });

  it("refuses very long input with the 1 MB message before looking at its characters", () => {
    // Not valid base64, but the size check comes first.
    const data = "*".repeat(2_097_157);
    expect(() => toFreeAgentAttachment({ file_name: "a", content_type: "image/png", data })).toThrow(
      "The file is larger than 1 MB, the most this server accepts.",
    );
  });

  it("accepts exactly 1,048,576 decoded bytes and refuses one more", () => {
    expect(b64OfSize(MAX)).toHaveLength(Math.ceil(MAX / 3) * 4);
    expect(() => toFreeAgentAttachment({ file_name: "a", content_type: "image/png", data: b64OfSize(MAX) })).not.toThrow();
    expect(() => toFreeAgentAttachment({ file_name: "a", content_type: "image/png", data: b64OfSize(MAX + 1) })).toThrow(
      "The file is larger than 1 MB, the most this server accepts.",
    );
  });

  it("sends application/pdf as application/x-pdf and keeps the description", () => {
    const out = toFreeAgentAttachment({ file_name: "a.pdf", content_type: "application/pdf", data: "QUJD", description: "d" });
    expect(out).toEqual({ data: "QUJD", file_name: "a.pdf", content_type: "application/x-pdf", description: "d" });
  });

  it("leaves other content types unchanged and omits an absent description", () => {
    expect(toFreeAgentAttachment({ file_name: "a", content_type: "image/gif", data: "QUJD" })).toEqual({
      data: "QUJD",
      file_name: "a",
      content_type: "image/gif",
    });
  });
});

describe("attach_file", () => {
  it("is a registered write tool with create annotations", () => {
    expect(writeTools).toContain(attachFileTool);
    expect(attachFileTool.write).toBe(true);
    expect(attachFileTool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    expect(attachFileTool.description).toContain("the limit is 1 MB");
  });

  it("rejects an unknown target and an unknown content type", () => {
    const schema = z.strictObject(attachFileTool.inputSchema);
    expect(() => schema.parse({ target: "invoice", id: "1", file: file() })).toThrow();
    expect(() => schema.parse({ target: "bill", id: "1", file: file({ content_type: "text/plain" }) })).toThrow();
  });

  it.each([
    ["bill", "bills", { attachment: { url: "a" } }],
    ["bill", "bills", { attachments: [{ url: "a" }] }],
    ["expense", "expenses", { attachment: { url: "a" } }],
    ["expense", "expenses", { attachments: [{ url: "a" }] }],
  ])("refuses a %s that already has an attachment (%j) and sends no PUT", async (kind, coll, existing) => {
    const { res, requests } = await run({ target: kind, id: "5", file: file() }, { [`/${coll}/5`]: { [kind]: existing } });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toBe(
      `That ${kind} already has an attachment. This server never replaces attachments; remove the existing one in FreeAgent first if it should be replaced.`,
    );
    expect(requests.map((r) => r.method)).toEqual(["GET"]);
  });

  it("GETs then PUTs {bill: {attachment}} for a bill without an attachment", async () => {
    const { res, requests } = await run(
      { target: "bill", id: "5", file: file({ data: "QU JD", content_type: "application/pdf", description: "scan" }) },
      { "/bills/5": { bill: { url: "b" } }, "PUT /bills/5": { bill: { url: "b", attachment: { file_name: "r.png" } } } },
    );
    expect(requests.map((r) => `${r.method} ${r.url.pathname}`)).toEqual(["GET /v2/bills/5", "PUT /v2/bills/5"]);
    expect(requests[1]!.body).toEqual({
      bill: { attachment: { data: "QUJD", file_name: "r.png", content_type: "application/x-pdf", description: "scan" } },
    });
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(res.content[0]!.text).url).toBe("b");
  });

  it("GETs then PUTs {expense: {attachment}} for an expense without an attachment", async () => {
    const { requests } = await run(
      { target: "expense", id: "https://api.sandbox.freeagent.com/v2/expenses/9", file: file() },
      { "/expenses/9": { expense: { url: "e" } }, "PUT /expenses/9": { expense: { url: "e" } } },
    );
    expect(requests[1]!.method).toBe("PUT");
    expect(requests[1]!.body).toEqual({ expense: { attachment: { data: "QUJD", file_name: "r.png", content_type: "image/png" } } });
  });

  it("POSTs to the explanation attachments path and never uses PUT there", async () => {
    const { res, requests } = await run(
      { target: "bank_transaction_explanation", id: "7", file: file() },
      { "POST /bank_transaction_explanations/7/attachments": { attachments: [{ file_name: "r.png" }] } },
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe("POST");
    expect(requests[0]!.url.pathname).toBe("/v2/bank_transaction_explanations/7/attachments");
    expect(requests[0]!.body).toEqual({ attachments: [{ data: "QUJD", file_name: "r.png", content_type: "image/png" }] });
    expect(JSON.parse(res.content[0]!.text)).toEqual([{ file_name: "r.png" }]);
  });

  it("refuses invalid data before any request", async () => {
    const { res, requests } = await run({ target: "bill", id: "5", file: file({ data: "!!!" }) }, {});
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toBe("The file data is not valid base64.");
    expect(requests).toHaveLength(0);
  });

  it("refuses an invalid id before any request", async () => {
    const { res, requests } = await run({ target: "bill", id: "../x", file: file() }, {});
    expect(res.isError).toBe(true);
    expect(requests).toHaveLength(0);
  });

  it("refuses when the record cannot be read in the expected shape, and sends no PUT", async () => {
    for (const body of [{}, null]) {
      const { res, requests } = await run({ target: "bill", id: "5", file: file() }, { "/bills/5": body });
      expect(res.isError).toBe(true);
      expect(res.content[0]!.text).toBe("Could not read that bill to check for an existing attachment, so nothing was changed.");
      expect(requests.map((r) => r.method)).toEqual(["GET"]);
    }
  });

  const URLS = { content_src: "https://x/a", content_src_medium: "https://x/b", content_src_small: "https://x/c", expires_at: "2030-01-01" };

  it.each([
    ["bill", "PUT /bills/5", { bill: { url: "b", attachment: { file_name: "r.png", ...URLS } } }],
    ["expense", "PUT /expenses/5", { expense: { url: "e", attachment: { file_name: "r.png", ...URLS } } }],
    ["bank_transaction_explanation", "POST /bank_transaction_explanations/5/attachments", { attachments: [{ file_name: "r.png", ...URLS }] }],
    ["bank_transaction_explanation", "POST /bank_transaction_explanations/5/attachments", { attachment: { file_name: "r.png", ...URLS } }],
    ["bank_transaction_explanation", "POST /bank_transaction_explanations/5/attachments", { other: { attachment: { file_name: "r.png", ...URLS } } }],
  ])("removes download URLs from the %s result (%s)", async (target, key, response) => {
    const get = target === "bill" ? { "/bills/5": { bill: {} } } : target === "expense" ? { "/expenses/5": { expense: {} } } : {};
    const { res } = await run({ target, id: "5", file: file() }, { ...get, [key]: response });
    expect(res.isError).toBeFalsy();
    for (const f of Object.keys(URLS)) expect(res.content[0]!.text).not.toContain(f);
    expect(res.content[0]!.text).toContain("r.png");
  });
});
