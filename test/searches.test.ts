import { describe, expect, it } from "vitest";
import { fallbackTitle, readTitle, titlePrompt } from "../src/server/searches";

describe("search titles", () => {
  it("falls back to the prompt's first words, capitalised", () => {
    expect(fallbackTitle("jumps that land nicely, with the spray")).toBe("Jumps that land nicely");
    expect(fallbackTitle("  salti puliti  ")).toBe("Salti puliti");
    expect(fallbackTitle("")).toBe("Best moments");
    expect(fallbackTitle("!!! ...")).toBe("Best moments");
  });

  it("keeps the model's title clean and short", () => {
    expect(readTitle({ title: '"Clean landings."' })).toBe("Clean landings");
    expect(readTitle({ title: "  Wipeouts   and  crashes " })).toBe("Wipeouts and crashes");
    expect(readTitle({ title: "x".repeat(80) })).toHaveLength(40);
    expect(readTitle({ title: "" })).toBeNull();
    expect(readTitle({ title: 3 })).toBeNull();
    expect(readTitle(null)).toBeNull();
  });

  it("tells the model the other searches' titles, and only when there are some", () => {
    const first = titlePrompt("jumps that land nicely", []);
    expect(first).not.toContain("other searches");
    const second = titlePrompt("jumps that go wrong", ["Clean landings"]);
    expect(second).toContain('"Clean landings"');
    expect(second).toContain("clearly different");
    expect(second).toContain("jumps that go wrong");
  });
});
