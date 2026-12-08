"use client";

import {
  useEffect,
  useReducer,
  useRef,
  type ChangeEvent,
  type KeyboardEvent,
  type SubmitEvent,
} from "react";
import { ArrowUpIcon, StopIcon } from "@heroicons/react/20/solid";
import { Tooltip } from "@/components/ui/tooltip";
import { AssistantChatHistory } from "@/components/assistant-chat-history";
import { MAX_QUESTION_LENGTH, type ChatMessage } from "@/lib/assistant";
import { cn } from "@/lib/utils";

interface AssistantChatboxProps {
  orgSlug: string;
}

interface AssistantChatboxState {
  query: string;
  chatHistory: ChatMessage[];
}

// One variant per action, so TypeScript knows which fields each one carries.
type AssistantChatboxAction =
  | { type: "set_query"; query: string }
  | { type: "trigger_query"; id: string; query: string }
  | { type: "commit_response"; id: string; response?: string }
  | { type: "commit_error"; id: string; error: string }
  | { type: "stop"; id: string };

// Answers are matched to their question by id rather than "the last message",
// and each update returns new objects -- React only re-renders on a change of
// reference, so mutating a message in place would leave the UI stale. Only a
// pending message changes: an answer that lands just after Stop was clicked
// must not turn a stopped message back into an answered one.
function settleMessage(
  chatHistory: ChatMessage[],
  id: string,
  changes: Partial<ChatMessage>,
): ChatMessage[] {
  return chatHistory.map((message) =>
    message.id === id && message.status === "pending" ? { ...message, ...changes } : message,
  );
}

function reducer(state: AssistantChatboxState, action: AssistantChatboxAction): AssistantChatboxState {
  switch (action.type) {
    case "set_query":
      return { ...state, query: action.query };
    case "trigger_query":
      return {
        query: "",
        chatHistory: [...state.chatHistory, { id: action.id, query: action.query, status: "pending" }],
      };
    case "commit_response":
      return {
        ...state,
        chatHistory: settleMessage(state.chatHistory, action.id, {
          status: "done",
          response: action.response,
        }),
      };
    case "commit_error":
      return {
        ...state,
        chatHistory: settleMessage(state.chatHistory, action.id, {
          status: "error",
          error: action.error,
        }),
      };
    case "stop":
      return {
        ...state,
        chatHistory: settleMessage(state.chatHistory, action.id, { status: "stopped" }),
      };
  }
}

const roundButton =
  "inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-foreground text-background transition-colors hover:bg-[#383838] disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-[#ccc]";

const initialState: AssistantChatboxState = {
  query: "",
  chatHistory: [],
};

