import { z } from "zod";
import { runTool } from "../../../src/mcp";
import { WRITE_CREATE, WRITE_UPDATE } from "../../../src/tools/write/fields";
import { explainBankTransactionTool, updateExplanationTool } from "../../../src/tools/write/explanations";
import { makeCtx, mockFreeAgent } from "../../helpers/mock-freeagent";

const BASE = "https://api.sandbox.freeagent.com/v2";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(tool: any, args: Record<string, unknown>, routes: Record<string, unknown> = {}) {
  const { fetch, requests } = mockFreeAgent(routes);
  const parsed = z.strictObject(tool.inputSchema).parse(args);
  const res = await runTool(tool, parsed, makeCtx(fetch, { canWrite: true }));
  return { res, requests };
}

const sent = (body: unknown) => (body as { bank_transaction_explanation: Record<string, unknown> }).bank_transaction_explanation;
const text = (res: { content: { text: string }[] }) => res.content[0]!.text;

const open = { bank_transaction: { unexplained_amount: "12.5" } };
const created = { bank_transaction_explanation: { url: `${BASE}/bank_transaction_explanations/77` } };
const routes = { "GET /bank_transactions/9": open, "POST /bank_transaction_explanations": created };
const base = { bank_transaction: 9, dated_on: "2026-01-02", gross_value: 12.5, description: "Paper" };

const NONE_OR_MANY =
  "Give exactly one of category, paid_bill, paid_invoice or transfer_bank_account, or give paid_user on its own or with a category.";
const EXPLAINED =
  "That bank transaction is already fully explained. Use update_bank_transaction_explanation to change an existing explanation.";

