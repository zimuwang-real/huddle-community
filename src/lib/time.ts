/** Relative time in the viewer's interface language. */
export function ago(d: Date | string | null, zh = false) {
  if (!d) return null;
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 90) return zh ? "刚刚" : "just now";
  const m = Math.round(s / 60);
  if (m < 90) return zh ? `${m} 分钟前` : `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return zh ? `${h} 小时前` : `${h} h ago`;
  const days = Math.round(h / 24);
  return zh ? `${days} 天前` : `${days} days ago`;
}
