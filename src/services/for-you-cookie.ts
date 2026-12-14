/** The "last visit" cookie behind the project page's "For you" box (services/for-you.ts). No server imports: the page's browser code uses it too. */

/** A visit ends after this long without opening the project page. */
export const VISIT_GAP_MS = 30 * 60 * 1000;

/**
 * The cookie keeps two times in milliseconds: "end of the previous visit . last time the page was opened".
 * If that last opening was long enough ago, the visit it belonged to is over and changes count from then;
 * otherwise this is the same visit, and changes count from the previous one.
 */
export function lastVisitFrom(cookie: string | undefined, now = Date.now()): Date | null {
  const [prev, curr] = (cookie ?? "").split(".").map(Number);
  if (!curr || !Number.isFinite(curr) || curr > now) return null;
  if (now - curr > VISIT_GAP_MS) return new Date(curr);
  return prev && Number.isFinite(prev) && prev < curr ? new Date(prev) : null;
}

/** The cookie's next value, written by the page when it opens. */
export function nextSeenCookie(cookie: string | undefined, now = Date.now()): string {
  const [prev, curr] = (cookie ?? "").split(".").map(Number);
  if (!curr || !Number.isFinite(curr) || curr > now) return `0.${now}`;
  if (now - curr > VISIT_GAP_MS) return `${curr}.${now}`;
  return `${Number.isFinite(prev) ? prev : 0}.${now}`;
}

export const seenCookieName = (projectId: string) => `huddle_seen_${projectId}`;
