#!/usr/bin/env node
/**
 * 清单-磁盘一致性：包装清单、知识索引、语言包、安装校验，四份「目录性真相」对磁盘。
 *
 * 为什么要有：这类漂移不会报错，只会静默少东西 ——
 *   - package.json `files` 漏一项 → pnpm pack 不打进去 → 装上后运行时才发现缺文件；
 *   - knowledge/index.json 指向不存在的话题 → armor_ref 取到空；
 *   - 磁盘上有索引没登记的文件 → 永远取不到；
 *   - locale/{zh,en}.json 键不一致 → 英文环境看到中文或空白；
 *   - 安装器只校验 index.js → client.js 漏打时 UI 静默消失，排障最费时间。
 *
 * 判据（任一违反 exit 1）：
 *   1 每个 `files` 条目在 bundle 目录存在（通配符按实际命中数 ≥1 判）
 *   2 bundle 目录里除白名单外没有未打包文件（备份件不许留在发布目录）
 *   3 knowledge/index.json 的每个目标文件存在；每个 .md 都被至少一个话题引用
 *   4 locale 各语言键集合完全一致
 *   5 install 脚本的读回校验必须点名 client.js 与 cordis.patch.yml
 *   6 三层检索索引（INDEX.md / _域索引/<域>.md / _索引层/关键词倒排.tsv）三份都在，且都有密文；
 *     它们是 tools/build-knowledge-index.mjs 的派生层，**不算** index.json 的话题目标，
 *     也不按「未登记草稿」判 —— 判据要认识派生文件，而不是把判据删掉
 *
 * 用法：node test/manifest.mjs [bundle 目录]
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readAssetText } from "../bundle/seal-runtime.js";

const BUNDLE = process.argv[2] || fileURLToPath(new URL("../bundle", import.meta.url));
const INSTALLER = fileURLToPath(new URL("../install/install-armor2.mjs", import.meta.url));

/** `files` 之外允许存在于发布目录的项（package.json 自身永远会被打包）。 */
const ALLOWED_UNPACKAGED = new Set(["package.json"]);

const problems = [];
const pkg = JSON.parse(readFileSync(join(BUNDLE, "package.json"), "utf8"));

/* 1. files 条目存在性 */
const listAll = (dir, base = "") => {
  const out = [];
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    const rel = base ? base + "/" + name : name;
    if (statSync(abs).isDirectory()) out.push(...listAll(abs, rel));
    else out.push(rel);
  }
  return out;
};
const disk = listAll(BUNDLE);

for (const entry of pkg.files) {
  if (entry.includes("*")) {
    const dir = entry.replace(/\/\*.*$/, "");
    const re = new RegExp("^" + entry.replace(/[.]/g, "\\.").replace(/\*/g, "[^/]+") + "$");
    const hit = disk.filter((p) => (dir && dir !== entry ? p.startsWith(dir + "/") : true) && re.test(p));
    if (!hit.length) problems.push("files 通配符零命中：" + entry);
    continue;
  }
  const abs = join(BUNDLE, entry);
  if (!existsSync(abs)) problems.push("files 条目不存在：" + entry);
}

/* 2. 未打包文件（发布目录不许留备份/草稿） */
const covered = (rel) =>
  pkg.files.some((entry) => {
    if (entry.includes("*")) {
      const re = new RegExp("^" + entry.replace(/[.]/g, "\\.").replace(/\*/g, "[^/]+") + "$");
      return re.test(rel);
    }
    return rel === entry || rel.startsWith(entry + "/");
  });
/* 密文的明文源是**开发态中间件**：仓库只收 <file>.sealed，明文由 `node tools/seal.mjs open`
 * 在本地还原、并由 .gitignore 排除。所以「磁盘有明文、包里只有密文」是正确状态，
 * 不能当成「发布目录留了草稿」；只有既没有对应 .sealed 的散文件才算未打包。 */
