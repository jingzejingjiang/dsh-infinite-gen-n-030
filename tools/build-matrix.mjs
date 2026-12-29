#!/usr/bin/env node
/**
 * 宿主矩阵盘点：把「支持哪些宿主」与「共用源指纹」写成一份 MATRIX.json。
 *
 * 3.24.0 起「每版宿主一个按版包」（engines.dsh 钉死单版本）已退役：
 *   - 交付只有两条包：releases/v<ver>/local-dsh-infinite-gen-n-<ver>.tgz（源声明宿主线范围）
 *     与 releases/v<ver>/armor2-<ver>-multi.tgz（范围 + variants/ 由安装器合并）。
 *   - 为什么能删：0.3.0-alpha.1 起到 0.5.0 之前，cordis 契约面实测同构（seams / host-compat 逐条对着宿主源码验），
 *     钉死单版本除了让「升宿主就得重装」之外没有换来任何东西 —— 反而让 `engines` 被一个版本号卡住。
 *   - 保留的是矩阵本身：哪个宿主试过、探针是 static 还是 run、cordis 是哪条范围。
 *
 * 输出（只写一份文件，不出包）：
 *   releases/v<插件版本>/MATRIX.json
 *
 * 用法：
 *   node tools/build-matrix.mjs            # 写 MATRIX.json（并清掉遗留的按版包目录）
 *   node tools/build-matrix.mjs --list     # 只打印矩阵
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

const PUBLIC = fileURLToPath(new URL("../", import.meta.url));
const BUNDLE = path.join(PUBLIC, "bundle");
const RELEASES = path.join(PUBLIC, "releases");
const MATRIX = path.join(PUBLIC, "matrix", "hosts.json");
const PKG = JSON.parse(readFileSync(path.join(BUNDLE, "package.json"), "utf8"));
const VERSION = PKG.version;
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

const argv = process.argv.slice(2);
const matrix = JSON.parse(readFileSync(MATRIX, "utf8"));

if (argv.includes("--list")) {
  console.log("宿主版本".padEnd(16) + "cordis".padEnd(22) + "线".padEnd(6) + "验证");
  for (const v of matrix.versions) console.log(v.host.padEnd(16) + v.cordis.padEnd(22) + v.line.padEnd(6) + v.verified);
  process.exit(0);
}

/** `files` 里的模式 → 匹配判定（精确文件 / 目录前缀 / 单层通配）。 */
function matcher(files) {
  const rules = files.map((entry) => {
    if (entry.includes("*")) {
      const re = new RegExp("^" + entry.split("*").map((s) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&")).join("[^/]*") + "$");
      return (rel) => re.test(rel);
    }
    return (rel) => rel === entry || rel.startsWith(entry.replace(/\/$/, "") + "/");
  });
  return (rel) => rules.some((r) => r(rel));
}

/** bundle/ 下按 `files` 递归收集（相对路径，统一 / 分隔）。 */
function collect(dir, base, keep, out = []) {
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    const rel = base ? base + "/" + name : name;
    if (statSync(abs).isDirectory()) collect(abs, rel, keep, out);
    else if (keep(rel)) out.push(rel);
  }
  return out;
}

const keep = matcher(PKG.files);
const files = collect(BUNDLE, "", keep).sort();
if (!files.includes("package.json")) files.push("package.json");

// 共用源指纹：每文件 sha，下游（判据、文档）拿它核「矩阵记的包内容 == bundle/ 实物」。
const sources = {};
for (const rel of files.sort()) sources[rel] = sha256(readFileSync(path.join(BUNDLE, rel)));

const outDir = path.join(RELEASES, "v" + VERSION);
mkdirSync(outDir, { recursive: true });

// 退役清理：老版本留下的按版包目录（dsh-<host>）必须消失，否则安装器与文档都会继续指向它。
const stale = existsSync(outDir) ? readdirSync(outDir).filter((n) => n.startsWith("dsh-") && statSync(path.join(outDir, n)).isDirectory()) : [];
for (const name of stale) rmSync(path.join(outDir, name), { recursive: true, force: true });
if (stale.length) console.log("已删按版包目录 " + stale.length + " 个：" + stale.join(", "));
// 老脚本还会在 _build/ 里留舞台目录
const stageRoot = path.join(PUBLIC, "_build");
if (existsSync(stageRoot)) {
  const stages = readdirSync(stageRoot).filter((n) => n.startsWith("dsh-"));
  for (const name of stages) rmSync(path.join(stageRoot, name), { recursive: true, force: true });
  if (stages.length) console.log("已清 _build 舞台 " + stages.length + " 个");
}

const doc = {
  plugin: PKG.name,
  version: VERSION,
  sharedRoot: "bundle",
  $note:
    "按版锁版包（releases/v<ver>/dsh-<host>/…tgz，engines 钉死单版本）自 3.24.0 起退役；" +
    "交付只有 local-dsh-infinite-gen-n-<ver>.tgz（源声明范围）与 armor2-<ver>-multi.tgz（范围 + variants）。" +
    "本文件是宿主矩阵与共用源指纹，供 test/matrix-build.mjs 与 docs-counts 对账。",
  engines: String((PKG.engines || {}).dsh || ""),
  tested: Array.isArray((PKG.dsh || {}).compat?.tested) ? PKG.dsh.compat.tested : [],
  fileCount: files.length,
  sources,
  hosts: matrix.versions.map((v) => ({
    host: v.host,
    cordis: v.cordis,
    line: v.line,
    verified: v.verified,
    patch: v.patch,
  })),
};

const manifestPath = path.join(outDir, "MATRIX.json");
writeFileSync(manifestPath, JSON.stringify(doc, null, 2) + "\n", "utf8");
console.log("");
console.log("MATRIX.json → " + path.relative(PUBLIC, manifestPath).replace(/\\/g, "/") + "（" + doc.hosts.length + " 版 · " + doc.fileCount + " 文件）");
console.log("engines " + doc.engines + " · tested " + doc.tested.length + " 条 · 按版锁版包已退役");