describe("explain_bank_transaction", () => {
  it("checks the transaction, then posts the explanation with a category URL", async () => {
    const { res, requests } = await run(explainBankTransactionTool, { ...base, category: 285 }, routes);
    expect(requests.map((r) => `${r.method} ${r.url.pathname}`)).toEqual([
      "GET /v2/bank_transactions/9",
      "POST /v2/bank_transaction_explanations",
    ]);
    expect(requests[1]!.body).toEqual({
      bank_transaction_explanation: {
        bank_transaction: `${BASE}/bank_transactions/9`,
        dated_on: "2026-01-02",
        gross_value: "12.5",
        description: "Paper",
        category: `${BASE}/categories/285`,
      },
    });
    expect(JSON.parse(text(res))).toEqual({ url: `${BASE}/bank_transaction_explanations/77` });
  });

  it.each([
    ["paid_bill", "bills"],
    ["paid_invoice", "invoices"],
    ["transfer_bank_account", "bank_accounts"],
  ])("links %s as a %s URL with no category", async (field, collection) => {
    const { requests } = await run(explainBankTransactionTool, { ...base, [field]: 4 }, routes);
    const body = sent(requests[1]!.body);
    expect(body[field]).toBe(`${BASE}/${collection}/4`);
    expect(body).not.toHaveProperty("category");
  });

  it("sends paid_user alone as a users URL for a smart user payment", async () => {
    const { requests } = await run(explainBankTransactionTool, { ...base, paid_user: 3 }, routes);
    const body = sent(requests[1]!.body);
    expect(body.paid_user).toBe(`${BASE}/users/3`);
    expect(body).not.toHaveProperty("category");
  });

  it("sends paid_user with a category", async () => {
    const { requests } = await run(explainBankTransactionTool, { ...base, paid_user: 3, category: 907 }, routes);
    expect(sent(requests[1]!.body)).toMatchObject({ paid_user: `${BASE}/users/3`, category: `${BASE}/categories/907` });
  });

  it.each([{ paid_bill: 2 }, { paid_invoice: 2 }, { transfer_bank_account: 2 }])(
    "refuses paid_user with %j, with no request",
    async (extra) => {
      const { res, requests } = await run(explainBankTransactionTool, { ...base, paid_user: 3, ...extra }, routes);
      expect(res.isError).toBe(true);
      expect(text(res)).toBe(NONE_OR_MANY);
      expect(requests).toHaveLength(0);
    },
  );

  it("sends ec_status and foreign_currency_value", async () => {
    const { requests } = await run(
      explainBankTransactionTool,
      { ...base, paid_bill: 4, ec_status: "Reverse Charge", foreign_currency_value: 100 },
      routes,
    );
    expect(sent(requests[1]!.body)).toMatchObject({ ec_status: "Reverse Charge", foreign_currency_value: "100" });
  });

  it("refuses two targets or none, with no request", async () => {
    for (const extra of [{ category: 1, paid_bill: 2 }, {}]) {
      const { res, requests } = await run(explainBankTransactionTool, { ...base, ...extra }, routes);
      expect(res.isError).toBe(true);
      expect(text(res)).toBe(NONE_OR_MANY);
      expect(requests).toHaveLength(0);
    }
  });

  it("refuses a fully explained transaction without posting", async () => {
    const { res, requests } = await run(explainBankTransactionTool, { ...base, category: 1 }, {
      ...routes,
      "GET /bank_transactions/9": { bank_transaction: { unexplained_amount: "0.0" } },
    });
    expect(res.isError).toBe(true);
    expect(text(res)).toBe(EXPLAINED);
    expect(requests.map((r) => r.method)).toEqual(["GET"]);
  });

  it("proceeds when unexplained_amount is missing", async () => {
    const { res, requests } = await run(explainBankTransactionTool, { ...base, category: 1 }, {
      ...routes,
      "GET /bank_transactions/9": { bank_transaction: {} },
    });
    expect(res.isError).toBeFalsy();
    expect(requests).toHaveLength(2);
  });

  it("does not accept bank_account", () => {
    expect(() => z.strictObject(explainBankTransactionTool.inputSchema).parse({ ...base, category: 1, bank_account: 3 })).toThrow();
  });

  it("sends optional fields as URLs or values", async () => {
    const { requests } = await run(
      explainBankTransactionTool,
      { ...base, category: 1, sales_tax_rate: 20, sales_tax_status: "TAXABLE", project: 8, receipt_reference: "R1" },
      routes,
    );
    expect(sent(requests[1]!.body)).toMatchObject({
      sales_tax_rate: "20",
      sales_tax_status: "TAXABLE",
      project: `${BASE}/projects/8`,
      receipt_reference: "R1",
    });
  });

  const attachment = { file_name: "a.pdf", content_type: "application/pdf", data: "QUJD" };

  it("posts the attachment to the new explanation", async () => {
    const { requests } = await run(
      explainBankTransactionTool,
      { ...base, category: 1, attachment },
      { ...routes, "POST /bank_transaction_explanations/77/attachments": { attachments: [{ file_name: "a.pdf" }] } },
    );
    expect(requests[1]!.body).not.toHaveProperty("bank_transaction_explanation.attachment");
    expect(requests[2]!.url.pathname).toBe("/v2/bank_transaction_explanations/77/attachments");
    expect(requests[2]!.body).toEqual({
      attachments: [{ data: "QUJD", file_name: "a.pdf", content_type: "application/x-pdf" }],
    });
  });

  it("returns the explanation with attachment_error when the attachment fails", async () => {
    const failing = () =>
      new Response(JSON.stringify({ errors: { error: { message: "File too odd" } } }), { status: 422, headers: { "content-type": "application/json" } });
    const { res } = await run(
      explainBankTransactionTool,
      { ...base, category: 1, attachment },
      { ...routes, "POST /bank_transaction_explanations/77/attachments": failing },
    );
    expect(res.isError).toBeFalsy();
    const out = JSON.parse(text(res));
    expect(out.url).toBe(`${BASE}/bank_transaction_explanations/77`);
    expect(out.attachment_error).toBe(
      "The explanation was created, but the file was not attached: FreeAgent rejected the change: File too odd. Add it with attach_file.",
    );
  });

  it("reports an unattached file when the created record has no url", async () => {
    const { res, requests } = await run(
      explainBankTransactionTool,
      { ...base, category: 1, attachment },
      { ...routes, "POST /bank_transaction_explanations": { bank_transaction_explanation: {} } },
    );
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(text(res)).attachment_error).toContain("the file was not attached");
    expect(requests).toHaveLength(2);
  });

  it("refuses a bad or oversized attachment before any request", async () => {
    const big = "A".repeat(Math.ceil(1_048_577 / 3) * 4);
    for (const [data, message] of [
      ["QU*D", "The file data is not valid base64."],
      [big, "The file is larger than 1 MB, the most this server accepts."],
    ] as const) {
      const { res, requests } = await run(explainBankTransactionTool, { ...base, category: 1, attachment: { ...attachment, data } }, routes);
      expect(res.isError).toBe(true);
      expect(text(res)).toBe(message);
      expect(requests).toEqual([]);
    }
  });

  it("says the attachment outcome is unknown when the attachment POST returns 5xx", async () => {
    const { res, requests } = await run(
      explainBankTransactionTool,
      { ...base, category: 1, attachment },
      { ...routes, "POST /bank_transaction_explanations/77/attachments": () => new Response("{}", { status: 503 }) },
    );
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(text(res)).attachment_error).toBe(
      "The explanation was created, but FreeAgent did not confirm whether the file was attached. Check the explanation with bank_transaction_explanations before using attach_file.",
    );
    expect(requests.map((r) => r.method)).toEqual(["GET", "POST", "POST"]);
  });

  it("says the file was probably attached when the attachment POST succeeds but the reply is unreadable", async () => {
    const { res, requests } = await run(
      explainBankTransactionTool,
      { ...base, category: 1, attachment },
      { ...routes, "POST /bank_transaction_explanations/77/attachments": () => new Response("<html>ok</html>", { status: 200 }) },
    );
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(text(res)).attachment_error).toBe(
      "The explanation was created, and FreeAgent probably attached the file but its reply could not be read. Check the explanation with bank_transaction_explanations before using attach_file.",
    );
    expect(requests.map((r) => r.method)).toEqual(["GET", "POST", "POST"]);
  });

  it("does not double the full stop when the FreeAgent message already ends with one", async () => {
    const failing = () =>
      new Response(JSON.stringify({ errors: { error: { message: "File too odd." } } }), { status: 422, headers: { "content-type": "application/json" } });
    const { res } = await run(
      explainBankTransactionTool,
      { ...base, category: 1, attachment },
      { ...routes, "POST /bank_transaction_explanations/77/attachments": failing },
    );
    const msg = JSON.parse(text(res)).attachment_error as string;
    expect(msg).toBe("The explanation was created, but the file was not attached: FreeAgent rejected the change: File too odd. Add it with attach_file.");
    expect(msg).not.toContain("..");
  });

  it("returns the outcome_unknown message on a 500", async () => {
    const { res, requests } = await run(explainBankTransactionTool, { ...base, category: 1 }, {
      ...routes,
      "POST /bank_transaction_explanations": () => new Response("{}", { status: 500 }),
    });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("did not confirm the change");
    expect(requests.map((r) => r.method)).toEqual(["GET", "POST"]);
  });
});

