#!/usr/bin/env node
/**
 * 按宿主版本分别出包：每版一个 tarball，源码只有一份。
 *
 * 为什么这么分（3.23.0 起）：
 *   一个 DSH 版本一个插件版本（AGENTS §2），但「一个版本」不等于「一个包」。
 *   cordis 契约面按 minor 分线：0.3.0-alpha.1(cordis ~4.2.0-alpha.4) / 0.3.0-rc.1..rc.2(~4.2.0)
 *   / 0.3.0-rc.3..rc.5(~4.2.1) / 0.4.0-alpha.1(~4.2.2-alpha.3)。四类线各自可能拒绝别的线。
 *   所以每个宿主版本出一个包，`engines.dsh` 精确钉死到那一版；共用部分不在包里复制逻辑，
 *   而是打包时从 `bundle/` 现拷 —— 改源码只改 bundle/，重跑本脚本即可全部重出。
 *
 * 输出：
 *   releases/v<插件版本>/
 *     MATRIX.json                                   ← 每版宿主：cordis / 线 / engines / tgz sha / 文件数
 *     dsh-<宿主版本>/local-dsh-infinite-gen-n-<插件版本>-dsh<宿主版本>.tgz
 *
 * 用法：
 *   node tools/build-matrix.mjs                 # 全部出包
 *   node tools/build-matrix.mjs --only=0.3.0-rc.5
 *   node tools/build-matrix.mjs --list
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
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
    const st = statSync(abs);
    if (st.isDirectory()) {
      // 目录整体可能被 files 命中（如 prompts/），也可能只命中里面的通配（locale/*.json）
      if (keep(rel + "/x") || keep(rel)) collect(abs, rel, keep, out);
      else collect(abs, rel, keep, out);
    } else if (keep(rel)) out.push(rel);
  }
  return out;
}

function stage(hostEntry, files) {
  const stageRoot = path.join(PUBLIC, "_build", "dsh-" + hostEntry.host);
  rmSync(stageRoot, { recursive: true, force: true });
  const pkgDir = path.join(stageRoot, "package");
  mkdirSync(pkgDir, { recursive: true });
  for (const rel of files) {
    const dest = path.join(pkgDir, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    cpSync(path.join(BUNDLE, rel), dest);
  }
  // 每版唯一差异：engines.dsh 钉死该宿主版本、compat.tested 只列它自己。
  const pkg = JSON.parse(readFileSync(path.join(BUNDLE, "package.json"), "utf8"));
  pkg.engines = { ...(pkg.engines || {}), dsh: hostEntry.host };
  pkg.dsh = {
    ...(pkg.dsh || {}),
    compat: { ...((pkg.dsh || {}).compat || {}), tested: [hostEntry.host] },
  };
  writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify(pkg, null, 2) + "\n", "utf8");
  return { stageRoot, pkgDir };
}

/**
 * 用 npm pack 出包（不用 tar、也不用 --pack-destination）。
 * 两个已在仓库里记过的坑，这里都绕开：
 *   ① Windows 的 GNU tar 把 `C:\…` 当远程主机 → `tar: Cannot connect to C: resolve failed`；
 *   ② `--pack-destination` 传含空格的绝对路径时，npm 会把它当相对路径拼到 cwd 后面 → ENOENT。
 * 所以：cwd 设为包目录、只给 `pack --json`、产物落在 cwd，再 rename 到目标文件名。
 */
/** npm 10 及以前 `pack --json` 返回数组；npm 12 起改成「以包名为键的对象」。两种都认，且容忍前后杂质输出。 */
function parsePackJson(out) {
  let parsed;
  try {
    parsed = JSON.parse(out);
  } catch {
    const arrStart = out.indexOf("[");
    const arrEnd = out.lastIndexOf("]");
    const objStart = out.indexOf("{");
    const objEnd = out.lastIndexOf("}");
    let slice = null;
    if (arrStart !== -1 && arrEnd > arrStart && (objStart === -1 || arrStart < objStart)) {
      slice = out.slice(arrStart, arrEnd + 1);
    } else if (objStart !== -1 && objEnd > objStart) {
      slice = out.slice(objStart, objEnd + 1);
    }
    if (!slice) {
      throw new Error("npm pack 输出无法解析：" + out.slice(0, 400));
    }
    try {
      parsed = JSON.parse(slice);
    } catch {
      throw new Error("npm pack JSON 片段无法解析：" + slice.slice(0, 400));
    }
  }
  const entry = Array.isArray(parsed)
    ? parsed[0]
    : (parsed && typeof parsed === "object" ? Object.values(parsed)[0] : null);
  if (!entry || typeof entry.filename !== "string" || !entry.filename) {
    throw new Error("npm pack JSON 缺少有效的 filename：" + out.slice(0, 400));
  }
  return entry;
}

