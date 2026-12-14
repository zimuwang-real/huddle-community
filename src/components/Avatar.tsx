/** A stable color for a name, so each person keeps the same avatar color everywhere. */
export function hueFor(name: string) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

export function initials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  return (words.length === 1 ? words[0].slice(0, 2) : words[0][0] + words[words.length - 1][0]).toUpperCase();
}

/** A person's initials in a colored circle. */
export function Avatar({ name, size }: { name: string; size?: "sm" | "lg" }) {
  return (
    <span className={size ? `avatar ${size}` : "avatar"} style={{ "--hue": hueFor(name) } as React.CSSProperties} aria-hidden>
      {initials(name)}
    </span>
  );
}
