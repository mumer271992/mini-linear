import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { after } from "next/server";
import { verifySession, setSessionOrganization } from "@/server/db/session";
import { requireMembership } from "@/server/db/organization";
import OrganizationDashboardPage from "./page";

vi.mock("@/server/db/session", () => ({
  verifySession: vi.fn(),
  setSessionOrganization: vi.fn(),
}));
// after() needs a real request scope; the mock keeps the callback so a test
// can run it, the way Next.js would once the response is sent.
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/server/db/organization", () => ({
  requireMembership: vi.fn(),
}));

// TaskStatusStats is itself an async Server Component -- React's plain
// client renderer (what RTL uses here) can only resolve the one async
// component we manually await ourselves below, not a nested one. Stub it,
// matching the pattern used for TasksContainer in tasks/page.test.tsx.
vi.mock("@/components/task-status-stats", () => ({
  TaskStatusStats: ({ orgSlug }: { orgSlug: string }) => <div>stats for {orgSlug}</div>,
}));
vi.mock("@/components/my-tasks-list", () => ({
  MyTasksList: ({ orgSlug, userId }: { orgSlug: string; userId: string }) => (
    <div>
      my tasks for {userId} in {orgSlug}
    </div>
  ),
}));

const mockedVerifySession = vi.mocked(verifySession);
const mockedSetSessionOrganization = vi.mocked(setSessionOrganization);
const mockedRequireMembership = vi.mocked(requireMembership);
const mockedAfter = vi.mocked(after);

// Runs what the page scheduled with after(), as Next.js does after the
// response.
async function runAfterCallbacks() {
  for (const [callback] of mockedAfter.mock.calls) {
    await (callback as () => Promise<void>)();
  }
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("OrganizationDashboardPage", () => {
  it("renders the welcome heading and the task status stats", async () => {
    mockedVerifySession.mockResolvedValue({
      sessionId: "session-1",
      userId: "user-1",
      lastOrganizationId: null,
      email: "user@example.com",
    });
    mockedRequireMembership.mockResolvedValue({
      organization: { id: "org-1", name: "Acme Studio", slug: "acme" },
    } as never);

    const page = await OrganizationDashboardPage({
      params: Promise.resolve({ orgSlug: "acme" }),
    } as never);
    render(page);

    expect(screen.getByText("Welcome to Acme Studio")).toBeInTheDocument();
    expect(screen.getByText("stats for acme")).toBeInTheDocument();
    expect(screen.getByText("my tasks for user-1 in acme")).toBeInTheDocument();
    // Not before the page is sent -- only once the after() work runs.
    expect(mockedSetSessionOrganization).not.toHaveBeenCalled();
    await runAfterCallbacks();
    expect(mockedSetSessionOrganization).toHaveBeenCalledWith("session-1", "org-1");
  });

  it("logs, rather than throws, when remembering the org fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockedVerifySession.mockResolvedValue({
      sessionId: "session-1",
      userId: "user-1",
      lastOrganizationId: null,
      email: "user@example.com",
    });
    mockedRequireMembership.mockResolvedValue({
      organization: { id: "org-1", name: "Acme Studio", slug: "acme" },
    } as never);
    mockedSetSessionOrganization.mockRejectedValue(new Error("db down"));

    await OrganizationDashboardPage({ params: Promise.resolve({ orgSlug: "acme" }) } as never);

    await expect(runAfterCallbacks()).resolves.toBeUndefined();
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("checks membership and remembers nothing for an unknown org or a non-member", async () => {
    mockedVerifySession.mockResolvedValue({
      sessionId: "session-1",
      userId: "user-1",
      lastOrganizationId: null,
      email: "user@example.com",
    });
    mockedRequireMembership.mockRejectedValue(new Error("You are not a member of this organization."));

    await expect(
      OrganizationDashboardPage({
        params: Promise.resolve({ orgSlug: "no-such-org" }),
      } as never),
    ).rejects.toThrow("not a member of this organization");
    expect(mockedRequireMembership).toHaveBeenCalledWith("user-1", "no-such-org");
    // after() still runs when a page errors, so it must not be scheduled.
    expect(mockedAfter).not.toHaveBeenCalled();
    expect(mockedSetSessionOrganization).not.toHaveBeenCalled();
  });
});
