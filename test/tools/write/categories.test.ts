import { z } from "zod";
import { runTool } from "../../../src/mcp";
import { createCategoryTool } from "../../../src/tools/write/categories";
import { makeCtx, mockFreeAgent } from "../../helpers/mock-freeagent";

async function run(args: Record<string, unknown>) {
  const { fetch, requests } = mockFreeAgent({ "POST /categories": { category: { url: "k" } } });
  const parsed = z.strictObject(createCategoryTool.inputSchema).parse(args);
  const res = await runTool(createCategoryTool, parsed, makeCtx(fetch, { canWrite: true }));
  return { res, requests };
}

describe("create_category", () => {
  it("posts {category} to /categories", async () => {
    const { res, requests } = await run({ description: "Widgets", nominal_code: "285", category_group: "admin_expenses" });
    expect(requests[0]!.method).toBe("POST");
    expect(requests[0]!.url.pathname).toBe("/v2/categories");
    expect(requests[0]!.body).toEqual({ category: { description: "Widgets", nominal_code: "285", category_group: "admin_expenses" } });
    expect(JSON.parse(res.content[0]!.text)).toEqual({ url: "k" });
  });

  it("refuses nominal_code 050 for income without a request", async () => {
    const { res, requests } = await run({ description: "X", nominal_code: "050", category_group: "income" });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toBe("nominal_code for income must be between 001 and 049.");
    expect(requests).toHaveLength(0);
  });

  it.each([
    ["income", "001", "049", "050"],
    ["cost_of_sales", "096", "199", "095"],
    ["admin_expenses", "200", "399", "400"],
    ["current_assets", "671", "720", "721"],
    ["liabilities", "731", "780", "781"],
    ["equities", "921", "960", "961"],
  ])("%s accepts %s and %s and refuses %s", async (group, lo, hi, out) => {
    for (const code of [lo, hi]) {
      const { res, requests } = await run({ description: "X", nominal_code: code, category_group: group });
      expect(res.isError).toBeFalsy();
      expect(requests).toHaveLength(1);
    }
    const bad = await run({ description: "X", nominal_code: out, category_group: group });
    expect(bad.res.isError).toBe(true);
    expect(bad.requests).toHaveLength(0);
  });

  it("accepts a numeric nominal_code", async () => {
    const { requests } = await run({ description: "X", nominal_code: 285, category_group: "admin_expenses" });
    expect(requests[0]!.body).toEqual({ category: { description: "X", nominal_code: "285", category_group: "admin_expenses" } });
  });

  it("refuses tax fields outside cost_of_sales and admin_expenses", async () => {
    const { res, requests } = await run({ description: "X", nominal_code: "010", category_group: "income", tax_reporting_name: "t" });
    expect(res.content[0]!.text).toBe(
      "tax_reporting_name, allowable_for_tax and auto_sales_tax_rate apply only to cost_of_sales and admin_expenses.",
    );
    expect(requests).toHaveLength(0);
  });

  it("sends tax fields for admin_expenses", async () => {
    const { requests } = await run({
      description: "X",
      nominal_code: "250",
      category_group: "admin_expenses",
      tax_reporting_name: "travel",
      allowable_for_tax: true,
      auto_sales_tax_rate: "Standard rate",
    });
    expect(requests[0]!.body).toEqual({
      category: { description: "X", nominal_code: "250", category_group: "admin_expenses", tax_reporting_name: "travel", allowable_for_tax: true, auto_sales_tax_rate: "Standard rate" },
    });
  });
});
