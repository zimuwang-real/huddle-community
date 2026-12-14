"use client";
import { useText } from "@/components/Language";

/**
 * Shown the moment a link is clicked, while the next page loads. Without it
 * every page is dynamic, so a click showed nothing until the server finished
 * (Next prefetches this skeleton instead).
 */
export default function Loading() {
  const t = useText();
  return (
    <div className="page-loading" aria-busy="true" aria-label={t("Loading", "加载中")}>
      <div className="skeleton skeleton-title" />
      <div className="skeleton skeleton-line" />
      <div className="skeleton skeleton-panel" />
      <div className="skeleton skeleton-panel short" />
    </div>
  );
}
