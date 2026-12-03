import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));

// 解析器不依赖 React，打成独立包在没有 DOM 的环境里执行；链接地址的编码用到 URL。
async function loadParser() {
  const { outputFiles: [bundle] } = await build({
    entryPoints: [path.join(root, "lib", "ai-markdown-parse.ts")],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "aiMarkdown",
    target: "es2021",
  });
  return runInNewContext(bundle.text + "\naiMarkdown", { URL });
}

const md = await loadParser();
const plain = (value) => JSON.parse(JSON.stringify(value));

test("parseMarkdown 识别代码块、标题、列表与段落", () => {
  const blocks = plain(md.parseMarkdown("## 标题\n\n正文 **加粗** 和 `code`。\n\n- 一\n- 二\n\n1. 甲\n2. 乙\n\n```regex\n\"a\" \"b\"\n```"));
  assert.deepEqual(blocks.map((b) => b.type), ["heading", "paragraph", "list", "list", "code"]);
  assert.equal(blocks[0].level, 2);
  assert.equal(blocks[1].children[1].type, "strong");
  assert.equal(blocks[1].children[3].type, "code");
  assert.equal(blocks[2].ordered, false);
  assert.equal(blocks[3].ordered, true);
  assert.equal(blocks[4].lang, "regex");
  assert.equal(blocks[4].text, '"a" "b"');
});

test("parseMarkdown 在段落里保留单换行，行首缩进不属于正文", () => {
  const blocks = plain(md.parseMarkdown("查询条件：蓝玉戒指 · 即时买断\n  价格区间：3–6 神圣石\n\n- 3 神圣石 · 甲\n- 4 神圣石 · 乙"));
  assert.deepEqual(blocks.map((b) => b.type), ["paragraph", "list"]);
  assert.equal(blocks[0].children[0].text, "查询条件：蓝玉戒指 · 即时买断\n价格区间：3–6 神圣石");
  assert.deepEqual(blocks[1].items.map((item) => item[0].text), ["3 神圣石 · 甲", "4 神圣石 · 乙"]);
});

test("parseInline 只放行集市域名的链接，其余链接仅保留文字", () => {
  const nodes = plain(
    md.parseInline("看 [集市](https://www.pathofexile.com/trade2/search/poe2/Standard?q=1) 和 [坏链接](javascript:alert(1)) 与 [外站](https://evil.example)"),
  );
  const links = nodes.filter((n) => n.type === "link");
  assert.equal(links.length, 3);
  assert.equal(links[0].href, "https://www.pathofexile.com/trade2/search/poe2/Standard?q=1");
  assert.equal(links[1].href, "");
  assert.equal(links[2].href, "");
  assert.equal(md.safeHref("https://poe.game.qq.com/trade2/x"), "https://poe.game.qq.com/trade2/x");
  assert.equal(md.safeHref("http://www.pathofexile.com/trade2"), undefined);
});

test("链接地址按浏览器的规则编码后放行：集市链接里的请求体、赛季里的空格和中文由界面编码", () => {
  const raw = 'https://poe.game.qq.com/trade2/search/poe2/奥杜尔秘符?q={"query":{"name":"妄想症"}}';
  const encoded = md.safeHref(raw);
  assert.ok(encoded.startsWith("https://poe.game.qq.com/trade2/search/poe2/%E5%A5%A5%E6%9D%9C%E5%B0%94%E7%A7%98%E7%AC%A6?q="));
  assert.equal(decodeURIComponent(encoded.slice(encoded.indexOf("q=") + 2)), '{"query":{"name":"妄想症"}}');
  assert.ok(!encoded.includes('"'));

  const nodes = plain(md.parseInline("结果在 [集市 · 国际服 · Forbidden Rites](https://www.pathofexile.com/trade2/search/poe2/Forbidden Rites?q={\"sort\":{\"price\":\"asc\"},\"query\":{\"type\":\"Alchemist's Boon\"}}) 里"));
  assert.equal(nodes[1].type, "link");
  assert.equal(
    nodes[1].href,
    "https://www.pathofexile.com/trade2/search/poe2/Forbidden%20Rites?q={%22sort%22:{%22price%22:%22asc%22},%22query%22:{%22type%22:%22Alchemist%27s%20Boon%22}}",
  );

  assert.equal(md.safeHref("javascript:alert(1)"), undefined);
  assert.equal(md.safeHref("https://evil.example/?q={\"a\":1}"), undefined);
  assert.equal(md.safeHref("not a url"), undefined);
});
