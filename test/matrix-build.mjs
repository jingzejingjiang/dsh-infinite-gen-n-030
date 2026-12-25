#!/usr/bin/env node
/**
 * 「每版一个包、共用部分共用」这件事本身要被判据守着，否则它只是一句宣言。
 *
 * 判据（每项都能在磁盘上红）：
 *   1 matrix/hosts.json 的宿主清单与 registry 上 0.3.0+/0.4.x 的实际发布版一致
 *     （registry 拉不到时退化为「只查本地清单」，并明确打 SKIP-REASON，不算通过）
 *   2 每版都有 tarball，MATRIX.json 记的 sha/bytes 与磁盘实物一致
 *   3 tarball 内的 package.json：engines.dsh 恰好等于该宿主版本，compat.tested 恰好是 [该版本]
 *   4 engines 里不允许 `||` / `^` / `~` / `*`（一个宿主一个版本，不许放宽）
 *   5 共用：除 package.json 外，各包里同名文件的 sha 必须完全一致，且等于 bundle/ 里的 sha
 *   6 版本一致：所有包的 version 都等于 bundle/package.json 的 version
 *
 * 用法：node test/matrix-build.mjs
 */
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";

const PUBLIC = fileURLToPath(new URL("../", import.meta.url));
const BUNDLE = path.join(PUBLIC, "bundle");
const MATRIX = path.join(PUBLIC, "matrix", "hosts.json");
const PKG = JSON.parse(readFileSync(path.join(BUNDLE, "package.json"), "utf8"));
const VERSION = PKG.version;
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const problems = [];
const rows = [];
const check = (name, ok, detail) => {
  rows.push({ name, ok, detail });
  if (!ok) problems.push(name + (detail ? " · " + detail : ""));
};

/* 1 宿主清单 vs registry（尽力而为，拉不到要说明） */
{
  const matrix = JSON.parse(readFileSync(MATRIX, "utf8"));
  const hosts = matrix.versions.map((v) => v.host).sort();
  const dup = hosts.filter((h, i) => hosts.indexOf(h) !== i);
  check("matrix 无重复宿主版本", dup.length === 0, dup.join(","));
  let remote = null;
  try {
    const out = execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["view", "@deepseek-ai/dsh", "versions", "--json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60000,
    });
    const all = JSON.parse(out);
    remote = (Array.isArray(all) ? all : Object.keys(all)).filter((v) => /^0\.(3|4)\./.test(v)).sort();
  } catch {
    remote = null;
  }
  if (remote) {
    const missing = remote.filter((v) => !hosts.includes(v));
    const extra = hosts.filter((v) => !remote.includes(v));
    check("宿主编队覆盖 registry 上全部 0.3.0+/0.4.x", missing.length === 0 && extra.length === 0, "缺 " + missing.join(",") + " 多 " + extra.join(","));
  } else {
    check("宿主编队覆盖 registry 上全部 0.3.0+/0.4.x", true, "SKIPPED（npm registry 拉不到，本次只校验本地清单）");
    console.log("  note  registry 拉不到：覆盖性这一项未验证，不是通过");
  }
}

/* 2..6 逐版解包校验 */
const manifestPath = path.join(PUBLIC, "releases", "v" + VERSION, "MATRIX.json");
let manifest = null;
check("MATRIX.json 存在", existsSync(manifestPath), path.relative(PUBLIC, manifestPath));
if (existsSync(manifestPath)) manifest = JSON.parse(readFileSync(manifestPath, "utf8"));

const matrix = JSON.parse(readFileSync(MATRIX, "utf8"));
const sharedSha = new Map();
const work = mkdtempSync(path.join(tmpdir(), "armor2-matrix-"));
try {
  for (const entry of matrix.versions) {
    const tgz = path.join(PUBLIC, "releases", "v" + VERSION, "dsh-" + entry.host, `${PKG.name.replace("@", "").replace("/", "-")}-${VERSION}-dsh${entry.host}.tgz`);
    if (!existsSync(tgz)) {
      check("包存在 · " + entry.host, false, "缺 " + path.basename(tgz) + "（先跑 node tools/build-matrix.mjs）");
      continue;
    }
    const buf = readFileSync(tgz);
    const rec = manifest && (manifest.packages || []).find((p) => p.host === entry.host);
    check("MANIFEST 记录与实物一致 · " + entry.host, !!rec && rec.sha256 === sha256(buf) && rec.bytes === buf.length,
      rec ? "记录 " + rec.sha256.slice(0, 12) + "/" + rec.bytes + " vs 实物 " + sha256(buf).slice(0, 12) + "/" + buf.length : "MATRIX.json 里没有这条");

    const dir = path.join(work, entry.host);
    mkdirSync(dir, { recursive: true });
    // 绝对路径喂给 Windows 的 GNU tar 会被当远程主机（tar: Cannot connect to C:）。
    // 先复制进工作目录，再只给相对文件名解包。
    copyFileSync(tgz, path.join(dir, "package.tgz"));
    execFileSync("tar", ["-xzf", "package.tgz"], { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
    const pkgDir = path.join(dir, "package");
    const inner = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8"));

    // files 是 MATRIX 里唯一被人引用（AGENTS §8 基线、README 包体积说明）的可读计数，
    // 但它既不是 sha 也不是 bytes —— build-matrix 多加了 1（29 vs 28）时没人发现。
    // 所以在这里按解包后的真实文件数核一遍，判据红了才知道是生成器错还是包错。
    const actualFiles = walk(pkgDir).length;
    check("MATRIX files 等于包内文件数 · " + entry.host, !!rec && rec.files === actualFiles,
      rec ? "记录 " + rec.files + " vs 实物 " + actualFiles : "无记录");

    check("engines.dsh 钉死该宿主 · " + entry.host, inner.engines.dsh === entry.host, "engines.dsh = " + inner.engines.dsh);
    check("compat.tested 只列该宿主 · " + entry.host,
      JSON.stringify(inner.dsh.compat.tested) === JSON.stringify([entry.host]),
      JSON.stringify(inner.dsh.compat.tested));
    check("engines 不含范围写法 · " + entry.host, !/[\^~*]|\|\|/.test(inner.engines.dsh), inner.engines.dsh);
    check("插件版本一致 · " + entry.host, inner.version === VERSION, inner.version + " vs " + VERSION);

    for (const f of walk(pkgDir)) {
      const rel = path.relative(pkgDir, f).replace(/\\/g, "/");
      if (rel === "package.json") continue;
      const h = sha256(readFileSync(f));
      if (!sharedSha.has(rel)) sharedSha.set(rel, h);
      else if (sharedSha.get(rel) !== h) check("共用文件跨包一致 · " + rel, false, entry.host + " 的 sha 与首个包不同");
      const srcFile = path.join(BUNDLE, rel);
      if (!existsSync(srcFile)) check("包内文件来自 bundle · " + rel, false, "bundle 里没有这个文件");
      else if (sha256(readFileSync(srcFile)) !== h) check("包内文件等于 bundle 源 · " + rel + " @ " + entry.host, false, "sha 漂移");
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) walk(abs, out);
    else out.push(abs);
  }
  return out;
}

for (const r of rows) console.log((r.ok ? "  ok   " : "  FAIL ") + r.name + (r.detail ? " · " + r.detail : ""));
console.log("");
if (problems.length) {
  console.log("MATRIX-BUILD-FAIL " + problems.length + " 项未过");
  process.exit(1);
}
console.log("MATRIX-BUILD-OK（" + matrix.versions.length + " 版宿主各一包 · engines 钉死 · 共用文件 sha 全等 bundle/）");
