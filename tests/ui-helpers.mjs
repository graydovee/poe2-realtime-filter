import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";

// 只编译界面用到的纯函数模块（不依赖 DOM），做法与 helpers.mjs 一致。
const require = createRequire(import.meta.url);
const output = mkdtempSync(path.join(tmpdir(), "poe2-ui-"));
execFileSync(
  process.execPath,
  [
    "node_modules/typescript/bin/tsc",
    "lib/announcements.ts",
    "lib/color.ts",
    "lib/effect-labels.ts",
    "lib/filter-highlight.ts",
    "lib/map-icon.ts",
    "lib/scheme-groups.ts",
    "lib/sound-library.ts",
    "--outDir", output,
    "--module", "commonjs",
    "--target", "es2021",
    "--esModuleInterop",
    "--resolveJsonModule",
    "--skipLibCheck",
  ],
  { stdio: "pipe" },
);

export const announcements = require(path.join(output, "lib/announcements.js"));
export const color = require(path.join(output, "lib/color.js"));
export const labels = require(path.join(output, "lib/effect-labels.js"));
export const highlight = require(path.join(output, "lib/filter-highlight.js"));
export const icons = require(path.join(output, "lib/map-icon.js"));
export const schemeGroups = require(path.join(output, "lib/scheme-groups.js"));
export const sound = require(path.join(output, "lib/sound-library.js"));
export const cleanup = () => rmSync(output, { recursive: true, force: true });