const sealedOf = (rel) => rel + ".sealed";
const isDevPlaintext = (rel) => covered(sealedOf(rel)) && disk.includes(sealedOf(rel));
/* 三层检索索引 = tools/build-knowledge-index.mjs 的确定性产物（派生层，不是第 11 篇正文）。 */
const DERIVED_KNOWLEDGE = [/^INDEX[.]md$/, /^_域索引\/[^/]+[.]md$/, /^_索引层\/关键词倒排[.]tsv$/];
const kRel = (rel) => String(rel).replace(/^knowledge\//, "").replace(/[.]sealed$/, "");
const isDerived = (rel) => String(rel).startsWith("knowledge/") && DERIVED_KNOWLEDGE.some((re) => re.test(kRel(rel)));
/** 派生文件成对出现（明文 + .sealed）算正常态：明文由 `seal.mjs open` 还原，密文是入库形态。 */
const derivedPaired = (rel) =>
  isDerived(rel) && (rel.endsWith(".sealed") || disk.includes(sealedOf(rel)));
const stray = disk.filter(
  (rel) => !covered(rel) && !ALLOWED_UNPACKAGED.has(rel) && !isDevPlaintext(rel) && !derivedPaired(rel),
);
for (const rel of stray) problems.push("发布目录内有未打包文件：" + rel);

/* 3. 知识索引双向（索引与正文在仓库里是密文，走 seal-runtime 读；磁盘上 `.md` 或 `.md.sealed` 都算存在） */
const kdir = join(BUNDLE, "knowledge");
const kidx = JSON.parse(readAssetText("knowledge/index.json"));
const onDisk = readdirSync(kdir);
const files = new Set(
  onDisk
    .filter((n) => n.endsWith(".md") || n.endsWith(".md.sealed"))
    .map((n) => n.replace(/[.]sealed$/, ""))
    .filter((n) => !isDerived("knowledge/" + n)), // 派生层不参与「每篇正文都要被话题引用」
);
const refs = new Set();
for (const [topic, target] of Object.entries(kidx.topics || {})) {
  if (!files.has(target)) problems.push("知识索引指向不存在的文件：topics." + topic + " → " + target);
  refs.add(target);
}
for (const f of files) if (!refs.has(f)) problems.push("知识文件没被任何话题引用：" + f);

/* 6. 三层检索索引在位（派生层：缺一层就等于退回「猜文件名 / 全读」，判据必须认识它） */
for (const name of ["INDEX.md", "_索引层/关键词倒排.tsv"]) {
  if (!onDisk.includes(name.split("/")[0])) problems.push("知识三层索引缺目录：" + name);
  const abs = join(kdir, name);
  if (!existsSync(abs)) problems.push("知识三层索引缺文件：knowledge/" + name);
  else if (!existsSync(abs + ".sealed")) problems.push("知识三层索引缺密文：knowledge/" + name + ".sealed");
}
const domDir = join(kdir, "_域索引");
const domFiles = existsSync(domDir) ? readdirSync(domDir).filter((n) => n.endsWith(".md")).sort() : [];
if (!domFiles.length) problems.push("知识三层索引缺二层：knowledge/_域索引/*.md 一篇都没有");
for (const n of domFiles) {
  if (!existsSync(join(domDir, n + ".sealed"))) problems.push("知识二层域索引缺密文：knowledge/_域索引/" + n + ".sealed");
}

/* 4. 语言包键一致 */
const localeDir = join(BUNDLE, "locale");
const locales = readdirSync(localeDir).filter((n) => n.endsWith(".json")).sort();
const flatten = (obj, prefix = "") =>
  Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === "object" && !Array.isArray(v) ? flatten(v, prefix + k + ".") : [prefix + k],
  );
