import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { notFound } from "next/navigation";
import { verifySession } from "@/server/db/session";
import { hasPermission, requireMembership } from "@/server/db/organization";
import AgenticAssistant from "./page";

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("@/server/db/session", () => ({ verifySession: vi.fn() }));
vi.mock("@/server/db/organization", () => ({
  hasPermission: vi.fn(),
  requireMembership: vi.fn(),
}));
// The chatbox has its own coverage (and calls a Server Action) -- stub it.
vi.mock("@/components/assistant-chatbox", () => ({
  AssistantChatbox: ({ orgSlug }: { orgSlug: string }) => <div>chatbox for {orgSlug}</div>,
}));

const mockedVerifySession = vi.mocked(verifySession);
const mockedHasPermission = vi.mocked(hasPermission);
const mockedRequireMembership = vi.mocked(requireMembership);

const fakeMembership = { id: "membership-1", role: { permissions: [] } };

async function renderPage() {
  const page = await AgenticAssistant({
    params: Promise.resolve({ orgSlug: "acme" }),
  } as never);
  render(page);
}

describe("AgenticAssistant page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedVerifySession.mockResolvedValue({
      sessionId: "session-1",
      userId: "user-1",
      lastOrganizationId: null,
      email: "user@example.com",
    });
    mockedRequireMembership.mockResolvedValue(fakeMembership as never);
  });

  it("renders the chatbox for roles with assistant:use", async () => {
    mockedHasPermission.mockReturnValue(true);

    await renderPage();

    expect(mockedRequireMembership).toHaveBeenCalledWith("user-1", "acme");
    expect(mockedHasPermission).toHaveBeenCalledWith(fakeMembership, "assistant:use");
    expect(screen.getByText("chatbox for acme")).toBeInTheDocument();
  });

  it("404s for roles without assistant:use", async () => {
    mockedHasPermission.mockReturnValue(false);

    await expect(renderPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalled();
  });
});
