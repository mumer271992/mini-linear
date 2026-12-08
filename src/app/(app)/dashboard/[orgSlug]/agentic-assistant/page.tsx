import { notFound } from "next/navigation";
import { verifySession } from "@/server/db/session";
import { hasPermission, requireMembership } from "@/server/db/organization";
import { AssistantChatbox } from "@/components/assistant-chatbox";

export default async function AgenticAssistant({ params }: PageProps<"/dashboard/[orgSlug]/agentic-assistant">) {
  const session = await verifySession();
  const { orgSlug } = await params;

  const membership = await requireMembership(session.userId, orgSlug);
  // 404 like the members page -- roles without assistant:use shouldn't learn
  // the page exists. /api/assistant enforces it again server-side.
  if (!hasPermission(membership, "assistant:use")) {
    notFound();
  }

  // No bottom padding here -- the chatbox pads its pinned input itself, so the
  // gap below it holds while the page scrolls.
  return (
    <div className="flex flex-1 flex-col px-8 pt-8">
      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col">
        <AssistantChatbox orgSlug={orgSlug} />
      </div>
    </div>
  )
}
