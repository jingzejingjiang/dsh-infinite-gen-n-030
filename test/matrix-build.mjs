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

/* 1 宿主清单 vs registry（尽力而为，拉不到要说明） */
{
  const matrix = JSON.parse(readFileSync(MATRIX, "utf8"));
  const hosts = matrix.versions.map((v) => v.host).sort();
  const dup = hosts.filter((h, i) => hosts.indexOf(h) !== i);
  check("matrix 无重复宿主版本", dup.length === 0, dup.join(","));
  let remote = null;
  let whyRemote = "";
  const REGISTRY = (process.env.ARMOR2_REGISTRY || "https://registry.npmmirror.com").replace(/\/+$/, "");
  try {
    // 直接问 registry：npm view 受本机 npm 配置与代理影响，而这条判据要的是「镜像上有哪些版本」。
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
    const missing = remote.filter((v) => !hosts.includes(v));
    const extra = hosts.filter((v) => !remote.includes(v));
    check("宿主编队覆盖 registry 上全部 0.3.0+/0.4.x", missing.length === 0 && extra.length === 0, "缺 " + missing.join(",") + " 多 " + extra.join(","));
  } else {
    check("宿主编队覆盖 registry 上全部 0.3.0+/0.4.x", null, "未验证（" + REGISTRY + " 拉不到：" + whyRemote + "）");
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

/* 多版本包：engines 必须覆盖全部变体，且变体集合 == matrix/hosts.json ==
 * 这一条守的是「装了却不认」：装载器在插件加载前用 engines 判兼容，变体只在安装期合并。
 * 若 engines 少写一条（例如照抄仓库源声明），那个宿主的变体就永远用不上，插件被拒。 */
if (existsSync(path.join(PUBLIC, "releases", "v" + VERSION))) {
  const rel = path.join(PUBLIC, "releases", "v" + VERSION);
  const multi = readdirSync(rel).filter((n) => /^armor2-.*-multi\.tgz$/.test(n));
  const matrixHosts = JSON.parse(readFileSync(MATRIX, "utf8")).versions.map((v) => v.host).sort();
  for (const name of multi) {
    const tar = gunzipSync(readFileSync(path.join(rel, name)));
    const readEntry = (wanted) => {
      let off = 0;
      while (off + 512 <= tar.length) {
        const head = tar.subarray(off, off + 512);
        // ustar 头：名字只占前 100 字节，后面紧跟模式/大小等字段（都不是 \0）。
        // 直接 trim 整个 512 字节会把名字字段里的 \0 一起留下，于是永远匹配不到。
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
      // engines 现在通常是宿主线范围（>=x <y）：判据改成「每一份变体都落在范围内」。
      // 精确串形态（旧包）仍按集合相等判。
      const rangeMatch = engines.match(/^>=\s*(\S+)\s+<\s*(\S+)$/);
      const cmp = (x, y) => {
        const cut = (v) => { const [c, p] = String(v).split("-"); return { n: c.split(".").map(Number), p: p || "" }; };
        const A = cut(x); const B = cut(y);
        for (let i = 0; i < 3; i += 1) if ((A.n[i] || 0) !== (B.n[i] || 0)) return (A.n[i] || 0) - (B.n[i] || 0);
        if (A.p === B.p) return 0;
        if (!A.p) return 1;
        if (!B.p) return -1;
        return A.p < B.p ? -1 : 1;
      };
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

/* 探测表必须覆盖矩阵：矩阵新增宿主而 engines-all 的 PROBE_VERSIONS 没跟上，
 * 「未列出的版本被拒」这条就少了那个版本的证明。 */
{
  const src = readFileSync(path.join(PUBLIC, "test", "engines-all.mjs"), "utf8");
  const seg = (src.match(/const PROBE_VERSIONS = \[([\s\S]*?)\]/) || [])[1] || "";
  const probes = [...seg.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const matrixHosts = JSON.parse(readFileSync(MATRIX, "utf8")).versions.map((v) => v.host);
  const missing = matrixHosts.filter((h) => !probes.includes(h));
  check("engines-all 的探测版本覆盖矩阵全部宿主", missing.length === 0, missing.join(", ") || "共 " + probes.length + " 个");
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
  "MATRIX-BUILD-OK（" + matrix.versions.length + " 版宿主各一包 · engines 钉死 · 共用文件 sha 全等 bundle/" +
    (skippedRows.length ? " · " + skippedRows.length + " 项未验证" : "") + "）",
);