function tar(pkgDir, outFile) {
  mkdirSync(path.dirname(outFile), { recursive: true });
  rmSync(outFile, { force: true });
  const out = execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["pack", "--json"], {
    cwd: pkgDir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
  });
  const info = parsePackJson(out);
  const produced = path.join(pkgDir, info.filename);
  renameSync(produced, outFile);
}
const argv = process.argv.slice(2);
const matrix = JSON.parse(readFileSync(MATRIX, "utf8"));

if (argv.includes("--list")) {
  console.log("宿主版本".padEnd(16) + "cordis".padEnd(22) + "线".padEnd(6) + "验证");
  for (const v of matrix.versions) console.log(v.host.padEnd(16) + v.cordis.padEnd(22) + v.line.padEnd(6) + v.verified);
  process.exit(0);
}

const only = (argv.find((a) => a.startsWith("--only=")) || "").slice("--only=".length);
const targets = only ? matrix.versions.filter((v) => v.host === only) : matrix.versions;
if (!targets.length) {
  console.error("矩阵里没有这个宿主版本：" + only);
  process.exit(2);
}

const keep = matcher(PKG.files);
const files = collect(BUNDLE, "", keep).sort();
if (!files.includes("package.json")) files.push("package.json");

const rows = [];
for (const entry of targets) {
  const { stageRoot, pkgDir } = stage(entry, files);
  const tgzName = `${PKG.name.replace("@", "").replace("/", "-")}-${VERSION}-dsh${entry.host}.tgz`;
  const outFile = path.join(RELEASES, "v" + VERSION, "dsh-" + entry.host, tgzName);
  tar(pkgDir, outFile);
  const buf = readFileSync(outFile);
  const packaged = JSON.parse(readFileSync(path.join(pkgDir, "package.json"), "utf8"));
  rows.push({
    host: entry.host,
    cordis: entry.cordis,
    line: entry.line,
    verified: entry.verified,
    patch: entry.patch,
    engines: packaged.engines.dsh,
    tested: packaged.dsh.compat.tested,
    tgz: path.relative(PUBLIC, outFile).replace(/\\/g, "/"),
    bytes: buf.length,
    sha256: sha256(buf),
    // 这里就是实际打进包的文件数：files 已在上面补过 package.json。
    // 原来写 files.length + 1 会让 MATRIX 记 29，而 tar 里只有 28，
    // 与同目录 MANIFEST.json 的 tarball.files(28) 自相矛盾。
    files: files.length,
  });
  console.log("ok  " + entry.host.padEnd(14) + " " + String(buf.length).padStart(7) + " B  " + sha256(buf).slice(0, 12) + "…");
}

const manifestPath = path.join(RELEASES, "v" + VERSION, "MATRIX.json");
let manifest = { plugin: PKG.name, version: VERSION, sharedRoot: "bundle", packages: [] };
if (existsSync(manifestPath)) {
  try {
    const prev = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (prev.version === VERSION && Array.isArray(prev.packages)) manifest.packages = prev.packages;
  } catch {
    /* 坏文件就重写 */
  }
}
const replaced = new Map(rows.map((r) => [r.host, r]));
// 全量重出（没给 --only）要把「矩阵里已经没有的宿主」与「tarball 已不在盘上」的行剪掉。
// 只覆盖不剪枝的后果：删掉一个宿主后 MATRIX.json 仍报旧版数、tgz 指向不存在的文件，
// 而下游按 MATRIX 出文档与 SHA256SUMS —— 错的是实物，账却一直是绿的。
// --only 时保留其余行：那是增量重出一版，不是重定义矩阵。
const hostSet = new Set(matrix.versions.map((v) => v.host));
const dropped = [];
const kept = manifest.packages.filter((p) => {
  // 这次重出的行下面会整批追加，旧的同宿主行必须丢掉，否则会写出两行。
  if (replaced.has(p.host)) return false;
  if (only) return true;
  const alive = hostSet.has(p.host) && existsSync(path.join(PUBLIC, String(p.tgz || "")));
  if (!alive) dropped.push(p.host + (hostSet.has(p.host) ? "（缺 tarball）" : "（已不在 hosts.json）"));
  return alive;
});
if (dropped.length) console.log("MATRIX.json 剪掉陈旧行：" + dropped.join(", "));
manifest.packages = [...kept, ...rows].sort((a, b) => a.host.localeCompare(b.host, "en"));
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
console.log("");
console.log("MATRIX.json → " + path.relative(PUBLIC, manifestPath).replace(/\\/g, "/") + "（" + manifest.packages.length + " 版）");
console.log("共用源 " + files.length + " 文件 / 来自 bundle/；每包只改 engines.dsh 与 compat.tested");
