import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "../../src/generated/prisma/client";
import { requireAssistantReaderPassword, seedAssistantReader } from "./assistant-reader";

const PASSWORD = "a-strong-test-password-123";

// Records every statement the seed runs inside its transaction. `db` stands
// in for the two lookups the guard makes: who the seed is logged in as, and
// whether the target role already exists as a superuser.
function fakePrisma(db: { currentUser?: string; existingRoleIsSuperuser?: boolean } = {}) {
  const unsafe: string[] = [];
  const tagged: { sql: string; values: unknown[] }[] = [];
  const tx = {
    $executeRawUnsafe: vi.fn(async (sql: string) => {
      unsafe.push(sql);
      return 0;
    }),
    $queryRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join("?");
      tagged.push({ sql, values });
      if (sql.includes("current_user")) return [{ current_user: db.currentUser ?? "postgres" }];
      if (sql.includes("rolsuper")) {
        return db.existingRoleIsSuperuser === undefined ? [] : [{ rolsuper: db.existingRoleIsSuperuser }];
      }
      return [];
    }),
  };
  const prisma = {
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<void>) => fn(tx)),
  } as unknown as PrismaClient;
  return { prisma, unsafe, tagged };
}

describe("seedAssistantReader", () => {
  beforeEach(() => {
    vi.stubEnv("ASSISTANT_DB_PASSWORD", PASSWORD);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    ["missing", undefined],
    ["too short", "short"],
  ])("refuses to run when the password is %s", async (_, value) => {
    vi.stubEnv("ASSISTANT_DB_PASSWORD", value);
    const { prisma } = fakePrisma();

    await expect(seedAssistantReader(prisma)).rejects.toThrow("ASSISTANT_DB_PASSWORD");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("passes the password as a bound value, never inside SQL text", async () => {
    const { prisma, unsafe, tagged } = fakePrisma();

    await seedAssistantReader(prisma);

    const setConfig = tagged.filter((t) => t.sql.includes("set_config"));
    expect(setConfig).toHaveLength(1);
    expect(setConfig[0].values).toEqual([PASSWORD]);
    for (const sql of [...unsafe, ...tagged.map((t) => t.sql)]) {
      expect(sql).not.toContain(PASSWORD);
    }
  });

  it("revokes everything before granting, so removed columns lose access", async () => {
    const { prisma, unsafe } = fakePrisma();

    await seedAssistantReader(prisma);

    const firstRevoke = unsafe.findIndex((sql) => sql.startsWith("REVOKE ALL ON ALL TABLES"));
    const firstGrant = unsafe.findIndex((sql) => sql.startsWith("GRANT SELECT"));
    expect(firstRevoke).toBeGreaterThan(-1);
    expect(firstRevoke).toBeLessThan(firstGrant);
  });

  it("grants only safe user columns -- never email or password_hash", async () => {
    const { prisma, unsafe } = fakePrisma();

    await seedAssistantReader(prisma);

    const usersGrant = unsafe.find((sql) => sql.includes('ON "users"'));
    expect(usersGrant).toBe('GRANT SELECT ("id", "name") ON "users" TO "assistant_reader"');
    expect(unsafe.join("\n")).not.toMatch(/email|password_hash|sessions|invites/);
  });

  it("never grants anything but SELECT", async () => {
    const { prisma, unsafe } = fakePrisma();

    await seedAssistantReader(prisma);

    const grants = unsafe.filter((sql) => sql.startsWith("GRANT ") && !sql.startsWith("GRANT USAGE ON SCHEMA"));
    expect(grants.length).toBeGreaterThan(0);
    for (const sql of grants) {
      expect(sql).toMatch(/^GRANT SELECT \(/);
    }
  });

  it("makes the role read-only with a statement timeout by default", async () => {
    const { prisma, unsafe } = fakePrisma();

    await seedAssistantReader(prisma);

    expect(unsafe).toContain('ALTER ROLE "assistant_reader" SET default_transaction_read_only = on');
    expect(unsafe).toContain(`ALTER ROLE "assistant_reader" SET statement_timeout = '5s'`);
  });

  it("never drops a role, and only ever targets assistant_reader", async () => {
    const { prisma, unsafe } = fakePrisma();

    await seedAssistantReader(prisma);

    const all = unsafe.join("\n");
    expect(all).not.toMatch(/\bDROP\b/i);
    expect(all).not.toMatch(/postgres/i);
    for (const sql of unsafe.filter((s) => /\b(ROLE|REVOKE|GRANT)\b/.test(s))) {
      expect(sql).toContain('"assistant_reader"');
    }
  });

  it("refuses to touch the role the seed itself is logged in as", async () => {
    const { prisma, unsafe } = fakePrisma({ currentUser: "assistant_reader" });

    await expect(seedAssistantReader(prisma)).rejects.toThrow("Refusing to modify");
    expect(unsafe).toEqual([]);
  });

  it("refuses to touch an existing superuser role", async () => {
    const { prisma, unsafe } = fakePrisma({ existingRoleIsSuperuser: true });

    await expect(seedAssistantReader(prisma)).rejects.toThrow("Refusing to modify");
    expect(unsafe).toEqual([]);
  });

  it("proceeds when the role already exists as a normal login (re-runs)", async () => {
    const { prisma, unsafe } = fakePrisma({ existingRoleIsSuperuser: false });

    await seedAssistantReader(prisma);

    expect(unsafe.length).toBeGreaterThan(0);
  });
});

describe("requireAssistantReaderPassword", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns the password when it's long enough", () => {
    vi.stubEnv("ASSISTANT_DB_PASSWORD", PASSWORD);
    expect(requireAssistantReaderPassword()).toBe(PASSWORD);
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["one short of the minimum", "a".repeat(15)],
  ])("throws when the password is %s", (_, value) => {
    vi.stubEnv("ASSISTANT_DB_PASSWORD", value);
    expect(() => requireAssistantReaderPassword()).toThrow("ASSISTANT_DB_PASSWORD");
  });
});
