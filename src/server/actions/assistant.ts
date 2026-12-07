"use server";

import { verifySession } from "@/server/db/session";
import { requireMembership, requirePermission } from "@/server/db/organization";
import { MAX_QUESTION_LENGTH } from "@/lib/assistant";
import { generateAnswer, generateSQL } from "@/lib/llm";
import { runReadOnlyQuery, type QueryRow } from "@/server/db/assistant";

interface AskAssistantResult {
  error?: string;
  result?: string;
}

export async function askAssistant(
  organizationSlug: string,
  question: unknown,
): Promise<AskAssistantResult> {
  const session = await verifySession();
  const membership = await requireMembership(session.userId, organizationSlug);
  // Checked before any LLM call, so roles without it can't spend tokens.
  requirePermission(membership, "assistant:use");

  // Server Actions accept any serializable value from the client, whatever the
  // type says -- a non-string must return an error, not throw on .trim().
  const trimmed = typeof question === "string" ? question.trim() : "";
  if (!trimmed) {
    return { error: "Please enter a question." };
  }
  if (trimmed.length > MAX_QUESTION_LENGTH) {
    return {
      error: `Questions can be at most ${MAX_QUESTION_LENGTH} characters.`,
    };
  }

  // generateSQL throws on API failures and malformed replies -- log the real
  // cause server-side, show the user something generic.
  let generated;
  try {
    generated = await generateSQL(trimmed);
  } catch (error) {
    console.error("[assistant] generateSQL failed:", error);
    return {
      error: "The assistant couldn't answer right now. Please try again.",
    };
  }

  // The model declined (e.g. asked to change data) -- its reason is meant for
  // the user.
  if ("error" in generated) {
    return { error: generated.error };
  }

  // Logged so generated SQL can be checked while the prompt is being tuned.
  // Never in production: questions can hold sensitive text and Vercel keeps
  // logs. Rows are never logged -- they're org data.
  if (process.env.NODE_ENV !== "production") {
    console.log(`[assistant] ${organizationSlug}: ${trimmed}\n${generated.sql}`);
  }

  // A bad query (permission denied, timeout, missing $1) throws -- the cause
  // stays in the server log, as with generateSQL.
  let rows: QueryRow[];
  try {
    rows = await runReadOnlyQuery(generated.sql, {
      organizationId: membership.organizationId,
      userId: membership.userId,
    });
  } catch (error) {
    console.error("[assistant] runReadOnlyQuery failed:", error);
    return {
      error: "The assistant couldn't look that up. Try rephrasing your question.",
    };
  }

  try {
    return { result: await generateAnswer(trimmed, rows) };
  } catch (error) {
    console.error("[assistant] generateAnswer failed:", error);
    return {
      error: "The assistant couldn't answer right now. Please try again.",
    };
  }
}
