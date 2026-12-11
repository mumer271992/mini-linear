import { after } from "next/server";
import { verifySession, setSessionOrganization } from "@/server/db/session";
import { requireMembership } from "@/server/db/organization";
import { TaskStatusStats } from "@/components/task-status-stats";
import { MyTasksList } from "@/components/my-tasks-list";

export default async function OrganizationDashboardPage({
  params,
}: PageProps<"/dashboard/[orgSlug]">) {
  const session = await verifySession();
  const { orgSlug } = await params;

  // The membership comes with its organization, so there's no separate
  // lookup. An unknown slug throws here like a non-member does, reaching the
  // root error page -- as it already did via the sidebar.
  const { organization } = await requireMembership(session.userId, orgSlug);

  // Remembers this org for the next visit to /dashboard -- this response
  // doesn't need it, so it runs after the page is sent instead of delaying
  // it. Scheduled only once membership passed: an after() callback still
  // runs if the page later errors, so it must never be registered for a
  // non-member. A failure here only loses the "last org" hint, so it's
  // logged rather than thrown.
  after(async () => {
    try {
      await setSessionOrganization(session.sessionId, organization.id);
    } catch (error) {
      console.error("Failed to remember the last organization:", error);
    }
  });

  return (
    <div className="flex flex-1 flex-col gap-6 p-4">
      <h1 className="text-2xl font-semibold tracking-tight">
        Welcome to {organization.name}
      </h1>
      <TaskStatusStats orgSlug={orgSlug} />
      <MyTasksList orgSlug={orgSlug} userId={session.userId} />
    </div>
  );
}
