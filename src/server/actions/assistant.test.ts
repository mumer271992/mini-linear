import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifySession } from "@/server/db/session";
import { requireMembership, requirePermission } from "@/server/db/organization";
import { generateAnswer, generateSQL } from "@/lib/llm";
import { runReadOnlyQuery } from "@/server/db/assistant";
import { MAX_QUESTION_LENGTH } from "@/lib/assistant";
import { askAssistant } from "./assistant";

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

describe("askAssistant", () => {
  beforeEach(() => {
    mockedVerifySession.mockResolvedValue({
      sessionId: "session-1",
      userId: "user-1",
      lastOrganizationId: null,
    });
    mockedRequireMembership.mockResolvedValue({ organizationId: "org-1", userId: "user-1" } as never);
    mockedRequirePermission.mockReset();
    mockedGenerateSQL.mockReset();
    mockedGenerateSQL.mockResolvedValue({ sql: "SELECT name FROM projects LIMIT 50" });
    mockedRunReadOnlyQuery.mockReset().mockResolvedValue(ROWS);
    mockedGenerateAnswer.mockReset().mockResolvedValue("Launch is your only project.");
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("checks membership in the requested organization", async () => {
    await askAssistant("acme", "What's overdue?");
    expect(mockedRequireMembership).toHaveBeenCalledWith("user-1", "acme");
  });

  it("doesn't call the LLM when the caller isn't a member", async () => {
    mockedRequireMembership.mockRejectedValue(new Error("You are not a member of this organization."));

    await expect(askAssistant("acme", "What's overdue?")).rejects.toThrow("not a member");
    expect(mockedGenerateSQL).not.toHaveBeenCalled();
  });

  it("requires the assistant:use permission", async () => {
    await askAssistant("acme", "What's overdue?");
    expect(mockedRequirePermission).toHaveBeenCalledWith(
      { organizationId: "org-1", userId: "user-1" },
      "assistant:use",
    );
  });

  it("doesn't call the LLM when the role lacks assistant:use", async () => {
    mockedRequirePermission.mockImplementationOnce(() => {
      throw new Error("You do not have permission to perform this action.");
    });

    await expect(askAssistant("acme", "What's overdue?")).rejects.toThrow(
      "You do not have permission to perform this action.",
    );
    expect(mockedGenerateSQL).not.toHaveBeenCalled();
    expect(mockedRunReadOnlyQuery).not.toHaveBeenCalled();
  });

  it("generates SQL from the trimmed question and logs it", async () => {
    await askAssistant("acme", "  What's overdue?  ");

    expect(mockedGenerateSQL).toHaveBeenCalledWith("What's overdue?");
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("SELECT name FROM projects LIMIT 50"),
    );
  });

  it("runs the SQL scoped to the caller's org and user, then answers from the rows", async () => {
    const result = await askAssistant("acme", "  What's overdue?  ");

    expect(mockedRunReadOnlyQuery).toHaveBeenCalledWith("SELECT name FROM projects LIMIT 50", {
      organizationId: "org-1",
      userId: "user-1",
    });
    expect(mockedGenerateAnswer).toHaveBeenCalledWith("What's overdue?", ROWS);
    expect(result).toEqual({ result: "Launch is your only project." });
  });

  it("doesn't run anything when the model declines", async () => {
    mockedGenerateSQL.mockResolvedValue({ error: "I can only read data, not change it." });

    await askAssistant("acme", "Delete all tasks");

    expect(mockedRunReadOnlyQuery).not.toHaveBeenCalled();
    expect(mockedGenerateAnswer).not.toHaveBeenCalled();
  });

  it("returns a generic error, not the database's, when the query fails", async () => {
    mockedRunReadOnlyQuery.mockRejectedValue(new Error("permission denied for table users"));

    const result = await askAssistant("acme", "What's overdue?");

    expect(result).toEqual({
      error: "The assistant couldn't look that up. Try rephrasing your question.",
    });
    expect(mockedGenerateAnswer).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalled();
  });

  it("returns a generic error, not the raw one, when generateAnswer throws", async () => {
    mockedGenerateAnswer.mockRejectedValue(new Error("quota exceeded"));

    const result = await askAssistant("acme", "What's overdue?");

    expect(result).toEqual({ error: "The assistant couldn't answer right now. Please try again." });
    expect(console.error).toHaveBeenCalled();
  });

  it("doesn't log the question or SQL in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      await askAssistant("acme", "What's overdue?");
    } finally {
      vi.unstubAllEnvs();
    }

    expect(console.log).not.toHaveBeenCalled();
  });

  it("doesn't log the query results", async () => {
    await askAssistant("acme", "What's overdue?");

    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain("Launch");
  });

  it("passes the model's refusal through to the user", async () => {
    mockedGenerateSQL.mockResolvedValue({ error: "I can only read data, not change it." });

    await expect(askAssistant("acme", "Delete all tasks")).resolves.toEqual({
      error: "I can only read data, not change it.",
    });
  });

  it("returns a generic error, not the raw one, when generateSQL throws", async () => {
    mockedGenerateSQL.mockRejectedValue(new Error("quota exceeded"));

    const result = await askAssistant("acme", "What's overdue?");

    expect(result).toEqual({ error: "The assistant couldn't answer right now. Please try again." });
    expect(console.error).toHaveBeenCalled();
  });

  it("rejects an empty question without calling the LLM", async () => {
    await expect(askAssistant("acme", "   ")).resolves.toEqual({ error: "Please enter a question." });
    expect(mockedGenerateSQL).not.toHaveBeenCalled();
  });

  it.each([123, null, undefined, { text: "What's overdue?" }])(
    "rejects a non-string question (%s) without calling the LLM",
    async (question) => {
      await expect(askAssistant("acme", question)).resolves.toEqual({
        error: "Please enter a question.",
      });
      expect(mockedGenerateSQL).not.toHaveBeenCalled();
    },
  );

  it("rejects a question over the length limit without calling the LLM", async () => {
    const result = await askAssistant("acme", "a".repeat(MAX_QUESTION_LENGTH + 1));
    expect(result.error).toMatch(/at most/);
    expect(mockedGenerateSQL).not.toHaveBeenCalled();
  });
});
