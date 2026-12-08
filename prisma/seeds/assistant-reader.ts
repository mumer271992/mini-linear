import type { PrismaClient } from "../../src/generated/prisma/client";

// A Postgres login (not an app user) for running LLM-generated SQL. Whatever
// the model writes, this role can only read the columns below -- so a DELETE,
// a password_hash lookup, or a SELECT * on users fails with "permission
// denied" at the database, not just in the prompt.
export const ASSISTANT_READER_ROLE = "assistant_reader";

// Must match LLM_SCHEMA_DESCRIPTION in src/lib/llm.ts: the prompt tells the
// model what exists, this decides what it can actually read. Column-level on
// purpose -- users.email and users.password_hash stay unreadable.
export const ASSISTANT_READER_GRANTS: Record<string, string[]> = {
  projects: [
    "id",
    "name",
    "summary",
    "description",
    "target_date",
    "priority",
    "status",
    "organization_id",
    "assigned_to_id",
    "created_at",
    "updated_at",
  ],
  tasks: [
    "id",
    "title",
    "description",
    "project_id",
    "assigned_to_id",
    "status",
    "created_at",
    "updated_at",
  ],
  users: ["id", "name"],
  memberships: ["user_id", "organization_id", "created_at"],
};

// scripts/seed-prod.sh checks the same minimum before its confirm prompt.
const MIN_PASSWORD_LENGTH = 16;

// Exported so prisma/seed.ts can check it before any seed writes -- otherwise
// a missing password fails the run after the roles are already upserted.
export function requireAssistantReaderPassword(): string {
  const password = process.env.ASSISTANT_DB_PASSWORD;
  if (!password || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(
      `ASSISTANT_DB_PASSWORD must be set and at least ${MIN_PASSWORD_LENGTH} characters`,
    );
  }
  return password;
}

// Identifiers can't be bind parameters, so table/column names are
// interpolated -- safe only because they're the constants above, never input.
const quoteIdent = (name: string) => `"${name.replaceAll('"', '""')}"`;

// Idempotent, like the other seeds: creates the role if missing, resets its
// password, then revokes everything and re-grants exactly the list above, so
// removing a column here really removes access on the next run. Re-run after
// any migration that recreates a granted table -- dropping a table drops its
// grants.
export async function seedAssistantReader(prisma: PrismaClient) {
  const password = requireAssistantReaderPassword();

  const role = quoteIdent(ASSISTANT_READER_ROLE);

  await prisma.$transaction(async (tx) => {
    // Every statement below targets only this role -- nothing drops a role or
    // touches another one. The one way this could hit `postgres` (or the
    // seed's own login) is the constant being changed to name it: the seed
    // would then reset that login's password and make it read-only by
    // default. Refuse rather than trust the constant.
    const [{ current_user: currentUser }] = await tx.$queryRaw<
      { current_user: string }[]
    >`SELECT current_user`;
    const [existing] = await tx.$queryRaw<{ rolsuper: boolean }[]>`
      SELECT rolsuper FROM pg_roles WHERE rolname = ${ASSISTANT_READER_ROLE}`;
    if (ASSISTANT_READER_ROLE === currentUser || existing?.rolsuper) {
      throw new Error(
        `Refusing to modify "${ASSISTANT_READER_ROLE}": it's the seed's own login or a superuser`,
      );
    }

    await tx.$executeRawUnsafe(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ASSISTANT_READER_ROLE}') THEN
          CREATE ROLE ${role} LOGIN;
        END IF;
      END
      $$`);

    // CREATE/ALTER ROLE ... PASSWORD can't take a $1 parameter, and splicing
    // the password into SQL would be an injection risk. So: bind it into a
    // transaction-local setting, then let Postgres quote it with format('%L').
    await tx.$queryRaw`SELECT set_config('app.assistant_reader_password', ${password}, true)`;
    await tx.$executeRawUnsafe(`
      DO $$
      BEGIN
        EXECUTE format('ALTER ROLE ${role} WITH LOGIN PASSWORD %L',
                       current_setting('app.assistant_reader_password'));
      END
      $$`);

    // Start from nothing (also revokes column-level grants), then grant the list.
    await tx.$executeRawUnsafe(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${role}`);
    await tx.$executeRawUnsafe(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM ${role}`);
    await tx.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO ${role}`);
    for (const [table, columns] of Object.entries(ASSISTANT_READER_GRANTS)) {
      await tx.$executeRawUnsafe(
        `GRANT SELECT (${columns.map(quoteIdent).join(", ")}) ON ${quoteIdent(table)} TO ${role}`,
      );
    }

    // Defaults for every session this role opens -- a backstop in case the
    // runner's own BEGIN READ ONLY / SET LOCAL statement_timeout is ever skipped.
    await tx.$executeRawUnsafe(`ALTER ROLE ${role} SET default_transaction_read_only = on`);
    await tx.$executeRawUnsafe(`ALTER ROLE ${role} SET statement_timeout = '5s'`);
  });
}
