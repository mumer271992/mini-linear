import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { redirect } from "next/navigation";
import { verifySession } from "@/server/db/session";
import { requireMembership, requirePermission } from "@/server/db/organization";
import { generateAnswer, generateSQL } from "@/lib/llm";
import { runReadOnlyQuery } from "@/server/db/assistant";
import { MAX_QUESTION_LENGTH } from "@/lib/assistant";
import { POST } from "./route";

vi.mock("@/server/db/session", () => ({ verifySession: vi.fn() }));
vi.mock("@/server/db/organization", () => ({
  requireMembership: vi.fn(),
  requirePermission: vi.fn(),
}));
vi.mock("@/lib/llm", () => ({ generateSQL: vi.fn(), generateAnswer: vi.fn() }));
vi.mock("@/server/db/assistant", () => ({ runReadOnlyQuery: vi.fn() }));

const mockedVerifySession = vi.mocked(verifySession);
const mockedRequireMembership = vi.mocked(requireMembership);
const mockedRequirePermission = vi.mocked(requirePermission);
const mockedGenerateSQL = vi.mocked(generateSQL);
const mockedGenerateAnswer = vi.mocked(generateAnswer);
const mockedRunReadOnlyQuery = vi.mocked(runReadOnlyQuery);

const ROWS = [{ project_name: "Launch" }];
const MEMBERSHIP = { organizationId: "org-1", userId: "user-1" };

interface PostOptions {
  body?: unknown;
  origin?: string | null;
  signal?: AbortSignal;
}

function post({
  body = { orgSlug: "acme", question: "What's overdue?" },
  origin = "https://mini-linear.test",
  signal,
}: PostOptions = {}) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    host: "mini-linear.test",
  };
  if (origin) headers.origin = origin;
  return POST(
    new NextRequest("https://mini-linear.test/api/assistant", {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
      signal,
    }),
  );
}

// What redirect() throws -- a real one, so unstable_rethrow recognises it.
function redirectError(path: string) {
  try {
    redirect(path);
  } catch (error) {
    return error;
  }
}

