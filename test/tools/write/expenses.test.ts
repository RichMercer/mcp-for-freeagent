import { z } from "zod";
import { runTool } from "../../../src/mcp";
import {
  createExpenseTool,
  updateExpenseTool,
} from "../../../src/tools/write/expenses";
import { WRITE_CREATE, WRITE_UPDATE } from "../../../src/tools/write/fields";
import { makeCtx, mockFreeAgent } from "../../helpers/mock-freeagent";

const BASE = "https://api.sandbox.freeagent.com/v2";

async function run(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tool: any,
  args: Record<string, unknown>,
  routes: Record<string, unknown> = {},
) {
  const { fetch, requests } = mockFreeAgent(routes);
  const parsed = z.strictObject(tool.inputSchema).parse(args);
  const res = await runTool(tool, parsed, makeCtx(fetch, { canWrite: true }));
  return { res, requests };
}

const sent = (body: unknown) =>
  (body as { expense: Record<string, unknown> }).expense;
const normal = {
  dated_on: "2026-03-01",
  description: "Train",
  category: 285,
  gross_value: -12.5,
};
const mileage = { miles: 40, vehicle_type: "Car" };
const post = { "POST /expenses": { expense: { url: "e1" } } };

describe("create_expense", () => {
  it("defaults user to ctx.userUrl", async () => {
    const { res, requests } = await run(createExpenseTool, normal, post);
    expect(sent(requests[0]!.body).user).toBe(`${BASE}/users/1`);
    expect(requests[0]!.url.pathname).toBe("/v2/expenses");
    expect(JSON.parse(res.content[0]!.text)).toEqual({ url: "e1" });
  });

  it("accepts an explicit user ID, sent as a users URL", async () => {
    const { requests } = await run(
      createExpenseTool,
      { ...normal, user: 9 },
      post,
    );
    expect(sent(requests[0]!.body).user).toBe(`${BASE}/users/9`);
  });

  it("a normal expense sends category URL and gross_value as a string", async () => {
    const { requests } = await run(
      createExpenseTool,
      {
        ...normal,
        project: 4,
        currency: "GBP",
        receipt_reference: "R1",
        sales_tax_rate: 20,
        manual_sales_tax_amount: 2.08,
      },
      post,
    );
    expect(requests[0]!.body).toEqual({
      expense: {
        user: `${BASE}/users/1`,
        dated_on: "2026-03-01",
        description: "Train",
        category: `${BASE}/categories/285`,
        gross_value: "-12.5",
        sales_tax_rate: "20",
        manual_sales_tax_amount: "2.08",
        currency: "GBP",
        receipt_reference: "R1",
        project: `${BASE}/projects/4`,
      },
    });
  });

  it('a mileage expense sends category "Mileage", mileage, vehicle_type and engine fields, and no gross_value', async () => {
    const { requests } = await run(
      createExpenseTool,
      {
        dated_on: "2026-03-01",
        description: "Visit",
        mileage: {
          ...mileage,
          engine_type: "Petrol",
          engine_size: "1401-2000cc",
        },
      },
      post,
    );
    expect(requests[0]!.body).toEqual({
      expense: {
        user: `${BASE}/users/1`,
        dated_on: "2026-03-01",
        description: "Visit",
        category: "Mileage",
        mileage: "40",
        vehicle_type: "Car",
        engine_type: "Petrol",
        engine_size: "1401-2000cc",
        reclaim_mileage: 1,
      },
    });
  });

  it("a mileage expense without engine fields sends only vehicle_type", async () => {
    const { requests } = await run(
      createExpenseTool,
      { dated_on: "2026-03-01", description: "Visit", mileage },
      post,
    );
    expect(sent(requests[0]!.body)).toEqual({
      user: `${BASE}/users/1`,
      dated_on: "2026-03-01",
      description: "Visit",
      category: "Mileage",
      mileage: "40",
      vehicle_type: "Car",
      reclaim_mileage: 1,
    });
  });

  it("sends reclaim_mileage 0 when reclaim is false", async () => {
    const { requests } = await run(
      createExpenseTool,
      { dated_on: "2026-03-01", description: "Visit", mileage: { ...mileage, reclaim: false } },
      post,
    );
    expect(sent(requests[0]!.body)).toMatchObject({ reclaim_mileage: 0 });
    expect(sent(requests[0]!.body)).not.toHaveProperty("reclaim");
  });

  it("sends sales_tax_status, ec_status, recurring and recurring_end_date", async () => {
    const extra = { sales_tax_status: "OUT_OF_SCOPE", ec_status: "Reverse Charge", recurring: "Monthly", recurring_end_date: "2027-06-30" };
    const { requests } = await run(createExpenseTool, { ...normal, ...extra }, post);
    expect(sent(requests[0]!.body)).toMatchObject(extra);
  });

  it.each([{ recurring: "monthly" }, { ec_status: "Reverse charge" }, { sales_tax_status: "ZERO" }])("refuses %j", (bad) => {
    expect(() => z.strictObject(createExpenseTool.inputSchema).parse({ ...normal, ...bad })).toThrow();
  });

  it.each([[{ mileage, category: 285 }], [{ mileage, gross_value: 5 }]])(
    "giving both mileage and category or gross_value is refused (%j)",
    async (extra) => {
      const { res, requests } = await run(createExpenseTool, {
        dated_on: "2026-03-01",
        description: "x",
        ...extra,
      });
      expect(res.isError).toBe(true);
      expect(res.content[0]!.text).toBe(
        "Give either category and gross_value, or mileage, not both.",
      );
      expect(requests).toHaveLength(0);
    },
  );

  it.each([[{}], [{ category: 285 }], [{ gross_value: 5 }]])(
    "giving neither is refused (%j)",
    async (extra) => {
      const { res, requests } = await run(createExpenseTool, {
        dated_on: "2026-03-01",
        description: "x",
        ...extra,
      });
      expect(res.isError).toBe(true);
      expect(res.content[0]!.text).toBe(
        "Give category and gross_value, or mileage.",
      );
      expect(requests).toHaveLength(0);
    },
  );

  it("sends an attachment inline", async () => {
    const { requests } = await run(
      createExpenseTool,
      {
        ...normal,
        attachment: {
          file_name: "r.png",
          content_type: "image/png",
          data: "QUJD",
        },
      },
      post,
    );
    expect(requests).toHaveLength(1);
    expect(sent(requests[0]!.body).attachment).toEqual({
      data: "QUJD",
      file_name: "r.png",
      content_type: "image/png",
    });
  });

  it("rejects unknown keys and bad mileage values", () => {
    const schema = z.strictObject(createExpenseTool.inputSchema);
    expect(() => schema.parse({ ...normal, _destroy: 1 })).toThrow();
    expect(() =>
      schema.parse({
        ...normal,
        mileage: { ...mileage, vehicle_type: "Boat" },
      }),
    ).toThrow();
    expect(() =>
      schema.parse({ ...normal, mileage: { ...mileage, extra: 1 } }),
    ).toThrow();
  });

  it("describes both directions of gross_value, with a negative example", () => {
    const props = z.toJSONSchema(
      z.strictObject(createExpenseTool.inputSchema),
      { io: "input", unrepresentable: "any" },
    ).properties as Record<string, { description?: string }>;
    const desc = props.gross_value!.description ?? "";
    expect(desc).toContain("e.g. -12.50");
    expect(desc).toMatch(/negative value is a payment owed to the person claiming/);
    expect(desc).toMatch(/positive value is a refund due from them/);
  });

  it("has create annotations and no dashes in the description", () => {
    expect(createExpenseTool.annotations).toEqual(WRITE_CREATE);
    expect(createExpenseTool.description).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("update_expense", () => {
  it("puts only the given fields", async () => {
    const { requests } = await run(
      updateExpenseTool,
      { id: 7, description: "New", category: 285, gross_value: "-3" },
      { "PUT /expenses/7": { expense: {} } },
    );
    expect(requests[0]!.body).toEqual({
      expense: {
        description: "New",
        category: `${BASE}/categories/285`,
        gross_value: "-3",
      },
    });
  });

  it("can set an expense to repeat with no other fields", async () => {
    const { requests } = await run(updateExpenseTool, { id: 7, recurring: "Annually" }, { "PUT /expenses/7": { expense: {} } });
    expect(requests[0]!.body).toEqual({ expense: { recurring: "Annually" } });
  });

  it("can switch to mileage", async () => {
    const { requests } = await run(
      updateExpenseTool,
      { id: 7, mileage },
      { "PUT /expenses/7": { expense: {} } },
    );
    expect(requests[0]!.body).toEqual({
      expense: { category: "Mileage", mileage: "40", vehicle_type: "Car", reclaim_mileage: 1 },
    });
  });

  it("has no user or attachment field", () => {
    const schema = z.strictObject(updateExpenseTool.inputSchema);
    expect(() => schema.parse({ id: 7, user: 1 })).toThrow();
    expect(() =>
      schema.parse({
        id: 7,
        attachment: { file_name: "a", content_type: "image/png", data: "" },
      }),
    ).toThrow();
  });

  it("refuses a call with no fields", async () => {
    const { res, requests } = await run(updateExpenseTool, { id: 7 });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text).toBe("Give at least one field to change.");
    expect(requests).toHaveLength(0);
  });

  it("has update annotations", () => {
    expect(updateExpenseTool.annotations).toEqual(WRITE_UPDATE);
    expect(updateExpenseTool.description).not.toMatch(/[\u2013\u2014]/);
  });
});
