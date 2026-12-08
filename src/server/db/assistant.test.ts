import { beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma } from "@/generated/prisma/client";
import { runReadOnlyQuery } from "./assistant";

// assistant.ts builds its client once at module load, so the mocked
// constructor must always hand back the same tx mocks -- declared via
// vi.hoisted() so they exist when the hoisted vi.mock() factories run.
const { tx, mockTransaction } = vi.hoisted(() => {
  const tx = {
    $executeRawUnsafe: vi.fn(),
    $queryRawUnsafe: vi.fn(),
  };
  const mockTransaction = vi.fn((callback: (t: typeof tx) => unknown) => callback(tx));
  return { tx, mockTransaction };
});

vi.mock("@prisma/adapter-pg", () => ({ PrismaPg: vi.fn() }));
vi.mock("@/generated/prisma/client", async (importOriginal) => ({
  // Keep the real Prisma namespace -- toPlainValue checks Prisma.Decimal.
  ...(await importOriginal<typeof import("@/generated/prisma/client")>()),
  PrismaClient: vi.fn().mockImplementation(() => ({ $transaction: mockTransaction })),
}));

const context = { organizationId: "org-1", userId: "user-1" };
const ORG_SQL = "SELECT name AS project_name FROM projects WHERE organization_id = $1 LIMIT 50";

beforeEach(() => {
  tx.$executeRawUnsafe.mockReset();
  tx.$queryRawUnsafe.mockReset().mockResolvedValue([]);
  mockTransaction.mockClear();
});

describe("runReadOnlyQuery", () => {
  it("connects with ASSISTANT_DATABASE_URL, not the app's DATABASE_URL", () => {
    expect(PrismaPg).toHaveBeenCalledWith(
      expect.objectContaining({ connectionString: "postgresql://assistant_reader:test@localhost:5432/test" }),
    );
  });

  it("makes the transaction read-only first, then sets a statement timeout and the org", async () => {
    await runReadOnlyQuery(ORG_SQL, context);

    expect(tx.$executeRawUnsafe.mock.calls.map(([sql]) => sql)).toEqual([
      "SET TRANSACTION READ ONLY",
      "SET LOCAL statement_timeout = '5s'",
      "SELECT set_config('app.org_id', $1, true)",
    ]);
    expect(tx.$executeRawUnsafe.mock.invocationCallOrder[0]).toBeLessThan(
      tx.$queryRawUnsafe.mock.invocationCallOrder[0],
    );
  });

  it("binds the caller's org id as a transaction-local setting before the query runs", async () => {
    await runReadOnlyQuery(ORG_SQL, context);

    const setOrgCall = tx.$executeRawUnsafe.mock.calls.findIndex(([sql]) =>
      String(sql).includes("app.org_id"),
    );
    expect(tx.$executeRawUnsafe.mock.calls[setOrgCall]).toEqual([
      "SELECT set_config('app.org_id', $1, true)",
      "org-1",
    ]);
    expect(tx.$executeRawUnsafe.mock.invocationCallOrder[setOrgCall]).toBeLessThan(
      tx.$queryRawUnsafe.mock.invocationCallOrder[0],
    );
  });

  it("wraps the query as a subquery with the row cap", async () => {
    await runReadOnlyQuery(ORG_SQL, context);

    expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(
      `SELECT * FROM (\n${ORG_SQL}\n) AS result LIMIT 50`,
      "org-1",
    );
  });

  it("strips a trailing semicolon so the wrapper stays valid", async () => {
    await runReadOnlyQuery(`${ORG_SQL};  `, context);

    expect(tx.$queryRawUnsafe.mock.calls[0][0]).toBe(`SELECT * FROM (\n${ORG_SQL}\n) AS result LIMIT 50`);
  });

  it("keeps the wrapper intact when the query ends with a -- comment", async () => {
    await runReadOnlyQuery(`${ORG_SQL} -- open projects`, context);

    expect(tx.$queryRawUnsafe.mock.calls[0][0]).toBe(
      `SELECT * FROM (\n${ORG_SQL} -- open projects\n) AS result LIMIT 50`,
    );
  });

  it("binds only the org id when the query doesn't use $2", async () => {
    await runReadOnlyQuery(ORG_SQL, context);
    expect(tx.$queryRawUnsafe.mock.calls[0].slice(1)).toEqual(["org-1"]);
  });

  it("binds the org and user ids when the query uses $2", async () => {
    await runReadOnlyQuery(`${ORG_SQL.replace(" LIMIT 50", "")} AND assigned_to_id = $2`, context);
    expect(tx.$queryRawUnsafe.mock.calls[0].slice(1)).toEqual(["org-1", "user-1"]);
  });

  it.each([
    ["no $1, so it can't be org-scoped", "SELECT name FROM projects"],
    ["only $10, which isn't $1", "SELECT name FROM projects WHERE organization_id = $10"],
    ["a $3 parameter", "SELECT name FROM projects WHERE organization_id = $1 AND id = $3"],
  ])("rejects a query with %s, without touching the database", async (_, sql) => {
    await expect(runReadOnlyQuery(sql, context)).rejects.toThrow();
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it("converts BigInt, Decimal and Date values to plain JSON-safe values", async () => {
    tx.$queryRawUnsafe.mockResolvedValue([
      {
        task_count: BigInt(12),
        huge: BigInt("9007199254740993"),
        average: new Prisma.Decimal("3.50"),
        due: new Date("2026-11-20T00:00:00.000Z"),
        name: "Launch",
        lead: null,
      },
    ]);

    const rows = await runReadOnlyQuery(ORG_SQL, context);

    expect(rows).toEqual([
      {
        task_count: 12,
        huge: "9007199254740993",
        average: "3.5",
        due: "2026-11-20T00:00:00.000Z",
        name: "Launch",
        lead: null,
      },
    ]);
    expect(() => JSON.stringify(rows)).not.toThrow();
  });

  it("lets database errors propagate", async () => {
    tx.$queryRawUnsafe.mockRejectedValue(new Error("permission denied for table users"));
    await expect(runReadOnlyQuery(ORG_SQL, context)).rejects.toThrow("permission denied");
  });
});
