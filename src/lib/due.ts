// Due dates are instants (timestamptz). People see and edit them in their own time zone; agents
// say which time zone they mean (free-play run 6 F3: a Friday 11:59 pm Pacific deadline showed as
// "due Nov 22", the UTC date, and saving from the page reset it to 23:59 UTC).

/** The cookie that tells the server which time zone to render due dates in (set by components/Due.tsx). */
export const TZ_COOKIE = "huddle_tz";

/** True for an IANA time zone ("America/Los_Angeles") or an offset ("-08:00") this runtime knows. */
export function isTimeZone(tz: string | null | undefined): tz is string {
  if (!tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Wall-clock parts of an instant in a time zone. */
function parts(at: Date, timeZone: string) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const p = Object.fromEntries(fmt.formatToParts(at).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
}

/** The instant a wall-clock time in a time zone names (the earlier one if a clock change repeats it). */
export function zonedTime(date: string, time: string, timeZone: string): Date {
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  const offsetAt = (ms: number) => {
    const p = parts(new Date(ms), timeZone);
    return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
  };
  let at = wall - offsetAt(wall);
  at = wall - offsetAt(at);
  return new Date(at);
}

/** "2026-11-21" and "18:00" for an instant in a time zone, for date and time fields. */
export function dueFields(at: Date | string | null, timeZone: string) {
  if (!at) return { date: "", time: "" };
  const p = parts(new Date(at), timeZone);
  const pad = (n: number) => String(n).padStart(2, "0");
  const endOfDay = p.h === 23 && p.mi === 59;
  return { date: `${p.y}-${pad(p.mo)}-${pad(p.d)}`, time: endOfDay ? "" : `${pad(p.h)}:${pad(p.mi)}` };
}

/**
 * How a due date reads: "Fri, Nov 21" when it's the end of that day where you are, otherwise
 * "Fri, Nov 21, 5:00 PM". withZone adds the year and the zone, for agents echoing it back.
 */
export function dueText(at: Date | string, timeZone: string, { withZone = false } = {}) {
  const d = new Date(at);
  const p = parts(d, timeZone);
  const endOfDay = p.h === 23 && p.mi === 59;
  const opts: Intl.DateTimeFormatOptions = { timeZone, weekday: "short", month: "short", day: "numeric" };
  if (withZone) Object.assign(opts, { year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  else if (!endOfDay) Object.assign(opts, { hour: "numeric", minute: "2-digit" });
  return new Intl.DateTimeFormat("en-US", opts).format(d) + (withZone && endOfDay ? " (end of that day)" : "");
}

const FULL = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const LOCAL = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?)?$/;

/**
 * An agent's due date: a full time with its offset ("2026-11-21T23:59:00-08:00"), or a date or a
 * date and time plus the time zone it's in ("2026-11-21" + "America/Los_Angeles": 11:59 pm there).
 * Throws a message the agent can act on when the zone is missing or the text isn't a date.
 */
export function parseAgentDue(due: string, timeZone?: string): { at: Date; zone: string } {
  const text = due.trim();
  const full = FULL.exec(text);
  if (full) {
    const at = new Date(text);
    if (Number.isNaN(at.getTime())) throw new Error(`"${due}" isn't a real date.`);
    const off = full[5] === "Z" ? "UTC" : full[5].replace(/^([+-]\d{2})(\d{2})$/, "$1:$2");
    return { at, zone: isTimeZone(timeZone) ? timeZone : off === "UTC" ? "UTC" : off };
  }
  const local = LOCAL.exec(text);
  if (!local) {
    throw new Error(`"${due}" isn't a date Huddle reads. Send YYYY-MM-DD with time_zone, or a full time with its offset, e.g. 2026-11-21T23:59:00-08:00.`);
  }
  if (!timeZone) {
    throw new Error("Say which time zone the deadline is in: add time_zone (e.g. \"America/Los_Angeles\", from the course " +
      "requirements or your person), or send the time with its offset, e.g. 2026-11-21T23:59:00-08:00. Ask your person if you don't know.");
  }
  if (!isTimeZone(timeZone)) throw new Error(`"${timeZone}" isn't a time zone Huddle knows; use a name like "America/Los_Angeles" or an offset like "-08:00".`);
  const at = zonedTime(local[1], local[2] ?? "23:59", timeZone);
  if (Number.isNaN(at.getTime())) throw new Error(`"${due}" isn't a real date.`);
  return { at, zone: timeZone };
}
