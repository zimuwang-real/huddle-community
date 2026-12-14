import ReactMarkdown, { type Components } from "react-markdown";
import type { ReactNode } from "react";
import remarkGfm from "remark-gfm";
import { embedFor, type Embed } from "@/lib/embeds";
import { getText } from "@/lib/language-server";

/**
 * Renders Markdown written by people or agents, with checklists and tables.
 * Raw HTML is never run: it shows as the text it is (only `<br>` makes a line
 * break), so nothing hides from people what agents read. HTML comments are
 * removed when text is saved (lib/markdown.ts).
 * With `embeds`, a Google Docs/Sheets/Slides/Drive or YouTube link on a line of its own shows as a preview.
 */
export function Md({ children, embeds = false }: { children: string; embeds?: boolean }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeLineBreaks]} components={embeds ? withEmbeds : undefined}>
      {children}
    </ReactMarkdown>
  );
}

type HastNode = { type: string; value?: string; tagName?: string; properties?: object; children?: HastNode[] };

/** Turns raw `<br>` tags (agents use them in table cells) into line breaks; react-markdown shows other raw HTML as text. */
function rehypeLineBreaks() {
  const walk = (node: HastNode) => node.children?.forEach((child, i, all) => {
    if (child.type === "raw" && /^<br\s*\/?>$/i.test(child.value?.trim() ?? "")) {
      all[i] = { type: "element", tagName: "br", properties: {}, children: [] };
    } else walk(child);
  });
  return walk;
}

const serviceNames: Record<string, string> = {
  "Google Docs": "Google 文档", "Google Sheets": "Google 表格",
  "Google Slides": "Google 幻灯片", "Google Drive": "Google 云端硬盘",
};

async function Preview({ embed, href, children }: { embed: Embed; href: string; children: ReactNode }) {
  const t = await getText();
  const label = t(embed.label, serviceNames[embed.label] ?? embed.label);
  return (
    <div className="embed">
      <div className="embed-head">
        <span>{children}</span>
        <a href={href} target="_blank" rel="noreferrer">{t(`Open in ${label}`, `在 ${label} 中打开`)} ↗</a>
      </div>
      <iframe src={embed.src} title={label} loading="lazy" className={embed.tall ? "tall" : undefined}
        allow="encrypted-media; fullscreen; picture-in-picture" referrerPolicy="strict-origin-when-cross-origin"
        sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation" />
    </div>
  );
}

const withEmbeds: Components = {
  p({ node, children, ...rest }) {
    const kids = (node?.children ?? []).filter((c) => !(c.type === "text" && !c.value.trim()));
    const only = kids.length === 1 && kids[0].type === "element" && kids[0].tagName === "a" ? kids[0] : null;
    const embed = only && typeof only.properties.href === "string" ? embedFor(only.properties.href) : null;
    if (!embed) return <p {...rest}>{children}</p>;
    return <Preview href={only!.properties.href as string} embed={embed}>{children}</Preview>;
  },
};
