import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));

// 解析器不依赖 React，打成独立包在没有 DOM 的环境里执行。
async function loadParser() {
  const { outputFiles: [bundle] } = await build({
    entryPoints: [path.join(root, "lib", "ai-markdown-parse.ts")],
    bundle: true,
    write: false,
    format: "iife",
    globalName: "aiMarkdown",
    target: "es2021",
  });
  return runInNewContext(bundle.text + "\naiMarkdown");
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
