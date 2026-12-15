// Small Markdown helpers shared by the server (on write) and the plan editor (in the browser).

/**
 * Removes HTML comments (`<!-- … -->`, and an unclosed `<!--` to the end) from
 * text people or agents write. The page never shows them, so text inside one
 * would reach agents without any person seeing it: a hiding place for
 * instructions aimed at agents. Comments inside code are removed too; that's
 * the price of not having to parse Markdown to be safe.
 */
export function stripHtmlComments(text: string): string {
  if (!text.includes("<!--")) return text;
  return text.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const TABLE_DELIMITER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** GFM tables in Markdown, counted by their `| --- | --- |` lines outside code blocks. */
export function countTables(md: string): number {
  let tables = 0;
  let fence: string | null = null;
  for (const line of md.split("\n")) {
    const f = line.match(FENCE);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (!fence && line.includes("|") && TABLE_DELIMITER.test(line)) tables++;
  }
  return tables;
}

/** The words of Markdown text, ignoring markup the editor may rewrite: list numbers, HTML tags, entities. */
function words(md: string): Map<string, number> {
  const text = stripHtmlComments(md)
    .replace(/<\/?[a-z][^>]*>/gi, " ")
    .replace(/&#?\w+;/g, " ")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, " ");
  const counts = new Map<string, number>();
  for (const w of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) counts.set(w, (counts.get(w) ?? 0) + 1);
  return counts;
}

/**
 * What `after` lost from `before`, in words a student understands, or null if
 * nothing was lost. Used by the plan editor: `before` is the plan as saved,
 * `after` is the editor's Markdown for it before anyone typed anything, so any
 * loss is the editor's, not the person's.
 */
export function describeLoss(before: string, after: string): string | null {
  const lost: string[] = [];
  const tables = countTables(before) - countTables(after);
  if (tables > 0) lost.push(tables === 1 ? "a table" : `${tables} tables`);
  const kept = words(after);
  const missing: string[] = [];
  for (const [w, n] of words(before)) if ((kept.get(w) ?? 0) < n) missing.push(w);
  if (missing.length > 0 && tables <= 0) {
    const sample = missing.slice(0, 5).map((w) => `“${w}”`).join(", ");
    lost.push(`some text (${sample}${missing.length > 5 ? ", …" : ""})`);
  }
  return lost.length ? lost.join(" and ") : null;
}