const keySets = locales.map((n) => ({ n, keys: new Set(flatten(JSON.parse(readFileSync(join(localeDir, n), "utf8")))) }));
if (keySets.length > 1) {
  const [base, ...rest] = keySets;
  for (const other of rest) {
    for (const k of base.keys) if (!other.keys.has(k)) problems.push("locale/" + other.n + " 缺键：" + k);
    for (const k of other.keys) if (!base.keys.has(k)) problems.push("locale/" + base.n + " 缺键：" + k);
  }
}

/* 5. 安装读回校验点名关键文件 */
const installer = readFileSync(INSTALLER, "utf8");
for (const f of ["client.js", "cordis.patch.yml"]) {
  if (!installer.includes('"' + f + '"')) problems.push("安装读回校验没点名 " + f + "（漏打时无法发现）");
}

/* 6. engines.dsh 版本声明（宿主 dsh-app-boot 会读它，不满足则报 incompatible-version 拒绝加载） */
{
  const eng = pkg.engines && typeof pkg.engines === "object" ? pkg.engines.dsh : undefined;
  if (typeof eng !== "string" || !eng.trim()) {
    problems.push("engines.dsh 缺失或不是字符串（宿主无法做兼容检查，旧版会静默缺功能）");
  } else if (!/^[\w.^\s<>=~|*\-]+$/.test(eng)) {
    // 第一版正则只认数字和比较符，把 `>=0.3.0-rc.2` 里的 `rc` 判成非法——
    // semver range 本来就允许 prerelease 标识符与 x 通配，所以字符集要含字母。
    problems.push("engines.dsh 不是合法 semver 范围：" + eng);
  }
}

console.log("manifest :: " + disk.length + " 个文件 · files " + pkg.files.length + " 条 · 知识 " + files.size + " 篇 · locale " + locales.join("/") + "\n");
console.log("  files 全存在                  " + (problems.some((p) => p.includes("files")) ? "✗" : "✓"));
console.log("  发布目录无未登记文件          " + (problems.some((p) => p.includes("未打包文件")) ? "✗" : "✓"));
const isLayerProblem = (p) => p.includes("三层索引") || p.includes("二层");
console.log(
  "  知识索引 ↔ 磁盘双向一致       " +
    (problems.some((p) => p.includes("知识") && !isLayerProblem(p)) ? "✗" : "✓"),
);
console.log(
  "  知识三层索引在位（1+2+旁路）  " +
    (problems.some(isLayerProblem) ? "✗" : "✓ INDEX/域索引" + domFiles.length + "/倒排"),
);
console.log("  locale 键集合一致             " + (problems.some((p) => p.includes("locale")) ? "✗" : "✓"));
console.log("  安装校验点名 client+patch     " + (problems.some((p) => p.includes("安装读回校验")) ? "✗" : "✓"));
console.log("  engines.dsh 声明              " + (problems.some((p) => p.includes("engines.dsh")) ? "✗" : "✓ " + pkg.engines.dsh));

/* 派生密文是否进了发布清单（不进 → 装上后 readAsset 取不到三层索引，退回「猜文件名」）。
 * 这条不改判据的红绿（bundle/package.json 由主代理统一对账），但必须打出来，否则是静默缺口。 */
const pkgGap = disk.filter((rel) => isDerived(rel) && !covered(rel)).sort();
if (pkgGap.length) {
  console.log(
    "\n  ! bundle/package.json 的 files 未覆盖派生知识 " +
      pkgGap.length +
      " 项（当前 files 的 knowledge 通配是 `knowledge/*.sealed`，不收子目录）：",
  );
  for (const rel of pkgGap.slice(0, 4)) console.log("      " + rel);
  if (pkgGap.length > 4) console.log("      …共 " + pkgGap.length + " 项");
  console.log("      建议通配：knowledge/*.sealed + knowledge/**/*.sealed（或 knowledge 整目录）");
}

if (problems.length) {
  console.log("\n违反项：");
  for (const p of problems) console.log("  - " + p);
  console.log("\nMANIFEST-FAIL " + problems.length + " 项");
  process.exit(1);
}
console.log("\nMANIFEST-OK（四份清单与磁盘实物一致）");
