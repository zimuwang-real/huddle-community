"use client";
import { useEffect, useState } from "react";
import { dueFields, dueText, isTimeZone, TZ_COOKIE } from "@/lib/due";
import { useText } from "./Language";

function browserZone() {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isTimeZone(tz) ? tz : null;
  } catch {
    return null;
  }
}

/** Renders on the server in the remembered zone (or UTC), then in this browser's own zone (run 6 F3). */
function useZone(serverZone: string) {
  const [zone, setZone] = useState(serverZone);
  useEffect(() => {
    const tz = browserZone();
    if (!tz) return;
    setZone(tz);
    document.cookie = `${TZ_COOKIE}=${encodeURIComponent(tz)}; path=/; max-age=${365 * 24 * 3600}; samesite=lax`;
  }, []);
  return zone;
}

/** "due Fri, Nov 21" (end of day where you are) or "due Fri, Nov 21, 5:00 PM". */
export function DueBadge({ at, zone: serverZone }: { at: string; zone: string }) {
  const t = useText();
  const zone = useZone(serverZone);
  const date = new Date(at);
  const label = t.zh
    ? [date.toLocaleDateString("zh-CN", { timeZone: zone, month: "short", day: "numeric", weekday: "short" }),
      dueFields(at, zone).time, "截止"].filter(Boolean).join(" ")
    : `due ${dueText(at, zone)}`;
  return (
    <span className="task-due" title={date.toLocaleString(t("en-US", "zh-CN"), { timeZone: zone, timeZoneName: "long" })}>
      {label}{zone === "UTC" && serverZone === "UTC" ? " UTC" : ""}
    </span>
  );
}

/** Date and optional time fields in your own time zone; an empty time means the end of that day. */
export function DueFields({ id, at, zone: serverZone }: { id: string; at: string | null; zone: string }) {
  const t = useText();
  const zone = useZone(serverZone);
  const initial = dueFields(at, zone);
  return (
    <>
      <label htmlFor={`due-${id}`}>{t("Due", "截止日期")}</label>
      {/* Keyed by zone: the defaults change once the browser's own zone is known. */}
      <input key={`d-${zone}`} id={`due-${id}`} type="date" name="due" defaultValue={initial.date} />
      <input key={`t-${zone}`} type="time" name="due_time" defaultValue={initial.time} aria-label={t("Due time (optional)", "截止时间（选填）")}
        title={t("Leave empty for the end of that day (11:59 pm)", "留空则默认当天 23:59 截止")} />
      <input type="hidden" name="tz" value={zone} />
    </>
  );
}
