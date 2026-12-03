import { AssistantChatbox } from "@/components/assistant-chatbox";

export default async function AgenticAssistant({ params }: PageProps<"/dashboard/[orgSlug]/agentic-assistant">) {
  const { orgSlug } = await params;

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
