import { afterEach, describe, expect, it, vi } from "vitest";
import { cn, requireEnv } from "./utils";

describe("cn", () => {
  it("joins plain string class names", () => {
    expect(cn("a", "b")).toBe("a b");
  });

  it("drops falsy values", () => {
    expect(cn("a", false, undefined, null, "b")).toBe("a b");
  });

  it("includes keys from an object whose value is truthy", () => {
    expect(cn({ a: true, b: false, c: true })).toBe("a c");
  });

  it("flattens arrays", () => {
    expect(cn(["a", "b"], "c")).toBe("a b c");
  });
});

describe("requireEnv", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns the value when the variable is set", () => {
    vi.stubEnv("TEST_REQUIRE_ENV", "some-value");
    expect(requireEnv("TEST_REQUIRE_ENV")).toBe("some-value");
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
  ])("throws, naming the variable, when it's %s", (_, value) => {
    vi.stubEnv("TEST_REQUIRE_ENV", value);
    expect(() => requireEnv("TEST_REQUIRE_ENV")).toThrow(
      "TEST_REQUIRE_ENV environment variable is not set",
    );
  });
});
