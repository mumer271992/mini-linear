import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { askAssistant } from "@/server/actions/assistant";
import { AssistantChatbox } from "./assistant-chatbox";

vi.mock("@/server/actions/assistant", () => ({ askAssistant: vi.fn() }));

const mockedAskAssistant = vi.mocked(askAssistant);

function setup() {
  render(<AssistantChatbox orgSlug="acme" />);
  return {
    textbox: screen.getByLabelText("Ask the assistant"),
    send: screen.getByRole("button", { name: "Send" }),
  };
}

describe("AssistantChatbox", () => {
  beforeEach(() => {
    mockedAskAssistant.mockReset();
  });

  it("disables Send until the query has non-whitespace text", () => {
    const { textbox, send } = setup();

    expect(send).toBeDisabled();
    fireEvent.change(textbox, { target: { value: "   " } });
    expect(send).toBeDisabled();
    fireEvent.change(textbox, { target: { value: "What's overdue?" } });
    expect(send).toBeEnabled();
  });

  it("sends the question for this org on Enter, then clears the box", async () => {
    mockedAskAssistant.mockResolvedValue({});
    const { textbox } = setup();

    fireEvent.change(textbox, { target: { value: "What's overdue?" } });
    fireEvent.keyDown(textbox, { key: "Enter" });

    expect(mockedAskAssistant).toHaveBeenCalledWith("acme", "What's overdue?");
    await waitFor(() => expect(textbox).toHaveValue(""));
  });

  it("keeps the text on Shift+Enter so the user can add a new line", () => {
    const { textbox } = setup();

    fireEvent.change(textbox, { target: { value: "What's overdue?" } });
    fireEvent.keyDown(textbox, { key: "Enter", shiftKey: true });

    expect(mockedAskAssistant).not.toHaveBeenCalled();
    expect(textbox).toHaveValue("What's overdue?");
  });

  it("moves the question into the conversation and shows Thinking… while in flight", async () => {
    let resolve!: (value: { result?: string }) => void;
    mockedAskAssistant.mockReturnValue(new Promise((r) => (resolve = r)));
    const { textbox, send } = setup();

    fireEvent.change(textbox, { target: { value: "What's overdue?" } });
    fireEvent.click(send);

    const conversation = screen.getByRole("log", { name: "Conversation" });
    expect(conversation).toHaveTextContent("What's overdue?");
    expect(await screen.findByText("Thinking…")).toBeInTheDocument();
    expect(textbox).toHaveValue("");
    // Still disabled once there's new text, until the answer arrives.
    fireEvent.change(textbox, { target: { value: "And next week?" } });
    expect(send).toBeDisabled();

    resolve({ result: "Nothing is overdue." });
    expect(await screen.findByText("Nothing is overdue.")).toBeInTheDocument();
    expect(screen.queryByText("Thinking…")).not.toBeInTheDocument();
    expect(send).toBeEnabled();
  });

  it("keeps earlier questions and answers as the conversation grows", async () => {
    mockedAskAssistant
      .mockResolvedValueOnce({ result: "Launch is overdue." })
      .mockResolvedValueOnce({ result: "Sam owns it." });
    const { textbox } = setup();

    fireEvent.change(textbox, { target: { value: "What's overdue?" } });
    fireEvent.keyDown(textbox, { key: "Enter" });
    await screen.findByText("Launch is overdue.");
    fireEvent.change(textbox, { target: { value: "Who owns it?" } });
    fireEvent.keyDown(textbox, { key: "Enter" });
    await screen.findByText("Sam owns it.");

    const items = within(screen.getByRole("log")).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent(/What's overdue\?.*Launch is overdue\./);
    expect(items[1]).toHaveTextContent(/Who owns it\?.*Sam owns it\./);
  });

  it("shows the action's error in that question's reply", async () => {
    mockedAskAssistant.mockResolvedValue({ error: "I can only read data, not change it." });
    const { textbox, send } = setup();

    fireEvent.change(textbox, { target: { value: "Delete all tasks" } });
    fireEvent.click(send);

    const item = (await screen.findByText("I can only read data, not change it.")).closest("li")!;
    expect(item).toHaveTextContent("Delete all tasks");
  });

  it("shows a generic message when the action throws, and lets the user ask again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockedAskAssistant.mockRejectedValue(new Error("db down"));
    const { textbox, send } = setup();

    fireEvent.change(textbox, { target: { value: "What's overdue?" } });
    fireEvent.click(send);

    expect(await screen.findByText("Something went wrong. Please try again.")).toBeInTheDocument();
    expect(screen.queryByText("db down")).not.toBeInTheDocument();
    fireEvent.change(textbox, { target: { value: "What's overdue?" } });
    expect(send).toBeEnabled();
  });
});
