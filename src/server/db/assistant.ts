import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "@/generated/prisma/client";
import { LLM_MAX_ROWS } from "@/lib/llm";
import { requireEnv } from "@/lib/utils";

// A second client, logged in as the assistant_reader Postgres role
// (prisma/seeds/assistant-reader.ts) -- read-only, and only the columns the
// LLM is told about. Kept in its own file, not server/db/index.ts, so the
// full-access `prisma` and this one never mix, and pages that don't use the
// assistant don't need ASSISTANT_DATABASE_URL set.
const globalForAssistantDb = globalThis as unknown as {
  assistantPrisma: PrismaClient | undefined;
};

// Created once per server instance, not per call. Saved on globalThis in dev
// for the same reason as index.ts: hot reload re-runs this module and would
// otherwise leak a new pool on every save. Small pool -- each serverless
// instance gets its own, and Supabase's pooler does the real pooling.
const assistantPrisma =
  globalForAssistantDb.assistantPrisma ??
  new PrismaClient({
    adapter: new PrismaPg({
      connectionString: requireEnv("ASSISTANT_DATABASE_URL"),
      max: 2,
    }),
  });

if (process.env.NODE_ENV !== "production") {
  globalForAssistantDb.assistantPrisma = assistantPrisma;
}

// Matches the assistant_reader role's own default -- set again per
// transaction so the limit holds even if the role config ever drifts.
const STATEMENT_TIMEOUT = "5s";

// Prisma's interactive-transaction timeout (default 5s) must outlast the
// statement timeout, or Prisma aborts first with a vaguer error.
const TRANSACTION_TIMEOUT_MS = 8000;

export interface QueryContext {
  organizationId: string;
  userId: string;
}

export type QueryRow = Record<string, unknown>;

// Raw queries come back with Prisma's types: COUNT(*) as BigInt and numeric
// (e.g. AVG) as Decimal, neither of which survives JSON.stringify or being
// passed to a Client Component. Convert to plain values once, here.
function toPlainValue(value: unknown): unknown {
  if (typeof value === "bigint") {
    // Counts fit in a number; anything beyond 2^53 would silently lose
    // precision, so keep those as a string instead.
    return Number.isSafeInteger(Number(value))
      ? Number(value)
      : value.toString();
  }
  if (value instanceof Prisma.Decimal) {
    return value.toString();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  return value;
}

function toPlainRow(row: QueryRow): QueryRow {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [key, toPlainValue(value)]),
  );
}

// Runs LLM-generated SQL as assistant_reader, inside a read-only transaction
// with a statement timeout, capped at LLM_MAX_ROWS. The SQL is untrusted: the
// role and the read-only transaction are what make a malicious query
// harmless; the checks below only catch obvious mistakes early. Throws on a
// rejected query or any database error -- the calling action turns that into
// a user-facing message.
export async function runReadOnlyQuery(
  sql: string,
  context: QueryContext,
): Promise<QueryRow[]> {
  // A trailing semicolon would break the wrapper below.
  const query = sql.trim().replace(/;+\s*$/, "");
  // Not proof the query is scoped correctly -- just that it can't be scoped
  // at all without $1. Org isolation isn't enforced by the database yet: the
  // app.org_id setting below is for row-level security policies to come.
  if (!/\$1(?!\d)/.test(query)) {
    throw new Error(
      "Generated query isn't scoped to the organization ($1 missing)",
    );
  }
  if (/\$(?:[3-9]|\d{2,})/.test(query)) {
    throw new Error("Generated query uses parameters other than $1 and $2");
  }

  // Postgres can't infer a type for a parameter the query never references,
  // so only bind userId when the query actually uses $2.
  const params = /\$2(?!\d)/.test(query)
    ? [context.organizationId, context.userId]
    : [context.organizationId];

  // As a subquery, the generated SQL can't contain a second statement or a
  // data-modifying WITH (Postgres only allows those at the top level), and
  // the row cap holds even if the model forgot its LIMIT. The query sits on
  // its own lines so a trailing -- comment can't swallow the closing paren.
  const wrapped = `SELECT * FROM (\n${query}\n) AS result LIMIT ${LLM_MAX_ROWS}`;
  return assistantPrisma.$transaction(
    async (tx) => {
      // Must be the first statement in the transaction.
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      await tx.$executeRawUnsafe(
        `SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`,
      );
      // The caller's org, for row-level security policies to read with
      // current_setting('app.org_id', true). Bound, never spliced in, and
      // transaction-local (true) so it can't leak to the next query on a
      // pooled connection.
      await tx.$executeRawUnsafe(
        "SELECT set_config('app.org_id', $1, true)",
        context.organizationId,
      );
      const rows = await tx.$queryRawUnsafe<QueryRow[]>(wrapped, ...params);
      return rows.map(toPlainRow);
    },
    { timeout: TRANSACTION_TIMEOUT_MS },
  );
}
