import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { seedRoles } from "./seeds/roles";
import {
  requireAssistantReaderPassword,
  seedAssistantReader,
} from "./seeds/assistant-reader";

// engineType = "client" (see schema.prisma) has no built-in query engine, so
// the client needs the same driver adapter as the app's src/server/db -- a
// bare `new PrismaClient()` throws at runtime. DATABASE_URL comes from
// whichever env file the calling script sourced (.env or .env.production).
const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter });

async function main() {
  // Fail before anything is written, so a run either fully seeds or changes
  // nothing -- never roles updated and the assistant role left behind.
  requireAssistantReaderPassword();
  await seedRoles(prisma);
  await seedAssistantReader(prisma);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
