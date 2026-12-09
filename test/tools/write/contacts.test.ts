import { z } from "zod";
import { runTool } from "../../../src/mcp";
import { money, rate } from "../../../src/tools/write/fields";
import { createContactTool, updateContactTool } from "../../../src/tools/write/contacts";
import { WRITE_CREATE, WRITE_UPDATE } from "../../../src/tools/write/fields";
import { createCategoryTool } from "../../../src/tools/write/categories";
import { writeTools } from "../../../src/tools/write/registry";
import { makeCtx, mockFreeAgent } from "../../helpers/mock-freeagent";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(tool: any, args: Record<string, unknown>, routes: Record<string, unknown>) {
  const { fetch, requests } = mockFreeAgent(routes);
  const parsed = z.strictObject(tool.inputSchema).parse(args);
  const res = await runTool(tool, parsed, makeCtx(fetch, { canWrite: true }));
  return { res, requests };
}

describe("create_contact", () => {
  it("posts {contact} to /contacts and returns the created contact", async () => {
    const { res, requests } = await run(
      createContactTool,
      { organisation_name: "Acme", email: "a@example.com" },
      { "POST /contacts": { contact: { url: "c1", organisation_name: "Acme" } } },
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe("POST");
    expect(requests[0]!.url.pathname).toBe("/v2/contacts");
    expect(requests[0]!.body).toEqual({ contact: { organisation_name: "Acme", email: "a@example.com" } });
    expect(JSON.parse(res.content[0]!.text)).toEqual({ url: "c1", organisation_name: "Acme" });
  });

  it("accepts both names without an organisation", async () => {
    const { res, requests } = await run(createContactTool, { first_name: "A", last_name: "B" }, { "POST /contacts": { contact: {} } });
    expect(res.isError).toBeFalsy();
    expect(requests).toHaveLength(1);
  });

  it.each([{}, { first_name: "A" }, { last_name: "B" }])("refuses %j without a name", async (args) => {
    const { res, requests } = await run(createContactTool, args, {});
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toBe("Give organisation_name, or both first_name and last_name.");
    expect(requests).toHaveLength(0);
  });

  it("rejects an unknown field", () => {
    expect(() => z.strictObject(createContactTool.inputSchema).parse({ organisation_name: "A", nope: 1 })).toThrow();
  });

  it("sends default_payment_terms_in_days as a number", async () => {
    const { requests } = await run(
      createContactTool,
      { organisation_name: "A", default_payment_terms_in_days: 30 },
      { "POST /contacts": { contact: {} } },
    );
    expect(requests[0]!.body).toEqual({ contact: { organisation_name: "A", default_payment_terms_in_days: 30 } });
  });
});

describe("update_contact", () => {
  it("puts only the given fields to /contacts/:id", async () => {
    const { res, requests } = await run(updateContactTool, { id: 5, town: "Leeds" }, { "PUT /contacts/5": { contact: { url: "c5" } } });
    expect(requests[0]!.method).toBe("PUT");
    expect(requests[0]!.url.pathname).toBe("/v2/contacts/5");
    expect(requests[0]!.body).toEqual({ contact: { town: "Leeds" } });
    expect(JSON.parse(res.content[0]!.text)).toEqual({ url: "c5" });
  });

  it("accepts status Hidden", async () => {
    const { requests } = await run(updateContactTool, { id: "5", status: "Hidden" }, { "PUT /contacts/5": { contact: {} } });
    expect(requests[0]!.body).toEqual({ contact: { status: "Hidden" } });
  });

  it("refuses an update with no fields", async () => {
    const { res, requests } = await run(updateContactTool, { id: "5" }, {});
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toBe("Give at least one field to change.");
    expect(requests).toHaveLength(0);
  });

  it("refuses a bad id before any request", async () => {
    const { res, requests } = await run(updateContactTool, { id: "x/y", town: "Leeds" }, {});
    expect(res.isError).toBe(true);
    expect(requests).toHaveLength(0);
  });
});

describe("fields", () => {
  it("money() turns 12.5 into the string 12.5", () => {
    expect(money().parse(12.5)).toBe("12.5");
    expect(money().parse("-3.20")).toBe("-3.20");
    expect(() => money().parse("1.234")).toThrow();
  });

  it("rate() accepts numbers and decimal strings", () => {
    expect(rate().parse(20)).toBe("20");
    expect(rate().parse("7.5")).toBe("7.5");
    expect(() => rate().parse("-1")).toThrow();
  });
});

describe("write tool metadata", () => {
  it("registers the write tools with matching annotations and clean descriptions", () => {
    expect(writeTools.map((t) => t.name)).toEqual(["create_contact", "update_contact", "create_category", "attach_file", "create_bill", "update_bill", "create_expense", "update_expense", "explain_bank_transaction", "update_bank_transaction_explanation", "create_journal_set"]);
    expect(createContactTool.annotations).toEqual(WRITE_CREATE);
    expect(createCategoryTool.annotations).toEqual(WRITE_CREATE);
    expect(updateContactTool.annotations).toEqual(WRITE_UPDATE);
    for (const t of writeTools) {
      expect(t.write).toBe(true);
      expect(t.description).not.toMatch(/[\u2013\u2014]/);
    }
  });
});