describe("POST /api/assistant", () => {
  beforeEach(() => {
    mockedVerifySession.mockReset().mockResolvedValue({
      sessionId: "session-1",
      userId: "user-1",
      lastOrganizationId: null,
      email: "user@example.com",
    });
    mockedRequireMembership.mockReset().mockResolvedValue(MEMBERSHIP as never);
    mockedRequirePermission.mockReset();
    mockedGenerateSQL.mockReset().mockResolvedValue({ sql: "SELECT name FROM projects LIMIT 50" });
    mockedRunReadOnlyQuery.mockReset().mockResolvedValue(ROWS);
    mockedGenerateAnswer.mockReset().mockResolvedValue("Launch is your only project.");
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("access", () => {
    it.each([
      ["from another site", "https://evil.test"],
      ["without an Origin header", null],
      ["with a malformed Origin header", "not a url"],
    ])("rejects a request %s before checking the session", async (_, origin) => {
      const response = await post({ origin });

      expect(response.status).toBe(403);
      expect(mockedVerifySession).not.toHaveBeenCalled();
    });

    it("lets verifySession's redirect through, like a Server Action", async () => {
      const error = redirectError("/login");
      mockedVerifySession.mockRejectedValue(error);

      await expect(post()).rejects.toBe(error);
      expect(mockedGenerateSQL).not.toHaveBeenCalled();
    });

    it("lets a redirect from the membership check through instead of returning 403", async () => {
      const error = redirectError("/onboarding");
      mockedRequireMembership.mockRejectedValue(error);

      await expect(post()).rejects.toBe(error);
    });

    it("checks membership in the organization from the body", async () => {
      await post();
      expect(mockedRequireMembership).toHaveBeenCalledWith("user-1", "acme");
    });

    it("returns 403, without calling the LLM, when the caller isn't a member", async () => {
      mockedRequireMembership.mockRejectedValue(new Error("You are not a member of this organization."));

      const response = await post();

      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "You don't have access to the assistant." });
      expect(mockedGenerateSQL).not.toHaveBeenCalled();
    });

    it("requires the assistant:use permission", async () => {
      await post();
      expect(mockedRequirePermission).toHaveBeenCalledWith(MEMBERSHIP, "assistant:use");
    });

    it("returns 403, without calling the LLM, when the role lacks assistant:use", async () => {
      mockedRequirePermission.mockImplementationOnce(() => {
        throw new Error("You do not have permission to perform this action.");
      });

      const response = await post();

      expect(response.status).toBe(403);
      expect(mockedGenerateSQL).not.toHaveBeenCalled();
      expect(mockedRunReadOnlyQuery).not.toHaveBeenCalled();
    });
  });

  describe("validation", () => {
    it.each([
      ["a body that isn't JSON", "{not json"],
      ["a missing orgSlug", { question: "What's overdue?" }],
      ["a non-string orgSlug", { orgSlug: 42, question: "What's overdue?" }],
      ["an empty orgSlug", { orgSlug: "", question: "What's overdue?" }],
    ])("returns 400 for %s", async (_, body) => {
      const response = await post({ body });

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Invalid request." });
      expect(mockedRequireMembership).not.toHaveBeenCalled();
    });

    it("rejects an empty question without calling the LLM", async () => {
      const response = await post({ body: { orgSlug: "acme", question: "   " } });

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Please enter a question." });
      expect(mockedGenerateSQL).not.toHaveBeenCalled();
    });

    it.each([123, null, undefined, { text: "What's overdue?" }])(
      "rejects a non-string question (%s) without calling the LLM",
      async (question) => {
        const response = await post({ body: { orgSlug: "acme", question } });

        expect(await response.json()).toEqual({ error: "Please enter a question." });
        expect(mockedGenerateSQL).not.toHaveBeenCalled();
      },
    );

    it("rejects a question over the length limit without calling the LLM", async () => {
      const response = await post({
        body: { orgSlug: "acme", question: "a".repeat(MAX_QUESTION_LENGTH + 1) },
      });

      expect((await response.json()).error).toMatch(/at most/);
      expect(mockedGenerateSQL).not.toHaveBeenCalled();
    });
  });

  describe("answering", () => {
    it("generates SQL from the trimmed question, passing the request's signal", async () => {
      await post({ body: { orgSlug: "acme", question: "  What's overdue?  " } });

      expect(mockedGenerateSQL).toHaveBeenCalledWith("What's overdue?", expect.any(AbortSignal));
      expect(console.log).toHaveBeenCalledWith(
        expect.stringContaining("SELECT name FROM projects LIMIT 50"),
      );
    });

    it("runs the SQL scoped to the caller's org and user, then answers from the rows", async () => {
      const response = await post({ body: { orgSlug: "acme", question: "  What's overdue?  " } });

      expect(mockedRunReadOnlyQuery).toHaveBeenCalledWith("SELECT name FROM projects LIMIT 50", MEMBERSHIP);
      expect(mockedGenerateAnswer).toHaveBeenCalledWith("What's overdue?", ROWS, expect.any(AbortSignal));
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ result: "Launch is your only project." });
    });

    it("passes the model's refusal through, without running anything", async () => {
      mockedGenerateSQL.mockResolvedValue({ error: "I can only read data, not change it." });

      const response = await post({ body: { orgSlug: "acme", question: "Delete all tasks" } });

      expect(response.status).toBe(422);
      expect(await response.json()).toEqual({ error: "I can only read data, not change it." });
      expect(mockedRunReadOnlyQuery).not.toHaveBeenCalled();
      expect(mockedGenerateAnswer).not.toHaveBeenCalled();
    });

    it("returns a generic error, not the raw one, when generateSQL throws", async () => {
      mockedGenerateSQL.mockRejectedValue(new Error("quota exceeded"));

      const response = await post();

      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({
        error: "The assistant couldn't answer right now. Please try again.",
      });
      expect(console.error).toHaveBeenCalled();
    });

    it("returns a generic error, not the database's, when the query fails", async () => {
      mockedRunReadOnlyQuery.mockRejectedValue(new Error("permission denied for table users"));

      const response = await post();

      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({
        error: "The assistant couldn't look that up. Try rephrasing your question.",
      });
      expect(mockedGenerateAnswer).not.toHaveBeenCalled();
      expect(console.error).toHaveBeenCalled();
    });

    it("returns a generic error, not the raw one, when generateAnswer throws", async () => {
      mockedGenerateAnswer.mockRejectedValue(new Error("quota exceeded"));

      const response = await post();

      expect(response.status).toBe(502);
      expect(await response.json()).toEqual({
        error: "The assistant couldn't answer right now. Please try again.",
      });
      expect(console.error).toHaveBeenCalled();
    });

    it("doesn't log the question or SQL in production", async () => {
      vi.stubEnv("NODE_ENV", "production");
      try {
        await post();
      } finally {
        vi.unstubAllEnvs();
      }

      expect(console.log).not.toHaveBeenCalled();
    });

    it("doesn't log the query results", async () => {
      await post();
      expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain("Launch");
    });
  });

  describe("cancellation", () => {
    it("skips the query and the answer when the client leaves while SQL is generated", async () => {
      const controller = new AbortController();
      mockedGenerateSQL.mockImplementation(async () => {
        controller.abort();
        return { sql: "SELECT name FROM projects LIMIT 50" };
      });

      const response = await post({ signal: controller.signal });

      expect(response.status).toBe(499);
      expect(mockedRunReadOnlyQuery).not.toHaveBeenCalled();
      expect(mockedGenerateAnswer).not.toHaveBeenCalled();
    });

    it("skips the answer when the client leaves during the query", async () => {
      const controller = new AbortController();
      mockedRunReadOnlyQuery.mockImplementation(async () => {
        controller.abort();
        return ROWS;
      });

      const response = await post({ signal: controller.signal });

      expect(response.status).toBe(499);
      expect(mockedGenerateAnswer).not.toHaveBeenCalled();
    });

    it.each([
      ["generateSQL", mockedGenerateSQL],
      ["generateAnswer", mockedGenerateAnswer],
    ] as const)("doesn't log a %s call cancelled by the client as a failure", async (_, mocked) => {
      const controller = new AbortController();
      mocked.mockImplementation(async () => {
        controller.abort();
        throw new DOMException("aborted", "AbortError");
      });

      const response = await post({ signal: controller.signal });

      expect(response.status).toBe(499);
      expect(console.error).not.toHaveBeenCalled();
    });
  });
});
