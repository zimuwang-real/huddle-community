"use client";
import { useEffect } from "react";
import { nextSeenCookie, seenCookieName } from "@/services/for-you-cookie";

/**
 * Remembers, in this browser, when the person opened the project page, so the
 * next visit can say what changed since (services/for-you.ts).
 */
export function SeenMarker({ projectId }: { projectId: string }) {
  useEffect(() => {
    const name = seenCookieName(projectId);
    const current = document.cookie.split("; ").find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
    document.cookie = `${name}=${nextSeenCookie(current)}; path=/; max-age=${180 * 24 * 3600}; samesite=lax`;
  }, [projectId]);
  return null;
}
