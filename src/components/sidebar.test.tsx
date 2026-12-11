import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { verifySession } from "@/server/db/session";
import { requireMembership, requireOrganization } from "@/server/db/organization";
import { OrganizationSwitcher } from "@/components/organization-switcher";
import { Sidebar } from "./sidebar";

vi.mock("@/server/db/session", () => ({ verifySession: vi.fn() }));
vi.mock("@/server/db/organization", () => ({
  hasPermission: vi.fn(() => false),
  requireMembership: vi.fn(),
  requireOrganization: vi.fn(),
}));
// The user table must not be read here: the email comes from the session.
vi.mock("@/server/db/user", () => ({ findUserById: vi.fn() }));
vi.mock("@/components/organization-switcher", () => ({
  OrganizationSwitcher: vi.fn(() => <div data-testid="organization-switcher" />),
}));

const mockedVerifySession = vi.mocked(verifySession);
const mockedRequireMembership = vi.mocked(requireMembership);
const mockedRequireOrganization = vi.mocked(requireOrganization);
const mockedOrganizationSwitcher = vi.mocked(OrganizationSwitcher);

describe("Sidebar", () => {
  it("passes the session's email to the switcher without a separate user lookup", async () => {
    const { findUserById } = await import("@/server/db/user");
    mockedVerifySession.mockResolvedValue({
      sessionId: "session-1",
      userId: "user-1",
      lastOrganizationId: null,
      email: "ada@example.com",
    });
    mockedRequireMembership.mockResolvedValue({} as never);
    mockedRequireOrganization.mockResolvedValue([
      { id: "org-1", name: "Acme", slug: "acme" },
    ] as never);

    render(await Sidebar({ orgSlug: "acme" }));

    expect(screen.getByTestId("organization-switcher")).toBeInTheDocument();
    expect(mockedOrganizationSwitcher.mock.calls[0][0]).toMatchObject({
      currentOrganizationId: "org-1",
      userEmail: "ada@example.com",
    });
    expect(findUserById).not.toHaveBeenCalled();
  });
});
