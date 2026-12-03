import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  plugins: [tsconfigPaths(), react()],
  test: {
    environment: "jsdom",
    setupFiles: ["./vitest.setup.ts"],
    env: {
      // src/lib/session.ts reads this at module-load time; needs to exist
      // before any test file imports it. Not a real secret.
      SESSION_SECRET: "test-only-session-secret-not-used-anywhere-real",
      // src/lib/email.tsx reads these at module-load time too. Not a real
      // key -- the Resend client itself is mocked in email.test.ts, so this
      // only needs to exist, never actually authenticate.
      RESEND_API_KEY: "test-only-resend-api-key-not-used-anywhere-real",
      RESEND_FROM_EMAIL: "Mini Linear <test@example.com>",
      // src/lib/llm.ts reads these at module-load time. Not real -- the
      // Gemini client is mocked in llm.test.ts.
      LLM_API_KEY: "test-only-llm-api-key-not-used-anywhere-real",
      LLM_MODEL: "test-only-llm-model",
      // src/server/db/assistant.ts reads this at module-load time. Never
      // connected to -- the Prisma client is mocked in assistant.test.ts.
      ASSISTANT_DATABASE_URL: "postgresql://assistant_reader:test@localhost:5432/test",
    },
  },
});
