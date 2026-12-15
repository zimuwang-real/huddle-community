/**
 * Previews for links to files kept elsewhere. Big files stay in Google Drive
 * (or YouTube), and the plan shows them in a frame, so they look like part of
 * the page without Huddle storing them. Only these hosts are framed, and only
 * with an id taken from the link; anything else stays a plain link.
 */
export interface Embed { src: string; label: string; tall: boolean }

const GOOGLE: Record<string, { label: string; tall: boolean }> = {
  document: { label: "Google Docs", tall: true },
  spreadsheets: { label: "Google Sheets", tall: true },
  presentation: { label: "Google Slides", tall: false },
};

export function embedFor(href: string): Embed | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const host = url.hostname.replace(/^www\./, "");
  const id = (s: string | null | undefined) => (s && /^[\w-]{10,100}$/.test(s) ? s : null);

  if (host === "docs.google.com") {
    const [, kind, d, fileId] = url.pathname.split("/");
    const doc = GOOGLE[kind];
    if (doc && d === "d" && id(fileId)) return { src: `https://docs.google.com/${kind}/d/${fileId}/preview`, ...doc };
  }
  if (host === "drive.google.com") {
    const fileId = url.pathname.match(/^\/file\/d\/([^/]+)/)?.[1] ?? (url.pathname === "/open" ? url.searchParams.get("id") : null);
    if (id(fileId)) return { src: `https://drive.google.com/file/d/${fileId}/preview`, label: "Google Drive", tall: true };
  }
  const video = host === "youtu.be" ? url.pathname.slice(1)
    : host === "youtube.com" || host === "m.youtube.com"
      ? (url.pathname === "/watch" ? url.searchParams.get("v") : url.pathname.match(/^\/(?:shorts|embed)\/([^/]+)/)?.[1])
      : null;
  if (video && /^[\w-]{11}$/.test(video)) return { src: `https://www.youtube-nocookie.com/embed/${video}`, label: "YouTube", tall: false };
  return null;
}
