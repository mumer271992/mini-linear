import { unstable_rethrow } from "next/navigation";
import type { NextRequest } from "next/server";
import { verifySession } from "@/server/db/session";
import { requireMembership, requirePermission } from "@/server/db/organization";
import { MAX_QUESTION_LENGTH } from "@/lib/assistant";
import { generateAnswer, generateSQL } from "@/lib/llm";
import { runReadOnlyQuery, type QueryRow } from "@/server/db/assistant";

// A Route Handler rather than a Server Action so the user can stop a question:
// a Server Action can't be cancelled from the client, and the client
// dispatches them one at a time, so not even a second "cancel" action could
// get through while one is running. Here, request.signal fires when the
// client aborts the fetch or leaves the page.

function errorResponse(error: string, status: number) {
  return Response.json({ error }, { status });
}

// The client stopped or left, so nobody reads this. 499 is the de facto
// "client closed request" code, so these stand out in request logs.
function cancelledResponse() {
  return new Response(null, { status: 499 });
}

// Server Actions get this check from Next.js; a Route Handler must do it
// itself. Compares Origin with the host the same way Next does for actions,
// so a page on another site can't post here with the user's cookie.
function isSameOrigin(request: NextRequest) {
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) {
    return errorResponse("Forbidden.", 403);
  }

  // Outside any try/catch, so its redirect to /login or /verify-email leaves
  // the handler as a real redirect -- the client follows it, as it does for
  // Server Actions.
  const session = await verifySession();

  let body: { orgSlug?: unknown; question?: unknown };
  try {
    body = await request.json();
  } catch {
    return errorResponse("Invalid request.", 400);
  }
  if (typeof body?.orgSlug !== "string" || !body.orgSlug) {
    return errorResponse("Invalid request.", 400);
  }

  let membership;
  try {
    membership = await requireMembership(session.userId, body.orgSlug);
    // Checked before any LLM call, so roles without it can't spend tokens.
    requirePermission(membership, "assistant:use");
  } catch (error) {
    // Lets a Next.js redirect through instead of turning it into a 403.
    unstable_rethrow(error);
    console.error("[assistant] access check failed:", error);
    return errorResponse("You don't have access to the assistant.", 403);
  }

  // The body is whatever the client sent, whatever the type says -- a
  // non-string must return an error, not throw on .trim().
  const trimmed = typeof body.question === "string" ? body.question.trim() : "";
  if (!trimmed) {
    return errorResponse("Please enter a question.", 400);
  }
  if (trimmed.length > MAX_QUESTION_LENGTH) {
    return errorResponse(`Questions can be at most ${MAX_QUESTION_LENGTH} characters.`, 400);
  }

  const { signal } = request;

  // generateSQL throws on API failures, malformed replies and cancellation --
  // a cancelled call isn't a failure, so it isn't logged.
  let generated;
  try {
    generated = await generateSQL(trimmed, signal);
  } catch (error) {
    if (signal.aborted) return cancelledResponse();
    console.error("[assistant] generateSQL failed:", error);
    return errorResponse("The assistant couldn't answer right now. Please try again.", 502);
  }

  // The model declined (e.g. asked to change data) -- its reason is meant for
  // the user.
  if ("error" in generated) {
    return errorResponse(generated.error, 422);
  }

  // Logged so generated SQL can be checked while the prompt is being tuned.
  // Never in production: questions can hold sensitive text and Vercel keeps
  // logs. Rows are never logged -- they're org data.
  if (process.env.NODE_ENV !== "production") {
    console.log(`[assistant] ${body.orgSlug}: ${trimmed}\n${generated.sql}`);
  }

  // Checked between steps: an aborted Gemini call is still billed, so what
  // saves tokens is not starting the next step.
  if (signal.aborted) return cancelledResponse();

  // A bad query (permission denied, timeout, missing $1) throws -- the cause
  // stays in the server log, as with generateSQL. The query can't be
  // cancelled, but its statement timeout caps it at 5s.
  let rows: QueryRow[];
  try {
    rows = await runReadOnlyQuery(generated.sql, {
      organizationId: membership.organizationId,
      userId: membership.userId,
    });
  } catch (error) {
    console.error("[assistant] runReadOnlyQuery failed:", error);
    return errorResponse("The assistant couldn't look that up. Try rephrasing your question.", 502);
  }

  // The most important check: generateAnswer is the slowest, costliest step.
  if (signal.aborted) return cancelledResponse();

  try {
    const answer = await generateAnswer(trimmed, rows, signal);
    return Response.json({ result: answer });
  } catch (error) {
    if (signal.aborted) return cancelledResponse();
    console.error("[assistant] generateAnswer failed:", error);
    return errorResponse("The assistant couldn't answer right now. Please try again.", 502);
  }
}
