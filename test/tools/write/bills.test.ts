import { z } from "zod";
import { runTool } from "../../../src/mcp";
import { createBillTool, updateBillTool } from "../../../src/tools/write/bills";
import { WRITE_CREATE } from "../../../src/tools/write/fields";
import { makeCtx, mockFreeAgent } from "../../helpers/mock-freeagent";

const BASE = "https://api.sandbox.freeagent.com/v2";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(tool: any, args: Record<string, unknown>, routes: Record<string, unknown> = {}) {
  const { fetch, requests } = mockFreeAgent(routes);
  const parsed = z.strictObject(tool.inputSchema).parse(args);
  const res = await runTool(tool, parsed, makeCtx(fetch, { canWrite: true }));
  return { res, requests };
}

const sentBill = (body: unknown) => (body as { bill: Record<string, unknown> }).bill;

const item = { description: "Paper", total_value: 12.5, category: 285 };
const base = { contact: 5, reference: "INV-1", dated_on: "2026-01-02", due_on: "2026-02-01", bill_items: [item] };

describe("create_bill", () => {
  it("posts the bill with contact and category as URLs", async () => {
    const { res, requests } = await run(createBillTool, { ...base, payment_reference: "PAY 1" }, { "POST /bills": { bill: { url: "b1" } } });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url.pathname).toBe("/v2/bills");
    expect(requests[0]!.body).toEqual({
      bill: {
        contact: `${BASE}/contacts/5`,
        reference: "INV-1",
        dated_on: "2026-01-02",
        due_on: "2026-02-01",
        payment_reference: "PAY 1",
        bill_items: [{ description: "Paper", total_value: "12.5", category: `${BASE}/categories/285` }],
      },
    });
    expect(JSON.parse(res.content[0]!.text)).toEqual({ url: "b1" });
  });

  it("converts the item project to a URL", async () => {
    const { requests } = await run(createBillTool, { ...base, bill_items: [{ ...item, project: 9 }] }, { "POST /bills": { bill: {} } });
    expect((sentBill(requests[0]!.body).bill_items as Record<string, unknown>[])[0]!.project).toBe(`${BASE}/projects/9`);
  });

  it("requires 1 to 40 items", () => {
    const schema = z.strictObject(createBillTool.inputSchema);
    expect(() => schema.parse({ ...base, bill_items: [] })).toThrow();
    expect(() => schema.parse({ ...base, bill_items: Array(41).fill(item) })).toThrow();
    expect(() => schema.parse({ ...base, bill_items: Array(40).fill(item) })).not.toThrow();
  });

  it("sends an attachment inline in the same POST", async () => {
    const { requests } = await run(
      createBillTool,
      { ...base, attachment: { file_name: "a.pdf", content_type: "application/pdf", data: "QUJD" } },
      { "POST /bills": { bill: {} } },
    );
    expect(requests).toHaveLength(1);
    expect(sentBill(requests[0]!.body).attachment).toEqual({ data: "QUJD", file_name: "a.pdf", content_type: "application/x-pdf" });
  });

  it.each(["1234567890123456789", "ab-c"])("refuses payment_reference %j", (payment_reference) => {
    expect(() => z.strictObject(createBillTool.inputSchema).parse({ ...base, payment_reference })).toThrow();
  });

  it("rejects _destroy or other unknown keys inside an item", () => {
    const schema = z.strictObject(createBillTool.inputSchema);
    expect(() => schema.parse({ ...base, bill_items: [{ ...item, _destroy: 1 }] })).toThrow();
  });

  it("sends recurring and recurring_end_date", async () => {
    const { requests } = await run(
      createBillTool,
      { ...base, recurring: "Monthly", recurring_end_date: "2027-12-31" },
      { "POST /bills": { bill: {} } },
    );
    expect(sentBill(requests[0]!.body)).toMatchObject({ recurring: "Monthly", recurring_end_date: "2027-12-31" });
  });

  it.each(["Weekly", "Two Weekly", "Four Weekly", "Monthly", "Two Monthly", "Quarterly", "Biannually", "Annually", "2-Yearly"])(
    "accepts recurring %j",
    (recurring) => {
      expect(() => z.strictObject(createBillTool.inputSchema).parse({ ...base, recurring })).not.toThrow();
    },
  );

  it.each(["monthly", "Yearly", "Never", ""])("refuses recurring %j", (recurring) => {
    expect(() => z.strictObject(createBillTool.inputSchema).parse({ ...base, recurring })).toThrow();
  });

  it("refuses an impossible recurring_end_date", () => {
    expect(() => z.strictObject(createBillTool.inputSchema).parse({ ...base, recurring: "Annually", recurring_end_date: "31/12/2027" })).toThrow();
  });

  it("sends manual_sales_tax_amount on an item", async () => {
    const { requests } = await run(
      createBillTool,
      { ...base, bill_items: [{ ...item, manual_sales_tax_amount: 2.09 }] },
      { "POST /bills": { bill: {} } },
    );
    expect((sentBill(requests[0]!.body).bill_items as Record<string, unknown>[])[0]!.manual_sales_tax_amount).toBe("2.09");
  });

  it("requires description and total_value on items", () => {
    const schema = z.strictObject(createBillTool.inputSchema);
    expect(() => schema.parse({ ...base, bill_items: [{ description: "x" }] })).toThrow();
    expect(() => schema.parse({ ...base, bill_items: [{ total_value: "1" }] })).toThrow();
  });
});

