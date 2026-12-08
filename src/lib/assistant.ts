// Shared by the chatbox (textarea maxLength) and the /api/assistant route (the
// real check). Long enough for any real question, short enough to bound token
// cost and prompt-injection payloads. Not in lib/llm.ts, which is server-only.
export const MAX_QUESTION_LENGTH = 1000;

// One question and its answer. Kept in the client only -- chats aren't saved.
export interface ChatMessage {
  id: string;
  query: string;
  response?: string;
  error?: string;
  // stopped: the user clicked Stop before the answer arrived.
  status: "pending" | "done" | "error" | "stopped";
}
