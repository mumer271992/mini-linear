import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { verifySession } from "@/server/db/session";
import { getOrganizationMembers, requireMembership } from "@/server/db/organization";
import { getTasksForProject } from "@/server/db/task";
import ProjectTasksPage from "./page";

vi.mock("@/server/db/session", () => ({ verifySession: vi.fn() }));
vi.mock("@/server/db/organization", () => ({
  getOrganizationMembers: vi.fn(),
  requireMembership: vi.fn(),
}));
vi.mock("@/server/db/task", () => ({ getTasksForProject: vi.fn() }));

// Stubbed, matching how create-project-modal.test.tsx stubs CreateProjectForm,
// so this test only checks what's specific to this page: fetching members and
// tasks, parsing searchParams, and passing props through correctly.
vi.mock("@/components/tasks-container", () => ({
  TasksContainer: ({
    orgSlug,
    projectSlug,
    members,
    tasks,
    appliedStatuses,
    appliedAssigneeIds,
  }: {
    orgSlug: string;
    projectSlug: string;
    members: { id: string; name: string }[];
    tasks: unknown[];
    appliedStatuses: string[];
    appliedAssigneeIds: string[];
  }) => (
    <div>
      tasks container for {orgSlug}/{projectSlug}, {members.length} member(s), {tasks.length} task(s), statuses=
      {appliedStatuses.join("|")}, assignees={appliedAssigneeIds.join("|")}
    </div>
  ),
}));

const mockedGetOrganizationMembers = vi.mocked(getOrganizationMembers);
const mockedVerifySession = vi.mocked(verifySession);
const mockedRequireMembership = vi.mocked(requireMembership);
const mockedGetTasksForProject = vi.mocked(getTasksForProject);

beforeEach(() => {
  vi.clearAllMocks();
  mockedVerifySession.mockResolvedValue({
    sessionId: "session-1",
    userId: "user-1",
    lastOrganizationId: null,
    email: "user@example.com",
  });
  mockedRequireMembership.mockResolvedValue({ id: "membership-1" } as never);
  mockedGetTasksForProject.mockResolvedValue([]);
});

function renderTasksPage(orgSlug = "acme") {
  return ProjectTasksPage({
    params: Promise.resolve({ orgSlug, projectSlug: "website-redesign-abc123" }),
    searchParams: Promise.resolve({}),
  } as never);
}

describe("ProjectTasksPage", () => {
  it("fetches org members and tasks and renders TasksContainer when there are no filters", async () => {
    mockedGetOrganizationMembers.mockResolvedValue([{ id: "user-1", name: "Alice" }]);
    mockedGetTasksForProject.mockResolvedValue([{ id: "task-1" }, { id: "task-2" }] as never);

    const page = await ProjectTasksPage({
      params: Promise.resolve({ orgSlug: "acme", projectSlug: "website-redesign-abc123" }),
      searchParams: Promise.resolve({}),
    } as never);
    render(page);

    expect(mockedGetOrganizationMembers).toHaveBeenCalledWith("acme");
    expect(mockedGetTasksForProject).toHaveBeenCalledWith("acme", "website-redesign-abc123", {
      statuses: [],
      assigneeIds: [],
    });
    expect(
      screen.getByText(
        "tasks container for acme/website-redesign-abc123, 1 member(s), 2 task(s), statuses=, assignees=",
      ),
    ).toBeInTheDocument();
  });

  it("parses comma-separated status and assignee query params", async () => {
    mockedGetOrganizationMembers.mockResolvedValue([]);

    const page = await ProjectTasksPage({
      params: Promise.resolve({ orgSlug: "acme", projectSlug: "website-redesign-abc123" }),
      searchParams: Promise.resolve({ status: "BACKLOG,TODO", assignee: "user-1,unassigned" }),
    } as never);
    render(page);

    expect(
      screen.getByText(
        "tasks container for acme/website-redesign-abc123, 0 member(s), 0 task(s), statuses=BACKLOG|TODO, assignees=user-1|unassigned",
      ),
    ).toBeInTheDocument();
  });

  it("fetches tasks with the parsed filters", async () => {
    mockedGetOrganizationMembers.mockResolvedValue([]);

    await ProjectTasksPage({
      params: Promise.resolve({ orgSlug: "acme", projectSlug: "website-redesign-abc123" }),
      searchParams: Promise.resolve({ status: "TODO,NOT_A_REAL_STATUS", assignee: "user-1,unassigned" }),
    } as never);

    expect(mockedGetTasksForProject).toHaveBeenCalledWith("acme", "website-redesign-abc123", {
      statuses: ["TODO"],
      assigneeIds: ["user-1", "unassigned"],
    });
  });

  it("starts loading tasks without waiting for the members", async () => {
    // Members never resolve: tasks must already have been requested anyway.
    mockedGetOrganizationMembers.mockReturnValue(new Promise(() => {}));

    void renderTasksPage();

    await vi.waitFor(() => expect(mockedGetTasksForProject).toHaveBeenCalled());
  });

  it("discards a status query param value that isn't a real TaskStatus", async () => {
    mockedGetOrganizationMembers.mockResolvedValue([]);

    const page = await ProjectTasksPage({
      params: Promise.resolve({ orgSlug: "acme", projectSlug: "website-redesign-abc123" }),
      searchParams: Promise.resolve({ status: "BACKLOG,NOT_A_REAL_STATUS" }),
    } as never);
    render(page);

    expect(
      screen.getByText(
        "tasks container for acme/website-redesign-abc123, 0 member(s), 0 task(s), statuses=BACKLOG, assignees=",
      ),
    ).toBeInTheDocument();
  });

  it("checks membership itself instead of relying on the layout", async () => {
    mockedGetOrganizationMembers.mockResolvedValue([]);

    await renderTasksPage();

    expect(mockedRequireMembership).toHaveBeenCalledWith("user-1", "acme");
  });

  it("reads nothing and renders no tasks when the session check fails", async () => {
    mockedVerifySession.mockRejectedValue(new Error("NEXT_REDIRECT:/verify-email"));

    await expect(renderTasksPage()).rejects.toThrow("NEXT_REDIRECT:/verify-email");
    expect(mockedGetOrganizationMembers).not.toHaveBeenCalled();
    expect(mockedGetTasksForProject).not.toHaveBeenCalled();
  });

  it("reads nothing and renders no tasks for a non-member", async () => {
    mockedRequireMembership.mockRejectedValue(new Error("You are not a member of this organization."));

    await expect(renderTasksPage("other-org")).rejects.toThrow("not a member of this organization");
    expect(mockedGetOrganizationMembers).not.toHaveBeenCalled();
    expect(mockedGetTasksForProject).not.toHaveBeenCalled();
  });
});
