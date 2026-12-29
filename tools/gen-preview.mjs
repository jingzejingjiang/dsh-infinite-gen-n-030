#!/usr/bin/env node
/**
 * 旧入口：预览图生成。
 *
 * 图现在由 `tools/build-docs-assets.mjs` 生成（含合法 XML 的保证与磁盘取值），
 * 这个文件只保留命令行兼容：`node tools/gen-preview.mjs [--check]` 等价于直接调新脚本。
 */
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const args = [join(here, "build-docs-assets.mjs"), ...process.argv.slice(2)];
execFileSync(process.execPath, args, { cwd: join(here, ".."), stdio: "inherit" });