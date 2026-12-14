"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useText } from "./Language";

const CHECK_EVERY_MS = 15_000;

/** True while the person is typing in, or has unsaved text in, a form on the page. */
function isEditing() {
  const a = document.activeElement;
  if (a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement || a instanceof HTMLSelectElement) return true;
  if (a instanceof HTMLElement && a.isContentEditable) return true;
  if (document.querySelector("[data-dirty]")) return true; // e.g. unsaved plan edits
  // A changed menu (a task's state) counts too, so a refresh doesn't reset an unsent choice.
  // A menu with no default shows its first option, so compare against that.
  if (Array.from(document.querySelectorAll("select")).some((sel) => {
    const initial = Array.from(sel.options).find((o) => o.defaultSelected) ?? sel.options[0];
    return initial !== undefined && !initial.selected;
  })) return true;
  // A checkbox or radio button changes `checked`, not `value`. Its `value` is "on" while
  // `defaultValue` is "" when it has no value attribute, so comparing values would count every
  // checkbox on the page (the suggested-tasks form, a plan's task list) as an unsaved edit.
  return Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("textarea, input:not([type=hidden])"))
    .some((el) => el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")
      ? el.checked !== el.defaultChecked
      : el.value !== el.defaultValue);
}

/**
 * Keeps the project page current while it's open: checks for activity every
 * 15 seconds while the tab is visible and re-renders when something changed.
 * If the person is editing, it offers a button instead of re-rendering.
 */
export function LiveRefresh({ projectId, marker }: { projectId: string; marker: string }) {
  const t = useText();
  const router = useRouter();
  const [newer, setNewer] = useState<string | null>(null);

  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let stopped = false;
    let failures = 0;
    let retryAt = 0;
    let timer: number;
    let request: AbortController | undefined;

    function schedule(ms: number) {
      window.clearTimeout(timer);
      timer = window.setTimeout(check, ms);
    }

    async function check() {
      // A visibility change must not overlap another request or bypass a cooldown.
      if (stopped || document.hidden || request) return;
      if (Date.now() < retryAt) return schedule(retryAt - Date.now());
      request = new AbortController();
      const controller = request;
      const timeout = window.setTimeout(() => controller.abort(), CHECK_EVERY_MS);
      let retryAfter = 0;
      try {
        const res = await fetch(`/p/${projectId}/activity`, { cache: "no-store", signal: controller.signal });
        if (stopped) return;
        if ([401, 403, 404].includes(res.status)) {
          stopped = true;
          setUnavailable(true);
          return;
        }
        if (!res.ok) {
          const raw = res.headers.get("retry-after");
          if (raw) retryAfter = /^\d+$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw) - Date.now();
          throw new Error("Activity unavailable");
        }
        const { marker: latest } = (await res.json()) as { marker: string };
        failures = 0;
        retryAt = 0;
        if (stopped || latest === marker) return;
        if (isEditing()) setNewer(latest);
        else router.refresh();
      } catch {
        // Space retries out across tabs and respect a longer server-requested wait.
        failures = Math.min(4, failures + 1);
        const backoff = CHECK_EVERY_MS * 2 ** failures + Math.random() * 3000;
        retryAt = Date.now() + Math.min(2_147_483_647, Math.max(backoff, retryAfter || 0));
      } finally {
        window.clearTimeout(timeout);
        request = undefined;
        if (!stopped) schedule(Math.max(CHECK_EVERY_MS, retryAt - Date.now()));
      }
    }
    function onVisible() {
      if (document.hidden || stopped || request) return;
      void check();
    }
    setUnavailable(false);
    schedule(CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      request?.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [projectId, marker, router]);

  if (unavailable) return <p className="notice" role="status">
    {t("Live updates stopped. Keep a copy of any unsaved edits, then reload to check your access.",
      "实时更新已停止。请先复制未保存的内容，再刷新页面确认你是否仍有访问权限。")}
  </p>;

  if (!newer || newer === marker) return null;
  return (
    <div className="ok row spread" role="status">
      <span>{t("Something new was added to this project.", "项目有新内容。")}</span>
      <button type="button" className="secondary small" onClick={() => router.refresh()}>{t("Show it", "查看更新")}</button>
    </div>
  );
}
