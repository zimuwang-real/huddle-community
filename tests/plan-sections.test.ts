import { describe, expect, it } from "vitest";
import { planSections } from "@/lib/plan-sections";

describe("a plan split into sections for the page (free-play F12)", () => {
  it("uses the shallowest heading level and keeps deeper headings inside their section", () => {
    const { intro, sections } = planSections("Late-night buses memo\n\n## Question\nWhy?\n### Detail\nMore\n## Who does what\n- Ana: sources\n");
    expect(intro).toBe("Late-night buses memo");
    expect(sections).toEqual([
      { heading: "Question", body: "Why?\n### Detail\nMore" },
      { heading: "Who does what", body: "- Ana: sources" },
    ]);
  });

  it("ignores headings in code fences and plain text without headings", () => {
    expect(planSections("## A\n```\n## not a heading\n```\n## **B**").sections.map((s) => s.heading)).toEqual(["A", "B"]);
    expect(planSections("Just text")).toEqual({ intro: "Just text", sections: [] });
  });
});
