"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  CheckIcon,
  ClipboardDocumentIcon,
  ExclamationTriangleIcon,
  SparklesIcon,
} from "@heroicons/react/20/solid";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip } from "@/components/ui/tooltip";
import type { ChatMessage } from "@/lib/assistant";
import { cn } from "@/lib/utils";

interface AssistantChatHistoryProps {
  messages: ChatMessage[];
}

// pre-wrap keeps the "- " bullet lines generateAnswer returns on their own
// lines; break-words stops a long unbroken string from widening the bubble.
const bubble = "max-w-[85%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap break-words";

export function AssistantChatHistory({ messages }: AssistantChatHistoryProps) {
  const endRef = useRef<HTMLDivElement>(null);
  const last = messages.at(-1);

  // Scroll when a question is sent and again when its answer arrives -- both
  // change the last message's id or status.
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [last?.id, last?.status]);

  return (
    <>
      {/* role="log" + aria-live: screen readers announce new answers without
          the user having to move focus. */}
      <ol role="log" aria-live="polite" aria-label="Conversation" className="flex flex-col gap-4">
        {messages.map((message) => (
          <li key={message.id} className="flex flex-col gap-4">
            <QueryBubble query={message.query} />
            <AssistantReply message={message} />
          </li>
        ))}
      </ol>
      <div ref={endRef} />
    </>
  );
}

// How long the check mark stays after a copy before the icon resets.
const COPIED_RESET_MS = 2000;

function QueryBubble({ query }: { query: string }) {
  const [copied, setCopied] = useState(false);
  const resetTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Don't let a pending reset fire after the message is gone.
  useEffect(() => () => clearTimeout(resetTimer.current), []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(query);
    } catch (error) {
      // Denied permission or a non-secure (http) origin.
      console.error(error);
      toast.error("Couldn't copy to the clipboard.");
      return;
    }
    setCopied(true);
    clearTimeout(resetTimer.current);
    resetTimer.current = setTimeout(() => setCopied(false), COPIED_RESET_MS);
  };

  const label = copied ? "Copied" : "Copy";

  return (
    <div className="group/query flex flex-col items-end gap-1">
      <p className={cn(bubble, "rounded-br-sm bg-foreground text-background")}>{query}</p>
      {/* Shown on hover of the question, on keyboard focus, while showing
          "Copied", and always on touch screens, which can't hover. */}
      <div
        className={cn(
          "opacity-0 transition-opacity group-hover/query:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100",
          copied && "opacity-100",
        )}
      >
        <Tooltip label={label} side="left">
          <button
            type="button"
            onClick={handleCopy}
            aria-label={copied ? "Copied" : "Copy question"}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-950 dark:hover:bg-zinc-800 dark:hover:text-zinc-50"
          >
            {copied ? <CheckIcon className="h-4 w-4" /> : <ClipboardDocumentIcon className="h-4 w-4" />}
          </button>
        </Tooltip>
      </div>
    </div>
  );
}

function AssistantReply({ message }: { message: ChatMessage }) {
  return (
    <div className="flex items-end gap-2">
      <span
        aria-hidden="true"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
      >
        <SparklesIcon className="h-4 w-4" />
      </span>
      {message.status === "pending" && (
        <p className={cn(bubble, "flex items-center gap-2 rounded-bl-sm bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400")}>
          <Spinner />
          Thinking…
        </p>
      )}
      {message.status === "done" && (
        <p className={cn(bubble, "rounded-bl-sm bg-zinc-100 text-zinc-950 dark:bg-zinc-800 dark:text-zinc-50")}>
          {message.response}
        </p>
      )}
      {message.status === "error" && (
        <p className={cn(bubble, "flex items-start gap-2 rounded-bl-sm bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-400")}>
          <ExclamationTriangleIcon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{message.error}</span>
        </p>
      )}
      {message.status === "stopped" && (
        <p className={cn(bubble, "rounded-bl-sm bg-zinc-100 text-zinc-500 italic dark:bg-zinc-800 dark:text-zinc-400")}>
          Stopped
        </p>
      )}
    </div>
  );
}
