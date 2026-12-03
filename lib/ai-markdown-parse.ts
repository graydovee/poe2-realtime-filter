/** 允许渲染为可点击链接的 PoE2 相关站点域名；其余链接只显示文字。 */
const SAFE_URL = /^https:\/\/(www\.pathofexile\.com|poe\.game\.qq\.com|www\.poe2wiki\.net|poe2db\.tw|poe\.ninja|poecurrency\.top)\/[^\s<>"']*$/i;

export type InlineNode =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong"; children: InlineNode[] }
  | { type: "link"; href: string; children: InlineNode[] };

export type Block =
  | { type: "paragraph"; children: InlineNode[] }
  | { type: "heading"; level: number; children: InlineNode[] }
  | { type: "list"; ordered: boolean; items: InlineNode[][] }
  | { type: "code"; lang: string; text: string }
  | { type: "blockquote"; children: InlineNode[] };

/** 把一段 Markdown 拆成结构化块，只支持助手回复会用到的语法，其余按普通文字处理。 */
export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const fence = /^```([\w+-]*)\s*$/.exec(line);
    if (fence) {
      const lang = fence[1];
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !/^```\s*$/.test(lines[index])) {
        body.push(lines[index]);
        index += 1;
      }
      index += 1;
      blocks.push({ type: "code", lang, text: body.join("\n") });
      continue;
    }
    if (!line.trim()) {
      index += 1;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length, children: parseInline(heading[2]) });
      index += 1;
      continue;
    }
    const bullet = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      const ordered = /\d/.test(bullet[1]);
      const items: InlineNode[][] = [];
      while (index < lines.length) {
        const next = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[index]);
        if (!next || /\d/.test(next[1]) !== ordered) break;
        items.push(parseInline(next[2]));
        index += 1;
      }
      blocks.push({ type: "list", ordered, items });
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      const parts: string[] = [];
      while (index < lines.length) {
        const next = /^>\s?(.*)$/.exec(lines[index]);
        if (!next) break;
        parts.push(next[1]);
        index += 1;
      }
      blocks.push({ type: "blockquote", children: parseInline(parts.join(" ")) });
      continue;
    }
    // 段落里的单换行是模型的有意分行，保留到渲染；行首的缩进不属于正文。
    const parts: string[] = [];
    while (index < lines.length && lines[index].trim() && !/^(#{1,6}\s|```|\s*([-*+]|\d+[.)])\s|>)/.test(lines[index])) {
      parts.push(lines[index].trim());
      index += 1;
    }
    blocks.push({ type: "paragraph", children: parseInline(parts.join("\n")) });
  }
  return blocks;
}

/** 行内语法：行内代码、加粗、链接。 */
export function parseInline(text: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let rest = text;
  let plain = "";
  const flush = () => {
    if (plain) {
      nodes.push({ type: "text", text: plain });
      plain = "";
    }
  };
  while (rest) {
    const code = /`([^`]+)`/.exec(rest);
    const strong = /\*\*([^*]+)\*\*/.exec(rest);
    // 链接地址里允许空格（如集市请求体里的物品名），到右括号为止，编码交给 safeHref。
    const link = /\[([^\]]+)\]\(([^)]+)\)/.exec(rest);
    const candidates = [code, strong, link].filter((match): match is RegExpExecArray => Boolean(match));
    if (!candidates.length) {
      plain += rest;
      break;
    }
    const first = candidates.reduce((a, b) => (a.index <= b.index ? a : b));
    plain += rest.slice(0, first.index);
    flush();
    if (first === code) {
      nodes.push({ type: "code", text: code![1] });
    } else if (first === strong) {
      nodes.push({ type: "strong", children: parseInline(strong![1]) });
    } else {
      nodes.push({ type: "link", href: safeHref(link![2]) ?? "", children: parseInline(link![1]) });
    }
    rest = rest.slice(first.index + first[0].length);
  }
  flush();
  return nodes;
}

/** 链接地址先按浏览器的规则编码（引号、空格、中文等），再判断域名是否放行；助手在地址里按原样写即可。 */
export const safeHref = (href: string) => {
  let normalized: string;
  try {
    normalized = new URL(href).href;
  } catch {
    return undefined;
  }
  return SAFE_URL.test(normalized) ? normalized : undefined;
};