describe("update_bank_transaction_explanation", () => {
  const put = { "PUT /bank_transaction_explanations/5": created };

  it("puts only the given fields", async () => {
    const { requests } = await run(updateExplanationTool, { id: 5, description: "New", paid_bill: 3 }, put);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.body).toEqual({
      bank_transaction_explanation: { description: "New", paid_bill: `${BASE}/bills/3` },
    });
  });

  it("allows at most one target", async () => {
    const { res, requests } = await run(updateExplanationTool, { id: 5, category: 1, paid_invoice: 2 }, put);
    expect(res.isError).toBe(true);
    expect(text(res)).toBe(NONE_OR_MANY);
    expect(requests).toHaveLength(0);
  });

  it("accepts paid_user on its own as the only change", async () => {
    const { requests } = await run(updateExplanationTool, { id: 5, paid_user: 3 }, put);
    expect(requests[0]!.body).toEqual({ bank_transaction_explanation: { paid_user: `${BASE}/users/3` } });
  });

  it("refuses paid_user with paid_bill", async () => {
    const { res, requests } = await run(updateExplanationTool, { id: 5, paid_user: 3, paid_bill: 2 }, put);
    expect(res.isError).toBe(true);
    expect(text(res)).toBe(NONE_OR_MANY);
    expect(requests).toHaveLength(0);
  });

  it("needs at least one field", async () => {
    const { res, requests } = await run(updateExplanationTool, { id: 5 }, put);
    expect(res.isError).toBe(true);
    expect(text(res)).toBe("Give at least one field to change.");
    expect(requests).toHaveLength(0);
  });

  it("surfaces FreeAgent's message on a 422", async () => {
    const { res } = await run(updateExplanationTool, { id: 5, description: "x" }, {
      "PUT /bank_transaction_explanations/5": () =>
        new Response(JSON.stringify({ errors: { error: { message: "Explanation is locked" } } }), { status: 422 }),
    });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("Explanation is locked");
  });

  it("has no attachment field", () => {
    expect(updateExplanationTool.inputSchema).not.toHaveProperty("attachment");
  });
});

describe("explanation tool annotations", () => {
  it("uses create and update annotations", () => {
    expect(explainBankTransactionTool.annotations).toEqual(WRITE_CREATE);
    expect(updateExplanationTool.annotations).toEqual(WRITE_UPDATE);
  });
});
