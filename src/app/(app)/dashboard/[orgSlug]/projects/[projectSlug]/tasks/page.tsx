import { verifySession } from "@/server/db/session";
import { getOrganizationMembers, requireMembership } from "@/server/db/organization";
import { getTasksForProject } from "@/server/db/task";
import { TasksContainer } from "@/components/tasks-container";
import { TASK_STATUS_OPTIONS, parseTaskFilterParam } from "@/lib/task";
import type { TaskStatus } from "@/generated/prisma/client";

const VALID_STATUSES = new Set<string>(TASK_STATUS_OPTIONS.map((option) => option.value));

export default async function ProjectTasksPage({
  params,
  searchParams,
}: PageProps<"/dashboard/[orgSlug]/projects/[projectSlug]/tasks">) {
  const session = await verifySession();
  const { orgSlug, projectSlug } = await params;
  const resolvedSearchParams = await searchParams;

  // Repeated from the project layout on purpose -- a page can render without
  // its layout, so it guards its own reads.
  await requireMembership(session.userId, orgSlug);

  // Query params are user input -- discard anything that isn't a real
  // TaskStatus rather than passing it straight to Prisma, since the status
  // column is a native Postgres enum and an unrecognized value would 500
  // the page instead of just being ignored.
  const appliedStatuses = parseTaskFilterParam(resolvedSearchParams.status).filter(
    (value): value is TaskStatus => VALID_STATUSES.has(value),
  );
  const appliedAssigneeIds = parseTaskFilterParam(resolvedSearchParams.assignee);

  // Neither read needs the other, so they run together instead of one after
  // the other -- each is a few round trips to the database. Both still wait
  // for requireMembership above, so nothing is read for a non-member.
  const [members, tasks] = await Promise.all([
    getOrganizationMembers(orgSlug),
    getTasksForProject(orgSlug, projectSlug, {
      statuses: appliedStatuses,
      assigneeIds: appliedAssigneeIds,
    }),
  ]);

  return (
    <TasksContainer
      orgSlug={orgSlug}
      projectSlug={projectSlug}
      members={members}
      tasks={tasks}
      appliedStatuses={appliedStatuses}
      appliedAssigneeIds={appliedAssigneeIds}
    />
  );
}