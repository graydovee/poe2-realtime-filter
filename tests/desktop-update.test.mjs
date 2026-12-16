import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../", import.meta.url));
const { outputFiles: [bundle] } = await build({
  entryPoints: [path.join(root, "lib/desktop-update.ts")],
  bundle: true,
  write: false,
  format: "esm",
  target: "es2021",
});
const mod = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString("base64")}`);
const { shouldAutoPromptUpdate, parseUpdateNotes, formatUpdateBytes } = mod;

test("未水合、公告弹窗打开或开启自动更新时不自动弹出升级提示，关闭自动更新后弹出", () => {
  const available = { phase: "available", currentVersion: "0.7.1", version: "0.7.2" };
  assert.equal(
    shouldAutoPromptUpdate({ update: available, hydrated: false, announcementOpen: false, autoUpdate: false, ignoredVersion: null, snoozedVersion: null }),
    false,
  );
  assert.equal(
    shouldAutoPromptUpdate({ update: available, hydrated: true, announcementOpen: true, autoUpdate: false, ignoredVersion: null, snoozedVersion: null }),
    false,
  );
  assert.equal(
    shouldAutoPromptUpdate({ update: available, hydrated: true, announcementOpen: false, autoUpdate: true, ignoredVersion: null, snoozedVersion: null }),
    false,
  );
  assert.equal(
    shouldAutoPromptUpdate({ update: available, hydrated: true, announcementOpen: false, autoUpdate: false, ignoredVersion: null, snoozedVersion: null }),
    true,
  );
});

test("下次再说与忽略当前版本只抑制对应版本，发现更新版本后重新弹窗", () => {
  const v072 = { phase: "available", currentVersion: "0.7.1", version: "0.7.2" };
  const v073 = { phase: "available", currentVersion: "0.7.1", version: "0.7.3" };
  // 下次再说抑制当前会话同版本。
  assert.equal(
    shouldAutoPromptUpdate({ update: v072, hydrated: true, announcementOpen: false, autoUpdate: false, ignoredVersion: null, snoozedVersion: "0.7.2" }),
    false,
  );
  assert.equal(
    shouldAutoPromptUpdate({ update: v073, hydrated: true, announcementOpen: false, autoUpdate: false, ignoredVersion: null, snoozedVersion: "0.7.2" }),
    true,
  );
  // 忽略当前版本抑制该版本，更新版本仍会弹出。
  assert.equal(
    shouldAutoPromptUpdate({ update: v072, hydrated: true, announcementOpen: false, autoUpdate: false, ignoredVersion: "0.7.2", snoozedVersion: null }),
    false,
  );
  assert.equal(
    shouldAutoPromptUpdate({ update: v073, hydrated: true, announcementOpen: false, autoUpdate: false, ignoredVersion: "0.7.2", snoozedVersion: null }),
    true,
  );
  // 已是最新、检查中、下载中不自动弹窗。
  for (const phase of ["idle", "checking", "current", "downloading", "verifying", "installing", "error"]) {
    assert.equal(
      shouldAutoPromptUpdate({ update: { phase, version: "0.7.2" }, hydrated: true, announcementOpen: false, autoUpdate: false, ignoredVersion: null, snoozedVersion: null }),
      false,
      phase,
    );
  }
});

test("parseUpdateNotes 解析列表项并忽略空行，formatUpdateBytes 格式化字节数", () => {
  assert.deepEqual(
    parseUpdateNotes("- 修复传奇基底匹配\n* 新增运行时定期更新检查\n\n• 导出按赛季分组\n"),
    ["修复传奇基底匹配", "新增运行时定期更新检查", "导出按赛季分组"],
  );
  assert.deepEqual(parseUpdateNotes(""), []);
  assert.deepEqual(parseUpdateNotes(undefined), []);
  assert.equal(formatUpdateBytes(512), "1 KB");
  assert.equal(formatUpdateBytes(2048), "2 KB");
  assert.equal(formatUpdateBytes(12 * 1024 * 1024), "12.0 MB");
});
