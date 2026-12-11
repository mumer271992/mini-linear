import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db";
import { findOrganizationBySlugCached } from "@/server/db/organization";
import { findProjectBySlug, getProjectsForOrganization } from "./project";

vi.mock("@/server/db", () => ({
  prisma: { project: { findFirst: vi.fn(), findMany: vi.fn() } },
}));
vi.mock("@/server/db/organization", () => ({ findOrganizationBySlugCached: vi.fn() }));

const mockedFindFirstProject = vi.mocked(prisma.project.findFirst);
const mockedFindManyProjects = vi.mocked(prisma.project.findMany);
const mockedFindOrganization = vi.mocked(findOrganizationBySlugCached);

beforeEach(() => {
  vi.clearAllMocks();
});

describe("findProjectBySlug", () => {
  it("finds the project by its slug within the organization's slug, in one query", async () => {
    const project = { id: "project-1", slug: "launch", organizationId: "org-1" };
    mockedFindFirstProject.mockResolvedValue(project as never);

    await expect(findProjectBySlug("acme", "launch")).resolves.toBe(project);
    expect(mockedFindFirstProject).toHaveBeenCalledWith({
      where: { slug: "launch", organization: { slug: "acme" } },
    });
    // The org is matched inside that query, not looked up first.
    expect(mockedFindOrganization).not.toHaveBeenCalled();
  });

  it("returns null, rather than throwing, for an unknown organization or project", async () => {
    mockedFindFirstProject.mockResolvedValue(null);

    await expect(findProjectBySlug("no-such-org", "launch")).resolves.toBeNull();
  });
});

describe("getProjectsForOrganization", () => {
  it("lists the organization's projects by its slug in one query, newest first, with each lead", async () => {
    mockedFindManyProjects.mockResolvedValue([]);

    await getProjectsForOrganization("acme");

    expect(mockedFindManyProjects).toHaveBeenCalledWith({
      where: { organization: { slug: "acme" } },
      include: { assignedTo: { select: { id: true, name: true } } },
      orderBy: { createdAt: "desc" },
    });
    expect(mockedFindOrganization).not.toHaveBeenCalled();
  });

  it("lists nothing for an unknown organization", async () => {
    mockedFindManyProjects.mockResolvedValue([]);

    await expect(getProjectsForOrganization("no-such-org")).resolves.toEqual([]);
  });
});
