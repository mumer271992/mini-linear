import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { toast } from "sonner";
import type { ChatMessage } from "@/lib/assistant";
import { AssistantChatHistory } from "./assistant-chat-history";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

const message = (overrides: Partial<ChatMessage>): ChatMessage => ({
  id: "m1",
  query: "What's overdue?",
  status: "done",
  ...overrides,
});

describe("AssistantChatHistory", () => {
  it("renders the conversation as a log that announces new replies", () => {
    render(<AssistantChatHistory messages={[]} />);

    const log = screen.getByRole("log", { name: "Conversation" });
    expect(log).toHaveAttribute("aria-live", "polite");
  });

  it("renders each question with its answer, in order", () => {
    render(
      <AssistantChatHistory
        messages={[
          message({ id: "m1", query: "What's overdue?", response: "Launch is overdue." }),
          message({ id: "m2", query: "Who owns it?", response: "Sam owns it." }),
        ]}
      />,
    );

    const items = within(screen.getByRole("log")).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText("What's overdue?")).toBeInTheDocument();
    expect(within(items[0]).getByText("Launch is overdue.")).toBeInTheDocument();
    expect(within(items[1]).getByText("Who owns it?")).toBeInTheDocument();
    expect(within(items[1]).getByText("Sam owns it.")).toBeInTheDocument();
  });

  it("styles the question and the answer as different bubbles", () => {
    render(<AssistantChatHistory messages={[message({ response: "Launch is overdue." })]} />);

    expect(screen.getByText("What's overdue?")).toHaveClass("bg-foreground");
    expect(screen.getByText("Launch is overdue.")).toHaveClass("bg-zinc-100");
  });

  it("shows Stopped, and no answer or spinner, for a stopped question", () => {
    render(<AssistantChatHistory messages={[message({ status: "stopped", response: "stale" })]} />);

    expect(screen.getByText("Stopped")).toBeInTheDocument();
    expect(screen.queryByText("stale")).not.toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Loading" })).not.toBeInTheDocument();
  });

  it("shows Thinking… with a spinner while the answer is pending", () => {
    render(<AssistantChatHistory messages={[message({ status: "pending" })]} />);

    expect(screen.getByText("Thinking…")).toBeInTheDocument();
    expect(screen.getByRole("status", { name: "Loading" })).toBeInTheDocument();
  });

  it("shows the error in place of the answer", () => {
    render(
      <AssistantChatHistory
        messages={[message({ status: "error", error: "Please try again.", response: "stale" })]}
      />,
    );

    expect(screen.getByText("Please try again.")).toBeInTheDocument();
    expect(screen.queryByText("stale")).not.toBeInTheDocument();
    expect(screen.queryByText("Thinking…")).not.toBeInTheDocument();
  });

  it("keeps line breaks so bulleted answers stay on separate lines", () => {
    const response = "2 projects are overdue:\n- Launch\n- Billing";
    render(<AssistantChatHistory messages={[message({ response })]} />);

    const bubble = screen.getByText((_, element) => element?.textContent === response && element.tagName === "P");
    expect(bubble).toHaveClass("whitespace-pre-wrap");
  });

  it("scrolls to the newest message when it changes", () => {
    const { rerender } = render(<AssistantChatHistory messages={[message({ status: "pending" })]} />);
    const scroll = vi.mocked(Element.prototype.scrollIntoView);
    scroll.mockClear();

    rerender(<AssistantChatHistory messages={[message({ status: "done", response: "Done." })]} />);

    expect(scroll).toHaveBeenCalledTimes(1);
  });

  describe("copying a question", () => {
    const writeText = vi.fn();

    beforeEach(() => {
      writeText.mockReset().mockResolvedValue(undefined);
      vi.mocked(toast.error).mockReset();
      // jsdom has no clipboard.
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("copies that question's text, not the answer", async () => {
      render(
        <AssistantChatHistory
          messages={[
            message({ id: "m1", query: "What's overdue?", response: "Launch." }),
            message({ id: "m2", query: "Who owns it?", response: "Sam." }),
          ]}
        />,
      );

      const second = within(screen.getByRole("log")).getAllByRole("listitem")[1];
      fireEvent.click(within(second).getByRole("button", { name: "Copy question" }));

      expect(writeText).toHaveBeenCalledWith("Who owns it?");
      expect(await within(second).findByRole("button", { name: "Copied" })).toBeInTheDocument();
    });

    it("goes back to Copy after a moment", async () => {
      vi.useFakeTimers();
      render(<AssistantChatHistory messages={[message({ response: "Launch." })]} />);

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Copy question" }));
      });
      expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();

      act(() => vi.advanceTimersByTime(2000));
      expect(screen.getByRole("button", { name: "Copy question" })).toBeInTheDocument();
    });

    it("shows a toast when the clipboard refuses", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      writeText.mockRejectedValue(new Error("NotAllowedError"));
      render(<AssistantChatHistory messages={[message({ response: "Launch." })]} />);

      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Copy question" }));
      });

      expect(toast.error).toHaveBeenCalledWith("Couldn't copy to the clipboard.");
      expect(screen.queryByRole("button", { name: "Copied" })).not.toBeInTheDocument();
    });
  });
});
