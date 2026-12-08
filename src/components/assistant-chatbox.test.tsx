import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AssistantChatbox } from "./assistant-chatbox";

const mockFetch = vi.fn();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// A fetch that stays in flight until the test resolves it, and rejects the
// way a real one does when its signal aborts.
function pendingFetch({ honourAbort = true } = {}) {
  let resolve!: (response: Response) => void;
  mockFetch.mockImplementationOnce(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((res, reject) => {
        resolve = res;
        if (honourAbort) {
          init.signal?.addEventListener("abort", () =>
            reject(new DOMException("The operation was aborted.", "AbortError")),
          );
        }
      }),
  );
  return {
    resolve: (response: Response) => resolve(response),
    signal: () => (mockFetch.mock.calls.at(-1)![1] as RequestInit).signal!,
  };
}

function setup() {
  const view = render(<AssistantChatbox orgSlug="acme" />);
  return {
    ...view,
    textbox: screen.getByLabelText("Ask the assistant"),
    send: () => screen.getByRole("button", { name: "Send" }),
  };
}

function ask(textbox: HTMLElement, question = "What's overdue?") {
  fireEvent.change(textbox, { target: { value: question } });
  fireEvent.keyDown(textbox, { key: "Enter" });
}

describe("AssistantChatbox", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    vi.stubGlobal("fetch", mockFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("disables Send until the query has non-whitespace text", () => {
    const { textbox, send } = setup();

    expect(send()).toBeDisabled();
    fireEvent.change(textbox, { target: { value: "   " } });
    expect(send()).toBeDisabled();
    fireEvent.change(textbox, { target: { value: "What's overdue?" } });
    expect(send()).toBeEnabled();
  });

  it("posts the question for this org on Enter, then clears the box", async () => {
    mockFetch.mockResolvedValue(json({ result: "Nothing." }));
    const { textbox } = setup();

    ask(textbox);

    expect(mockFetch).toHaveBeenCalledWith(
      "/api/assistant",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ orgSlug: "acme", question: "What's overdue?" }),
        signal: expect.any(AbortSignal),
      }),
    );
    await waitFor(() => expect(textbox).toHaveValue(""));
  });

  it("keeps the text on Shift+Enter so the user can add a new line", () => {
    const { textbox } = setup();

    fireEvent.change(textbox, { target: { value: "What's overdue?" } });
    fireEvent.keyDown(textbox, { key: "Enter", shiftKey: true });

    expect(mockFetch).not.toHaveBeenCalled();
    expect(textbox).toHaveValue("What's overdue?");
  });

  it("shows Thinking… and a Stop button in place of Send while in flight", async () => {
    const request = pendingFetch();
    const { textbox, send } = setup();

    fireEvent.change(textbox, { target: { value: "What's overdue?" } });
    fireEvent.click(send());

    const conversation = screen.getByRole("log", { name: "Conversation" });
    expect(conversation).toHaveTextContent("What's overdue?");
    expect(await screen.findByText("Thinking…")).toBeInTheDocument();
    expect(textbox).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Send" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop" })).toBeEnabled();
    // Enter can't send a second question while one is in flight.
    ask(textbox, "And next week?");
    expect(mockFetch).toHaveBeenCalledTimes(1);

    request.resolve(json({ result: "Nothing is overdue." }));
    expect(await screen.findByText("Nothing is overdue.")).toBeInTheDocument();
    expect(screen.queryByText("Thinking…")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Stop" })).not.toBeInTheDocument();
    expect(send()).toBeEnabled();
  });

  it("keeps earlier questions and answers as the conversation grows", async () => {
    mockFetch
      .mockResolvedValueOnce(json({ result: "Launch is overdue." }))
      .mockResolvedValueOnce(json({ result: "Sam owns it." }));
    const { textbox } = setup();

    ask(textbox, "What's overdue?");
    await screen.findByText("Launch is overdue.");
    ask(textbox, "Who owns it?");
    await screen.findByText("Sam owns it.");

    const items = within(screen.getByRole("log")).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent(/What's overdue\?.*Launch is overdue\./);
    expect(items[1]).toHaveTextContent(/Who owns it\?.*Sam owns it\./);
  });

  it("shows the route's error message in that question's reply, whatever the status", async () => {
    mockFetch.mockResolvedValue(json({ error: "I can only read data, not change it." }, 422));
    const { textbox } = setup();

    ask(textbox, "Delete all tasks");

    const item = (await screen.findByText("I can only read data, not change it.")).closest("li")!;
    expect(item).toHaveTextContent("Delete all tasks");
  });

  it.each([
    ["the request fails", () => mockFetch.mockRejectedValue(new TypeError("Failed to fetch"))],
    [
      "the response isn't JSON",
      () => mockFetch.mockResolvedValue(new Response("<html>Internal Server Error</html>", { status: 500 })),
    ],
  ])("shows a generic message when %s, and lets the user ask again", async (_, arrange) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    arrange();
    const { textbox, send } = setup();

    ask(textbox);

    expect(await screen.findByText("Something went wrong. Please try again.")).toBeInTheDocument();
    expect(console.error).toHaveBeenCalled();
    fireEvent.change(textbox, { target: { value: "What's overdue?" } });
    expect(send()).toBeEnabled();
  });

  describe("Stop", () => {
    it("cancels the request and marks the question as stopped", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const request = pendingFetch();
      const { textbox } = setup();

      ask(textbox);
      fireEvent.click(await screen.findByRole("button", { name: "Stop" }));

      expect(request.signal().aborted).toBe(true);
      const item = (await screen.findByText("Stopped")).closest("li")!;
      expect(item).toHaveTextContent("What's overdue?");
      expect(screen.queryByText("Thinking…")).not.toBeInTheDocument();
      // Stopping isn't a failure: no error reply, nothing logged.
      expect(screen.queryByText("Something went wrong. Please try again.")).not.toBeInTheDocument();
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it("lets the user ask again straight away", async () => {
      pendingFetch();
      mockFetch.mockResolvedValueOnce(json({ result: "Sam owns it." }));
      const { textbox } = setup();

      ask(textbox, "What's overdue?");
      fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
      ask(textbox, "Who owns it?");

      expect(await screen.findByText("Sam owns it.")).toBeInTheDocument();
      expect(screen.getByText("Stopped")).toBeInTheDocument();
    });

    it("ignores an answer that arrives just after Stop", async () => {
      // A response already on its way when Stop is clicked.
      const request = pendingFetch({ honourAbort: false });
      const { textbox } = setup();

      ask(textbox);
      fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
      request.resolve(json({ result: "Nothing is overdue." }));

      await screen.findByText("Stopped");
      await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
      expect(screen.queryByText("Nothing is overdue.")).not.toBeInTheDocument();
    });
  });

  it("cancels the request when the user leaves the page", async () => {
    const request = pendingFetch();
    const { textbox, unmount } = setup();

    ask(textbox);
    await screen.findByText("Thinking…");
    unmount();

    expect(request.signal().aborted).toBe(true);
  });

  it("follows a redirect from the session check, as a Server Action would", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    mockFetch.mockResolvedValue({ redirected: true, url: "http://localhost/login" } as Response);
    const { textbox } = setup();

    ask(textbox);

    await waitFor(() => expect(assign).toHaveBeenCalledWith("http://localhost/login"));
    expect(screen.queryByText("Something went wrong. Please try again.")).not.toBeInTheDocument();
  });
});
