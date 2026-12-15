// The line diff behind the plan history page.
import { describe, expect, it } from "vitest";
import { lineDiff, withContext } from "@/lib/diff";

describe("line diff", () => {
  it("keeps shared lines and marks what was added and removed", () => {
    expect(lineDiff("a\nb\nc", "a\nB\nc\nd")).toEqual([
      { kind: "same", text: "a" }, { kind: "del", text: "b" }, { kind: "add", text: "B" },
      { kind: "same", text: "c" }, { kind: "add", text: "d" },
    ]);
  });

  it("treats a first version as all added, and equal texts as unchanged", () => {
    expect(lineDiff("", "x\ny")).toEqual([{ kind: "add", text: "x" }, { kind: "add", text: "y" }]);
    expect(lineDiff("x", "")).toEqual([{ kind: "del", text: "x" }]);
    expect(lineDiff("same\ntext", "same\ntext").every((l) => l.kind === "same")).toBe(true);
  });

  it("is fast enough for the longest plans", () => {
    const old = Array.from({ length: 1500 }, (_, i) => `line ${i}`).join("\n");
    const changed = old.replace("line 700", "line seven hundred");
    const started = performance.now();
    const d = lineDiff(old, changed);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(d.filter((l) => l.kind !== "same")).toEqual([{ kind: "del", text: "line 700" }, { kind: "add", text: "line seven hundred" }]);
  });

  it("folds long unchanged stretches, keeping two lines around each change", () => {
    const old = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n");
    const out = withContext(lineDiff(old, old.replace("l10", "L10")));
    expect(out.map((l) => l.kind)).toEqual(["skip", "same", "same", "del", "add", "same", "same", "skip"]);
    expect(out[0]).toEqual({ kind: "skip", count: 8 });
  });
});