describe("update_bill", () => {
  it("sends only the given top-level fields", async () => {
    const { requests } = await run(updateBillTool, { id: 7, comments: "hi" }, { "PUT /bills/7": { bill: {} } });
    expect(requests[0]!.body).toEqual({ bill: { comments: "hi" } });
  });

  it("sets an existing bill to repeat with no other fields", async () => {
    const { requests } = await run(updateBillTool, { id: 7, recurring: "Annually" }, { "PUT /bills/7": { bill: {} } });
    expect(requests[0]!.body).toEqual({ bill: { recurring: "Annually" } });
  });

  it("accepts recurring_end_date on its own", async () => {
    const { requests } = await run(updateBillTool, { id: 7, recurring_end_date: "2028-01-31" }, { "PUT /bills/7": { bill: {} } });
    expect(requests[0]!.body).toEqual({ bill: { recurring_end_date: "2028-01-31" } });
  });

  it("keeps an item url and sends url empty for a new item", async () => {
    const itemUrl = `${BASE}/bills/7/items/3`;
    const { requests } = await run(
      updateBillTool,
      { id: "7", bill_items: [{ url: itemUrl, total_value: "5" }, { description: "New", total_value: "2", category: 285 }] },
      { "PUT /bills/7": { bill: {} } },
    );
    expect(sentBill(requests[0]!.body).bill_items).toEqual([
      { url: itemUrl, total_value: "5" },
      { url: "", description: "New", total_value: "2", category: `${BASE}/categories/285` },
    ]);
  });

  it.each(["https://evil.example.com/v2/bill_items/3", "http://api.freeagent.com/v2/bill_items/3", "bare"])(
    "refuses item url %j with no request",
    async (url) => {
      const { res, requests } = await run(updateBillTool, { id: 7, bill_items: [{ url }] });
      expect(res.isError).toBe(true);
      expect(res.content[0]!.text).toBe("That bill item URL is not a FreeAgent URL.");
      expect(requests).toHaveLength(0);
    },
  );

  it("refuses a call with no fields", async () => {
    const { res, requests } = await run(updateBillTool, { id: 7 });
    expect(res.isError).toBe(true);
    expect(requests).toHaveLength(0);
  });

  it("has no attachment field and rejects _destroy in items", () => {
    const schema = z.strictObject(updateBillTool.inputSchema);
    expect(() => schema.parse({ id: 7, attachment: { file_name: "a", content_type: "image/png", data: "" } })).toThrow();
    expect(() => schema.parse({ id: 7, bill_items: [{ url: `${BASE}/x/1`, _destroy: 1 }] })).toThrow();
  });

  it("is not idempotent and says items without a url are added each time", () => {
    expect(updateBillTool.annotations).toEqual(WRITE_CREATE);
    expect(updateBillTool.annotations?.idempotentHint).toBe(false);
    expect(updateBillTool.description).toContain("items without a url are added each time");
    expect(updateBillTool.description).not.toMatch(/[\u2013\u2014]/);
  });
});
