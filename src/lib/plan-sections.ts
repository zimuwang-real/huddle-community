/**
 * Splits a plan into the text before its first heading and one section per top-level
 * heading (the shallowest level used, # or ##), so the page can show headings first.
 * Headings inside code fences don't count. Added after simulated students said the
 * project page was too long to find the status (free-play F12, Nov 15).
 */
export function planSections(body: string): { intro: string; sections: { heading: string; body: string }[] } {
  const lines = body.split("\n");
  let fence = false;
  const headingAt: { i: number; level: number; text: string }[] = [];
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const m = !fence && /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) headingAt.push({ i, level: m[1].length, text: m[2] });
  });
  if (!headingAt.length) return { intro: body, sections: [] };
  const top = Math.min(...headingAt.map((h) => h.level));
  const tops = headingAt.filter((h) => h.level === top);
  return {
    intro: lines.slice(0, tops[0].i).join("\n").trim(),
    sections: tops.map((h, k) => ({
      heading: h.text.replace(/[*_`]/g, ""),
      body: lines.slice(h.i + 1, k + 1 < tops.length ? tops[k + 1].i : lines.length).join("\n").trim(),
    })),
  };
}