export function AssistantChatbox({ orgSlug }: AssistantChatboxProps) {
  const [state, dispatch] = useReducer(reducer, initialState);
  // The request in flight, so Stop and unmount can cancel it. A ref, not
  // state: changing it shouldn't re-render.
  const inFlight = useRef<{ id: string; controller: AbortController } | null>(null);
  // Derived rather than stored, so it can't drift out of sync with the list.
  const isProcessing = state.chatHistory.some((message) => message.status === "pending");
  const canSubmit = state.query.trim().length > 0 && !isProcessing;
  const hasMessages = state.chatHistory.length > 0;

  const handleSubmit = async (event?: SubmitEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (!canSubmit) return;

    // Captured before dispatch clears the textarea. The id is made here, not
    // in the reducer, because reducers must be pure.
    const id = crypto.randomUUID();
    const query = state.query;
    const controller = new AbortController();
    inFlight.current = { id, controller };
    dispatch({ type: "trigger_query", id, query });

    try {
      const response = await fetch("/api/assistant", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ orgSlug, question: query }),
        signal: controller.signal,
      });
      // verifySession redirected (expired session, unverified email) and
      // fetch followed it quietly. Go there for real, as a Server Action
      // would -- a full load, so no cached page from the old session stays.
      if (response.redirected) {
        window.location.assign(response.url);
        return;
      }
      // Errors come back as JSON too, whatever the status.
      const result: { result?: string; error?: string } = await response.json();
      if (result.error) {
        dispatch({ type: "commit_error", id, error: result.error });
      } else {
        dispatch({ type: "commit_response", id, response: result.result });
      }
    } catch (error) {
      // Stopped or left the page: Stop has already marked the message, and an
      // unmounted page has nothing to update.
      if (controller.signal.aborted) return;
      console.error(error);
      dispatch({ type: "commit_error", id, error: "Something went wrong. Please try again." });
    } finally {
      if (inFlight.current?.controller === controller) {
        inFlight.current = null;
      }
    }
  };

  const handleStop = () => {
    if (!inFlight.current) return;
    inFlight.current.controller.abort();
    dispatch({ type: "stop", id: inFlight.current.id });
  };

  // Leaving the page cancels the question too: the server stops at its next
  // step instead of spending tokens on an answer nobody will see.
  useEffect(() => () => inFlight.current?.controller.abort(), []);

  // Chat convention: Enter sends, Shift+Enter adds a new line.
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      handleSubmit();
    }
  };

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    dispatch({ type: "set_query", query: event.target.value });
  };

  return (
    // Before the first question the box sits centred; after it, the history
    // fills the page and the box stays pinned to the bottom.
    <div className={cn("flex flex-1 flex-col gap-6", !hasMessages && "justify-center")}>
      {hasMessages ? (
        <div className="flex-1">
          <AssistantChatHistory messages={state.chatHistory} />
        </div>
      ) : (
        <div className="text-center">
          <h1 className="text-2xl font-semibold tracking-tight">Ask the assistant</h1>
          <p className="mt-1 text-sm text-zinc-500">
            Questions about your organization&apos;s projects and tasks.
          </p>
        </div>
      )}
      {/* Opaque background so scrolled messages don't show through the pinned box. */}
      <div className={cn(hasMessages && "sticky bottom-0 bg-white pb-8 dark:bg-zinc-900")}>
        {/* The border lives on the form, not the textarea, so the button sits
            inside the box; focus-within keeps the focus ring on the whole box. */}
        <form
          onSubmit={handleSubmit}
          className="relative rounded-lg border border-black/[.08] bg-white focus-within:border-zinc-950 dark:border-white/[.145] dark:bg-zinc-900 dark:focus-within:border-zinc-50"
        >
          <label htmlFor="assistant-query" className="sr-only">
            Ask the assistant
          </label>
          <textarea
            id="assistant-query"
            value={state.query}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            // Shorter once chatting, to leave more room for the conversation.
            rows={hasMessages ? 2 : 4}
            maxLength={MAX_QUESTION_LENGTH}
            placeholder="Ask anything about your projects and tasks…"
            // pb-12 leaves room so text never runs under the send button.
            className="block w-full resize-none rounded-lg bg-transparent px-4 pt-3 pb-12 text-sm outline-none placeholder:text-zinc-500"
          />
          {/* While a question is in flight, Send becomes Stop -- enabled, unlike
              other pending buttons in the app, since stopping is its job. The
              spinner lives in the "Thinking…" reply instead. Keyed so React
              swaps the element rather than turning a submit button into a
              plain one in place. */}
          <div className="absolute right-3 bottom-3">
            {isProcessing ? (
              <Tooltip key="stop" label="Stop">
                <button
                  type="button"
                  onClick={handleStop}
                  aria-label="Stop"
                  className={roundButton}
                >
                  <StopIcon className="h-4 w-4" />
                </button>
              </Tooltip>
            ) : (
              <Tooltip key="send" label="Send">
                <button type="submit" disabled={!canSubmit} aria-label="Send" className={roundButton}>
                  <ArrowUpIcon className="h-4 w-4" />
                </button>
              </Tooltip>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
