/** One line of a diff: kept, added in the newer text, or removed from the older. */
export interface DiffLine { kind: "same" | "add" | "del"; text: string }

/**
 * A line-by-line diff of two texts, like `git diff`: the longest run of lines
 * both share stays, everything else is added or removed. Plans are at most
 * 50,000 characters, so the plain table method is fast enough.
 */
export function lineDiff(older: string, newer: string): DiffLine[] {
  const lines = (text: string) => (text === "" ? [] : text.split("\n")); // an empty plan has no lines, not one blank one
  const a = lines(older);
  const b = lines(newer);
  // Lines shared at the start and end need no table.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);

  // lcs[i][j]: how many lines x[i..] and y[j..] share, in order.
  const lcs = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      lcs[i][j] = x[i] === y[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const middle: DiffLine[] = [];
  let i = 0, j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { middle.push({ kind: "same", text: x[i] }); i++; j++; }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) middle.push({ kind: "del", text: x[i++] });
    else middle.push({ kind: "add", text: y[j++] });
  }
  while (i < x.length) middle.push({ kind: "del", text: x[i++] });
  while (j < y.length) middle.push({ kind: "add", text: y[j++] });

  const same = (lines: string[]) => lines.map((text): DiffLine => ({ kind: "same", text }));
  return [...same(a.slice(0, start)), ...middle, ...same(a.slice(a.length - end))];
}

/** A diff's changes with a few unchanged lines around each; long unchanged stretches become one "skipped" marker. */
export function withContext(lines: DiffLine[], around = 2): (DiffLine | { kind: "skip"; count: number })[] {
  const keep = lines.map((l, i) => l.kind !== "same" ||
    lines.slice(Math.max(0, i - around), i + around + 1).some((n) => n.kind !== "same"));
  const out: (DiffLine | { kind: "skip"; count: number })[] = [];
  lines.forEach((l, i) => {
    if (keep[i]) out.push(l);
    else if (out.at(-1)?.kind === "skip") (out.at(-1) as { count: number }).count++;
    else out.push({ kind: "skip", count: 1 });
  });
  return out;
}
