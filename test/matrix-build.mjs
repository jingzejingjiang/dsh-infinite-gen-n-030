#!/usr/bin/env node
/**
 * 宿主矩阵与交付包的账要被判据守着，否则它只是一句宣言。
 *
 * 判据（每项都能在磁盘上红）：
 *   1 matrix/hosts.json 的宿主清单与 registry 上 0.3.0+/0.4.x 的实际发布版一致
 *     （registry 拉不到时退化为「只查本地清单」，明确打「未验证」，不算通过）
 *   2 releases/v<ver>/MATRIX.json 存在，hosts 集合与 hosts.json 逐项一致（host/cordis/line/verified）
 *   3 MATRIX.engines 等于 bundle/package.json 的源声明；tested 与源声明一致且非空
 *   4 MATRIX.fileCount == sources 条数 == 按 files 实际收集到的 bundle 文件数；每个 source 的 sha 等于 bundle 实物
 *   5 「每版锁版包」必须真的退役：releases/v<ver>/ 下不许再出现 dsh-* 目录
 *   6 多版本单包：engines 范围覆盖全部变体，变体集合 == matrix/hosts.json
 *   7 engines-all 的探测版本覆盖矩阵全部宿主
 *
 * 用法：node test/matrix-build.mjs
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import path from "node:path";

const PUBLIC = fileURLToPath(new URL("../", import.meta.url));
const BUNDLE = path.join(PUBLIC, "bundle");
const MATRIX = path.join(PUBLIC, "matrix", "hosts.json");
const PKG = JSON.parse(readFileSync(path.join(BUNDLE, "package.json"), "utf8"));
const VERSION = PKG.version;
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const problems = [];
/** semver 排序：数字逐段比，预发布低于同号正式版。只用于 0.3/0.4 这类小集合。 */
function compareVersions(a, b) {
  const cut = (v) => {
    const [core, pre] = String(v).split("-");
    return { nums: core.split(".").map(Number), pre: pre || "" };
  };
  const A = cut(a);
  const B = cut(b);
  for (let i = 0; i < 3; i += 1) {
    if ((A.nums[i] || 0) !== (B.nums[i] || 0)) return (A.nums[i] || 0) - (B.nums[i] || 0);
  }
  if (A.pre === B.pre) return 0;
  if (!A.pre) return 1;
  if (!B.pre) return -1;
  return A.pre < B.pre ? -1 : 1;
}
const rows = [];
// ok === null 表示「这次没验证」（例如拉不到 registry）：单独记一行，不算通过。
const check = (name, ok, detail) => {
  rows.push({ name, ok, detail });
  if (ok === false) problems.push(name + (detail ? " · " + detail : ""));
};

const matrix = JSON.parse(readFileSync(MATRIX, "utf8"));
const matrixHosts = matrix.versions.map((v) => v.host).sort();

/* 1 宿主清单 vs registry（尽力而为，拉不到要说明） */
{
  const dup = matrixHosts.filter((h, i) => matrixHosts.indexOf(h) !== i);
  check("matrix 无重复宿主版本", dup.length === 0, dup.join(","));
  let remote = null;
  let whyRemote = "";
  const REGISTRY = (process.env.ARMOR2_REGISTRY || "https://registry.npmmirror.com").replace(/\/+$/, "");
  try {
    const res = await fetch(REGISTRY + "/@deepseek-ai%2Fdsh", { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const doc = await res.json();
    const all = doc && doc.versions ? Object.keys(doc.versions) : [];
    remote = all.filter((v) => /^0\.(3|4)\./.test(v)).sort(compareVersions);
  } catch (error) {
    remote = null;
    whyRemote = String((error && error.message) || error);
  }
  if (remote) {
    const missing = remote.filter((v) => !matrixHosts.includes(v));
    const extra = matrixHosts.filter((v) => !remote.includes(v));
    check("宿主编队覆盖 registry 上全部 0.3.0+/0.4.x", missing.length === 0 && extra.length === 0, "缺 " + missing.join(",") + " 多 " + extra.join(","));
  } else {
    check("宿主编队覆盖 registry 上全部 0.3.0+/0.4.x", null, "未验证（" + REGISTRY + " 拉不到：" + whyRemote + "）");
  }
}

/* 2..4 MATRIX.json 与实物 */
const manifestPath = path.join(PUBLIC, "releases", "v" + VERSION, "MATRIX.json");
check("MATRIX.json 存在", existsSync(manifestPath), path.relative(PUBLIC, manifestPath));
const doc = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : null;

if (doc) {
  const docHosts = Array.isArray(doc.hosts) ? doc.hosts : [];
  check("MATRIX 宿主数 == hosts.json", docHosts.length === matrix.versions.length, docHosts.length + " vs " + matrix.versions.length);
  const drift = matrix.versions.filter((v) => {
    const got = docHosts.find((h) => h.host === v.host);
    return !got || got.cordis !== v.cordis || got.line !== v.line || got.verified !== v.verified;
  });
  check("MATRIX 每行与 hosts.json 逐项一致", drift.length === 0, drift.map((v) => v.host).join(",") || "共 " + docHosts.length + " 行");

  const srcEngines = String((PKG.engines || {}).dsh || "");
  check("MATRIX.engines == 源声明", String(doc.engines || "") === srcEngines, doc.engines + " vs " + srcEngines);
  const srcTested = Array.isArray((PKG.dsh || {}).compat?.tested) ? PGKTested(PKG) : [];
  check("MATRIX.tested == 源声明且非空", Array.isArray(doc.tested) && doc.tested.length > 0 && JSON.stringify(doc.tested) === JSON.stringify(srcTested), (doc.tested || []).length + " 条");

  // 共用源指纹：sources 的键集与 bundle 实物（按 files 收集）必须一一对应，sha 逐项相等。
  const sources = doc.sources && typeof doc.sources === "object" ? doc.sources : {};
  const rels = Object.keys(sources).sort();
  const bad = [];
  for (const rel of rels) {
    const abs = path.join(BUNDLE, rel.replace(/\//g, path.sep));
    if (!existsSync(abs)) { bad.push(rel + "(缺文件)"); continue; }
    if (sha256(readFileSync(abs)) !== sources[rel]) bad.push(rel + "(sha漂移)");
  }
  check("MATRIX.sources 逐项等于 bundle 实物", bad.length === 0 && rels.length > 0, bad.slice(0, 6).join(", ") || rels.length + " 文件");
  check("MATRIX.fileCount == sources 条数", doc.fileCount === rels.length, doc.fileCount + " vs " + rels.length);

  // 收集到的文件必须覆盖 files 里的每一条通配（防止 files 改了而 MATRIX 没重出）
  const missingFromSources = [];
  for (const entry of Array.isArray(PKG.files) ? PKG.files : []) {
    if (entry.includes("*")) {
      const head = entry.split("*")[0].replace(/\/$/, "");
      if (!rels.some((r) => r.startsWith(head + "/"))) missingFromSources.push(entry);
    } else if (!rels.includes(entry) && !rels.some((r) => r.startsWith(entry.replace(/\/$/, "") + "/"))) {
      missingFromSources.push(entry);
    }
  }
  check("MATRIX.sources 覆盖 files 的每一条", missingFromSources.length === 0, missingFromSources.join(", "));
}

/* 5 每版锁版包必须真的退役 */
{
  const rel = path.join(PUBLIC, "releases", "v" + VERSION);
  const dirs = existsSync(rel) ? readdirSync(rel).filter((n) => n.startsWith("dsh-") && statSync(path.join(rel, n)).isDirectory()) : [];
  check(
    "按版锁版包已退役（releases 下无 dsh-* 目录）",
    dirs.length === 0,
    dirs.length ? "仍有 " + dirs.join(", ") + "（跑 node tools/build-matrix.mjs 清理）" : "无残留",
  );
  const tgz = existsSync(rel) ? readdirSync(rel).filter((n) => /^local-.*-dsh[\d.]/.test(n)) : [];
  check("releases 下无按版 tarball 残留", tgz.length === 0, tgz.slice(0, 4).join(", "));
}

/* 6 多版本单包：engines 必须覆盖全部变体，且变体集合 == matrix/hosts.json ==
 * 这一条守的是「装了却不认」：装载器在插件加载前用 engines 判兼容，变体只在安装期合并。
 * 若 engines 少写一条（例如照抄仓库源声明），那个宿主的变体就永远用不上，插件被拒。 */
if (existsSync(path.join(PUBLIC, "releases", "v" + VERSION))) {
  const rel = path.join(PUBLIC, "releases", "v" + VERSION);
  const multi = readdirSync(rel).filter((n) => /^armor2-.*-multi\.tgz$/.test(n));
  for (const name of multi) {
    const tar = gunzipSync(readFileSync(path.join(rel, name)));
    const readEntry = (wanted) => {
      let off = 0;
      while (off + 512 <= tar.length) {
        const head = tar.subarray(off, off + 512);
        // ustar 头：名字只占前 100 字节，后面紧跟模式/大小等字段（都不是 \0）。
        const raw = head.subarray(0, 100).toString("utf8").replace(/\0+$/, "").trim();
        if (!raw) break;
        const size = parseInt(head.subarray(124, 136).toString("utf8").replace(/\0+$/, "").trim() || "0", 8);
        if (raw === wanted) return tar.subarray(off + 512, off + 512 + size);
        off += 512 + Math.ceil(size / 512) * 512;
      }
      return null;
    };
    const pkgRaw = readEntry("package/package.json");
    const idxRaw = readEntry("package/variants/index.json");
    check(name + " 内 variants 与 engines 一致", Boolean(pkgRaw && idxRaw), pkgRaw && idxRaw ? "" : "包内缺 package.json 或 variants/index.json");
    if (pkgRaw && idxRaw) {
      const engines = String((JSON.parse(pkgRaw.toString("utf8")).engines || {}).dsh || "").trim();
      const hosts = (JSON.parse(idxRaw.toString("utf8")).hosts || []).slice().sort();
      const rangeMatch = engines.match(/^>=\s*(\S+)\s+<\s*(\S+)$/);
      const cmp = (x, y) => compareVersions(x, y);
      if (rangeMatch) {
        const lower = rangeMatch[1];
        const upper = rangeMatch[2];
        const outside = hosts.filter((h) => cmp(h, lower) < 0 || cmp(h, upper) >= 0);
        check(
          name + " 的 engines 范围覆盖全部变体",
          outside.length === 0 && hosts.length > 0,
          outside.length ? "范围外变体：" + outside.join(", ") : "范围 " + engines + " 覆盖 " + hosts.length + " 份变体",
        );
      } else {
        const parts = engines.split("||").map((x) => x.trim()).filter(Boolean);
        check(
          name + " 的变体集合 == engines 集合",
          hosts.length === parts.length && hosts.every((h) => parts.includes(h)),
          "变体 " + hosts.length + " / engines " + parts.length,
        );
        const bad = parts.filter((x) => !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(x));
        check(name + " 的 engines 全是精确版本", bad.length === 0, bad.join(", "));
      }
      check(
        name + " 的变体集合 == matrix/hosts.json",
        hosts.join(",") === matrixHosts.join(","),
        hosts.length + " vs " + matrixHosts.length,
      );
    }
  }
  if (!multi.length) check("存在多版本包", false, "releases/v" + VERSION + " 下没有 armor2-*-multi.tgz（先跑 build-multi）");
}

/* 7 探测表必须覆盖矩阵：矩阵新增宿主而 engines-all 的 PROBE_VERSIONS 没跟上，
 * 「未列出的版本被拒」这条就少了那个版本的证明。 */
{
  const src = readFileSync(path.join(PUBLIC, "test", "engines-all.mjs"), "utf8");
  const seg = (src.match(/const PROBE_VERSIONS = \[([\s\S]*?)\]/) || [])[1] || "";
  const probes = [...seg.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const missing = matrix.versions.map((v) => v.host).filter((h) => !probes.includes(h));
  check("engines-all 的探测版本覆盖矩阵全部宿主", missing.length === 0, missing.join(", ") || "共 " + probes.length + " 个");
}

/** 源声明里的实测清单（bundle/package.json 的 dsh.compat.tested）。 */
function PGKTested(pkg) {
  const t = (pkg.dsh || {}).compat?.tested;
  return Array.isArray(t) ? t : [];
}

const skippedRows = rows.filter((r) => r.ok === null);
for (const r of rows) {
  const mark = r.ok === null ? "  skip " : r.ok ? "  ok   " : "  FAIL ";
  console.log(mark + r.name + (r.detail ? " · " + r.detail : ""));
}
console.log("");
if (problems.length) {
  console.log("MATRIX-BUILD-FAIL " + problems.length + " 项未过");
  process.exit(1);
}
console.log(
  "MATRIX-BUILD-OK（" + matrix.versions.length + " 版宿主矩阵 · 共用源 " + (doc ? doc.fileCount : 0) + " 文件指纹一致 · 锁版包已退役" +
    (skippedRows.length ? " · " + skippedRows.length + " 项未验证" : "") + "）",
);
