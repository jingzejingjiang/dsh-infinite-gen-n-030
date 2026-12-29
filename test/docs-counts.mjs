#!/usr/bin/env node
/**
 * 文档计数与体积：文档里写死的「几个版本 / 几个共用文件 / 几个变体 / 包多大 / tar 内几项 / 探针出处」
 * 必须等于磁盘实物。
 *
 * 为什么要有：docs.mjs 只管 CREDITS/USAGE/README 的 sha 与版本号，docs-refs.mjs 只管路径与工具名
 * 存不存在。**计数与体积一个判据都不管** —— 改完 hosts.json、重出包、加一个宿主之后，README 与
 * AGENTS 里那些「10 个版本」「30 个共用文件」「tar 内 28 项」「281,316 B」一个都不会报错，
 * 读的人照着旧数字挑包、对体积、核条数，对着的是一份已经不存在的实物。
 * 这三类漂移在真实仓库里都发生过：按版包目录数从 7 变 10 之后，正文仍有「7 个 dsh-<宿主>/ 目录」；
 * tar 条目从 28 变 31 之后，基线段仍写「tar 内 28 项」。
 *
 * 判据（所有数字都从磁盘 / JSON 现读，绝不从文档反推）：
 *   1 宿主表：README.md / README.en.md / AGENTS.md 里以 `| `0.` 开头的数据行数 ==
 *     matrix/hosts.json 的 versions.length；行数相等时还要求那一批行点名的宿主集合与 hosts.json 一致
 *   2a 版本数：文档里的「N 个版本 / N 版 / N 个 dsh-<宿主> / 按版包（N 个）/ N hosts /
 *     N-host list / N per-host packages / N versions / <Word> versions:」== hosts.json 版数
 *   2b 共用文件数：「N 个共用文件 / N shared files」== releases/v<ver>/MATRIX.json 任一包记录的
 *     files（MATRIX 无该字段时，数 armor2-*-multi.tgz 里 package/ 顶层条目）；取不到就 SKIP
 *   2c 变体数：「× N」（同一行出现 variants/）与「N 变体 / N variants」== variants/index.json 的
 *     hosts.length（仓库树里没有该文件时，从 multi 包的 package/variants/index.json 读）；取不到就 SKIP
 *   3 体积：文档里的按版包区间两端必须逐位等于 MATRIX.json bytes 的 min / max；通用包（local-…tgz）
 *     与多版本包（armor2-…-multi.tgz）的体积必须等于 tarball 的 statSync().size；
 *     文档写了「约 / ~」的体积只记录不判红（区间端点没有这个豁免）
 *   4 tar 项数：「tar 内 N 项 / N entries in the archive」必须等于任一按版包或 multi 包的 ustar 条目数
 *     （node:zlib 解 gzip + 自己数 512 B 头，不依赖外部 tar）
 *   5 matrix/probe.json 必须带 provenance：generatedAt（ISO 时间字符串）/ registry（URL）/
 *     hosts（版本数组，长度 == versions.length），缺一项判红
 *
 * releases/ 不进 git：干净检出上没有任何 tarball，2–4 项里依赖产物的部分 SKIP 并打印说明，
 * 而不是瞎猜一个数。
 *
 * 用法：node test/docs-counts.mjs [public 目录]
 */

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.argv[2] || fileURLToPath(new URL("..", import.meta.url));
const DOCS = ["README.md", "README.en.md", "AGENTS.md"];
const abs = (...p) => join(ROOT, ...p);
const num = (s) => Number(String(s).replace(/,/g, ""));
const pad = (s, n) => (s + " ".repeat(n > s.length ? n - s.length : 1));

/* ── 判据登记：每项一行 ✓/✗/–（ok=true / false / null=SKIP） ───────────── */
const results = [];
const problems = [];
const skips = [];
const group = (id, name) => {
  const r = { id, name, ok: true, detail: "" };
  results.push(r);
  return r;
};
const bad = (r, msg) => {
  r.ok = false;
  problems.push(msg);
};
const skipped = (r, msg) => {
  r.ok = null;
  skips.push(msg);
};

/* ── 文档按行拆开，行号 1 基，报错要能直接跳到那一行 ───────────────────── */
const docLines = new Map();
for (const doc of DOCS) {
  const path = abs(doc);
  docLines.set(
    doc,
    existsSync(path)
      ? readFileSync(path, "utf8").split("\n").map((text, i) => ({ no: i + 1, text }))
      : null,
  );
}
/** 遍历三份文档的每一行。 */
function* eachLine() {
  for (const doc of DOCS) {
    const lines = docLines.get(doc);
    if (!lines) continue;
    for (const line of lines) yield { doc, no: line.no, text: line.text };
  }
}

/* ── 归主清单 ─────────────────────────────────────────────────────────── */
const hostsPath = abs("matrix", "hosts.json");
let versionNames = [];
if (!existsSync(hostsPath)) {
  const r = group("0", "matrix/hosts.json");
  bad(r, "matrix/hosts.json 不存在 —— 下面的版本数 / 共用文件 / 变体都没了基准");
} else {
  const hostsDoc = JSON.parse(readFileSync(hostsPath, "utf8"));
  const versions = Array.isArray(hostsDoc.versions) ? hostsDoc.versions : [];
  versionNames = versions.map((v) => v && v.host).filter(Boolean);
  if (!versionNames.length) {
    // 空 versions 是真空绿色的典型形状：后面每组的分母都成了 0，
    // 全部守卫走「跳过」，末行照样 OK。这里直接判红。
    const r0 = group("0", "matrix/hosts.json");
    bad(r0, "matrix/hosts.json 的 versions 是空数组 —— 版本数 / 宿主表 / 变体全部失去基准");
  }
}
const versionCount = versionNames.length;

/* ── tar 读法：gzip 解压后数 512 B ustar 头，不依赖外部 tar ────────────── */
/**
 * 返回 [{ name, size, type }]，按归档顺序。
 * 类型 0/5 才算「一项」；pax 头（x/g）与 GNU 长名（L/K）承载数据但不是载荷条目，单独记在 extra。
 */
function tarEntries(path) {
  const buf = gunzipSync(readFileSync(path));
  const entries = [];
  const extra = [];
  let off = 0;
  while (off + 512 <= buf.length) {
    const head = buf.subarray(off, off + 512);
    // 两块全零 = 归档结束（第一块就零也算结束）
    if (head.every((b) => b === 0)) break;
    const name = head.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
    const prefix = head.subarray(345, 500).toString("utf8").replace(/\0.*$/, "");
    const rawSize = head.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim();
    const t = String.fromCharCode(head[156]);
    const type = t === "\0" ? "0" : t;
    // 读不出 size 就停下报错：数错条数比不数更糟
    if (rawSize && !/^[0-7]+$/.test(rawSize)) {
      throw new Error("tar 头 size 字段不是八进制：" + JSON.stringify(rawSize) + " @" + off + " in " + path);
    }
    const size = rawSize ? parseInt(rawSize, 8) : 0;
    const full = prefix ? prefix + "/" + name : name;
    if (type === "0" || type === "5") entries.push({ name: full, size, type });
    else extra.push({ name: full, size, type });
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return { entries, extra };
}

/* ── 版本目录：releases/LATEST 决定 v<ver>，没有就回落到 bundle/package.json ── */
const latestPath = abs("releases", "LATEST");
let releaseVersion = null;
if (existsSync(latestPath)) releaseVersion = readFileSync(latestPath, "utf8").trim().replace(/^v/, "");
if (!releaseVersion) {
  try {
    releaseVersion = JSON.parse(readFileSync(abs("bundle", "package.json"), "utf8")).version;
  } catch {
    releaseVersion = null;
  }
}
const releaseDir = releaseVersion ? abs("releases", "v" + releaseVersion) : null;
const haveReleases = !!releaseDir && existsSync(releaseDir);

let matrix = null;
if (haveReleases) {
  const matrixPath = join(releaseDir, "MATRIX.json");
  if (existsSync(matrixPath)) matrix = JSON.parse(readFileSync(matrixPath, "utf8"));
}
const matrixPackages = matrix && Array.isArray(matrix.packages) ? matrix.packages : [];
const tgzAbs = (rel) => abs(...String(rel).split("/"));

/* ── 1. 宿主表行数 ────────────────────────────────────────────────────── */
{
  const r = group("1", "宿主表行数");
  const rowCounts = [];
  for (const doc of DOCS) {
    const lines = (docLines.get(doc) || []).filter((l) => /^\s*\|\s*`0\./.test(l.text));
    const names = lines.map((l) => (l.text.match(/`(0\.[^`]*?)`/) || [])[1]).filter(Boolean);
    rowCounts.push(doc + " " + lines.length);
    if (versionCount === 0) continue;
    if (lines.length !== versionCount) {
      bad(
        r,
        doc + ":" + (lines[0] ? lines[0].no : "?") +
          " 宿主表 " + lines.length + " 行 → 应为 " + versionCount + " 行（matrix/hosts.json 的 versions.length）",
      );
      continue;
    }
    // 行数对了名字也可能错：整批行的宿主名集合必须与 hosts.json 完全一致
    const missing = versionNames.filter((h) => !names.includes(h));
    const phantom = names.filter((n) => !versionNames.includes(n));
    if (missing.length || phantom.length) {
      bad(
        r,
        doc + " 宿主表的版本与 hosts.json 不一致（缺 " + (missing.join(", ") || "无") +
          " / 多 " + (phantom.join(", ") || "无") + "）",
      );
    }
  }
  r.detail = rowCounts.join(" / ") + " · hosts.json " + versionCount + " 版";
}

/* ── 2a. 版本数 ──────────────────────────────────────────────────────── */
const versionRules = [
  { re: /(\d+)\s*个版本/g, label: "N 个版本" },
  // 「N 版」只认后面紧跟 宿主 / 按版包 / 按包 的写法。裸的「N 版」会把
  // 「其余 8 版 static」（= 总版数减掉两条 run，是派生陈述）当成版本数本身。
  { re: /(\d+)\s*版(?=宿主|按版包|按包)/g, label: "N 版" },
  { re: /(\d+)\s*个\s*dsh-/g, label: "N 个 dsh-<宿主>" },
  { re: /按版包（(\d+)\s*个）/g, label: "按版包（N 个）" },
  { re: /(\d+)\s+hosts\b/g, label: "N hosts" },
  { re: /(\d+)-host list/g, label: "N-host list" },
  { re: /(\d+)\s+per-host packages/g, label: "N per-host packages" },
  { re: /(\d+)\s+dsh-/g, label: "N dsh-<host>" },
  { re: /(\d+)\s+versions\b/g, label: "N versions" },
];
const EN_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };

{
  const r = group("2a", "版本数");
  let seen = 0;
  for (const { doc, no, text } of eachLine()) {
    if (versionCount === 0) break;
    for (const rule of versionRules) {
      rule.re.lastIndex = 0;
      for (const m of text.matchAll(rule.re)) {
        seen += 1;
        const declared = num(m[1]);
        if (declared !== versionCount) {
          bad(r, doc + ":" + no + " 写「" + m[0].trim() + "」→ 应为 " + versionCount + "（" + rule.label + "）");
        }
      }
    }
    // 数字单词只认紧贴 "versions:" 的写法（"Seven versions:"），避免命中
    // "three tested exact versions" / "four versions | rejected" 这类别的语境的数
    for (const m of text.matchAll(/([A-Za-z]+)\s+versions:/g)) {
      seen += 1;
      const declared = EN_WORDS[m[1].toLowerCase()];
      if (declared === undefined) bad(r, doc + ":" + no + " 写「" + m[0].trim() + "」，数字单词认不出");
      else if (declared !== versionCount) {
        bad(r, doc + ":" + no + " 写「" + m[0].trim() + "」→ 应为 " + versionCount + " 版");
      }
    }
  }
  r.detail = seen + " 处声明 · hosts.json " + versionCount + " 版";
}

/* ── 2b. 共用文件数 ──────────────────────────────────────────────────── */
let sharedFiles = null;
let sharedSource = "";
// 3.24.0 起按版锁版包退役：MATRIX.json 换成「宿主矩阵 + 共用源指纹」结构，
// 共用文件数记在顶层 fileCount（旧的 packages[].files 形态保留兜底，供老 releases 目录）。
if (matrix && typeof matrix.fileCount === "number") {
  sharedFiles = matrix.fileCount;
  sharedSource = "MATRIX.json fileCount";
}
if (sharedFiles === null && matrixPackages.length && typeof matrixPackages[0].files === "number") {
  sharedFiles = matrixPackages[0].files;
  sharedSource = "MATRIX.json packages[0].files";
}
const multiTgz = haveReleases ? readdirSync(releaseDir).find((f) => /^armor2-.*-multi\.tgz$/.test(f)) : null;
if (sharedFiles === null && multiTgz) {
  // MATRIX 没有 files 字段：数 multi 包里 package/ 顶层条目
  const top = tarEntries(join(releaseDir, multiTgz)).entries.filter(
    (e) => e.name.startsWith("package/") && e.name.split("/").length === 2,
  );
  sharedFiles = top.length;
  sharedSource = multiTgz + " 的 package/ 顶层条目";
}
{
  const r = group("2b", "共用文件数");
  if (sharedFiles === null) {
    skipped(r, "共用文件数：既没有 MATRIX.json 的 files，也没有 multi 包可数 —— SKIP");
    r.detail = "取不到实测值";
  } else {
    r.detail = "实测 " + sharedFiles + "（" + sharedSource + "）";
    const rules = [/(\d+)\s*个共用文件/g, /(\d+)\s+shared files/g];
    for (const { doc, no, text } of eachLine()) {
      for (const re of rules) {
        re.lastIndex = 0;
        for (const m of text.matchAll(re)) {
          const declared = num(m[1]);
          if (declared !== sharedFiles) {
            bad(r, doc + ":" + no + " 写「" + m[0].trim() + "」→ 应为 " + sharedFiles + "（" + sharedSource + "）");
          }
        }
      }
    }
  }
}

/* ── 2c. 变体数 ──────────────────────────────────────────────────────── */
let variantCount = null;
let variantSource = "";
for (const rel of ["variants/index.json", "bundle/variants/index.json"]) {
  if (variantCount !== null) break;
  const p = abs(...rel.split("/"));
  if (!existsSync(p)) continue;
  const doc = JSON.parse(readFileSync(p, "utf8"));
  if (Array.isArray(doc.hosts)) {
    variantCount = doc.hosts.length;
    variantSource = rel + " 的 hosts";
  }
}
if (variantCount === null && multiTgz) {
  // 仓库树里没有 variants/index.json（它只存在于 multi 包里）→ 从包内读，不猜
  const entry = tarEntries(join(releaseDir, multiTgz)).entries.find((e) => e.name === "package/variants/index.json");
  if (entry) {
    const buf = gunzipSync(readFileSync(join(releaseDir, multiTgz)));
    let off = 0;
    while (off + 512 <= buf.length) {
      const head = buf.subarray(off, off + 512);
      if (head.every((b) => b === 0)) break;
      const name = head.subarray(0, 100).toString("utf8").replace(/\0.*$/, "");
      const size = parseInt(head.subarray(124, 136).toString("ascii").replace(/\0.*$/, "").trim() || "0", 8);
      if (name === entry.name) {
        const doc = JSON.parse(buf.subarray(off + 512, off + 512 + size).toString("utf8"));
        if (Array.isArray(doc.hosts)) {
          variantCount = doc.hosts.length;
          variantSource = multiTgz + " 内 package/variants/index.json 的 hosts";
        }
        break;
      }
      off += 512 + Math.ceil(size / 512) * 512;
    }
  }
}
{
  const r = group("2c", "变体数");
  if (variantCount === null) {
    skipped(r, "变体数：variants/index.json 既不在树里也不在 multi 包里 —— SKIP");
    r.detail = "取不到实测值";
  } else {
    r.detail = "实测 " + variantCount + "（" + variantSource + "）";
    for (const { doc, no, text } of eachLine()) {
      // 「× N」只在同一行出现 variants/ 时才算变体数（"×12" 那种是契约探针 token 数，不是变体）
      if (text.includes("variants/")) {
        for (const m of text.matchAll(/×\s*(\d+)/g)) {
          const declared = num(m[1]);
          if (declared !== variantCount) {
            bad(r, doc + ":" + no + " 写「" + m[0].trim() + "」→ 应为 " + variantCount + " 个变体");
          }
        }
      }
      for (const m of text.matchAll(/(\d+)\s*变体/g)) {
        const declared = num(m[1]);
        if (declared !== variantCount) {
          bad(r, doc + ":" + no + " 写「" + m[0].trim() + "」→ 应为 " + variantCount + " 个变体");
        }
      }
      for (const m of text.matchAll(/(\d+)\s+variants\b/g)) {
        const declared = num(m[1]);
        if (declared !== variantCount) {
          bad(r, doc + ":" + no + " 写「" + m[0].trim() + "」→ 应为 " + variantCount + " 个变体");
        }
      }
    }
  }
}

/* ── 3. 体积 ─────────────────────────────────────────────────────────── */
const sizes = { min: null, max: null, generic: null, multi: null };
{
  const r = group("3", "包体积");
  if (!haveReleases) {
    skipped(r, "releases 不在树上，跳过体积核对（通用包 / 多版本包都不判）");
    r.detail = "releases 缺席";
  } else {
    // 按版锁版包已退役：MATRIX.json 里不再有 packages[].bytes/tgz，只剩宿主矩阵与共用源指纹。
    // 老 releases 目录若还带 packages[]，继续逐包对账，但不要求存在 —— 退役本身由 matrix-build 判据守。
    const declaredBytes = [];
    for (const p of matrixPackages) {
      if (typeof p.bytes !== "number") {
        bad(r, "MATRIX.json 的 " + p.host + " 记录没有 bytes 字段");
        continue;
      }
      declaredBytes.push(p.bytes);
      if (!p.tgz) continue;
      const p2 = tgzAbs(p.tgz);
      if (!existsSync(p2)) {
        bad(r, "MATRIX.json 指向的 tarball 不在磁盘：" + p.tgz);
        continue;
      }
      const actual = statSync(p2).size;
      if (actual !== p.bytes) {
        bad(r, "MATRIX.json 写 " + p.host + " = " + p.bytes + " B → 磁盘 " + actual + " B");
      }
    }
    if (declaredBytes.length) {
      sizes.min = Math.min(...declaredBytes);
      sizes.max = Math.max(...declaredBytes);
    }
    const tgzs = readdirSync(releaseDir).filter((f) => f.endsWith(".tgz"));
    const genericName = tgzs.find((f) => f.startsWith("local-") && !/-multi\.tgz$/.test(f));
    if (genericName) sizes.generic = statSync(join(releaseDir, genericName)).size;
    if (multiTgz) sizes.multi = statSync(join(releaseDir, multiTgz)).size;

    // 文档里的区间两端：逐位相等，没有「约」豁免
    if (sizes.min !== null) {
      for (const { doc, no, text } of eachLine()) {
        for (const m of text.matchAll(/([\d,]{5,})\s*[–—-]\s*([\d,]{5,})\s*B/g)) {
          const lo = num(m[1]);
          const hi = num(m[2]);
          if (lo !== sizes.min || hi !== sizes.max) {
            bad(
              r,
              doc + ":" + no + " 写按版包区间 " + m[1] + "–" + m[2] + " B → 应为 " +
                sizes.min.toLocaleString("en-US") + "–" + sizes.max.toLocaleString("en-US") + " B（MATRIX.json min/max）",
            );
          }
        }
      }
    }

    // 「N B」按上下文归类：同一行有 multi/多版本 → 多版本包；有 local-/通用包 → 通用包；否则只记录不判
    let unjudged = 0;
    for (const { doc, no, text } of eachLine()) {
      // 先把区间整段挖掉，免得把区间右端点当成一个孤立体积
      const rest = text.replace(/([\d,]{5,})\s*[–—-]\s*([\d,]{5,})\s*B/g, " ");
      const isMulti = /multi|多版本/.test(text);
      const isGeneric = /local-|通用包/.test(text);
      if (!isMulti && !isGeneric) {
        unjudged += (rest.match(/([\d,]{4,})\s*B/g) || []).length;
        continue;
      }
      for (const m of rest.matchAll(/([\d,]{4,})\s*B/g)) {
        const declared = num(m[1]);
        const approx = /(约|~|≈)\s*$/.test(rest.slice(0, m.index));
        const target = isMulti ? sizes.multi : sizes.generic;
        const which = isMulti ? "多版本包" : "通用包";
        if (target === null) {
          skipped(r, which + "体积：文档写了 " + declared + " B，但磁盘上没有这个 tarball —— SKIP 该条");
          continue;
        }
        if (declared !== target && !approx) {
          bad(r, doc + ":" + no + " 写" + which + " " + m[1] + " B → 应为 " + target + " B（statSync）");
        }
      }
    }
    r.detail =
      "通用包 " + (sizes.generic === null ? "?" : sizes.generic.toLocaleString("en-US")) +
      " B · 多版本包 " + (sizes.multi === null ? "?" : sizes.multi.toLocaleString("en-US")) +
      " B · 按版锁版包已退役 · 仅记录未判 " + unjudged + " 处";
  }
}

/* ── 4. tar 项数 ─────────────────────────────────────────────────────── */
{
  const r = group("4", "tar 项数");
  if (!haveReleases) {
    skipped(r, "releases 不在树上，跳过 tar 项数核对");
    r.detail = "releases 缺席";
  } else {
    // 按版锁版包已退役：可数的 tarball 只剩多版本单包（通用包的解包清单由 release.mjs 的 MANIFEST 守）。
    const counts = { per: null, multi: null };
    if (multiTgz) counts.multi = tarEntries(join(releaseDir, multiTgz)).entries.length;
    const allowed = [counts.per, counts.multi].filter((n) => n !== null);
    r.detail =
      "multi 包 " +
      (counts.multi === null ? "?" : counts.multi) + " 项";
    if (!allowed.length) {
      skipped(r, "tar 项数：没有可数的 tarball —— SKIP");
      r.detail = "无可数 tarball";
    } else {
      const rules = [/tar 内\s*(\d+)\s*项/g, /(\d+)\s+entries in the archive/g];
      for (const { doc, no, text } of eachLine()) {
        for (const re of rules) {
          re.lastIndex = 0;
          for (const m of text.matchAll(re)) {
            const declared = num(m[1]);
            if (!allowed.includes(declared)) {
              bad(r, doc + ":" + no + " 写「" + m[0].trim() + "」→ 应为 " + allowed.join(" 或 ") + " 项");
            }
          }
        }
      }
    }
  }
}

/* ── 5. probe.json 的 provenance ────────────────────────────────────── */
{
  const r = group("5", "probe.json provenance");
  const probePath = abs("matrix", "probe.json");
  if (!existsSync(probePath)) {
    bad(r, "matrix/probe.json 不存在 —— 逐版探针结论没有出处可核");
    r.detail = "缺文件";
  } else {
    const probe = JSON.parse(readFileSync(probePath, "utf8"));
    const pick = (k) => (probe[k] !== undefined ? probe[k] : probe.provenance ? probe.provenance[k] : undefined);
    const gen = pick("generatedAt");
    const reg = pick("registry");
    const hosts = pick("hosts");
    if (typeof gen !== "string" || Number.isNaN(Date.parse(gen)) || !/^\d{4}-\d{2}-\d{2}T/.test(gen)) {
      bad(r, "probe.json 缺 provenance.generatedAt（ISO 时间字符串）；现值 " + JSON.stringify(gen === undefined ? null : gen));
    }
    if (typeof reg !== "string" || !/^https?:\/\/\S+$/.test(reg)) {
      bad(r, "probe.json 缺 provenance.registry（URL）；现值 " + JSON.stringify(reg === undefined ? null : reg));
    }
    if (!Array.isArray(hosts)) {
      bad(r, "probe.json 缺 provenance.hosts（版本数组）；现值 " + JSON.stringify(hosts === undefined ? null : hosts));
    } else if (versionCount && hosts.length !== versionCount) {
      bad(r, "probe.json hosts " + hosts.length + " 项 → 应为 " + versionCount + " 项（hosts.json versions.length）");
    }
    const has = [gen, reg, hosts].filter((v) => v !== undefined).length;
    r.detail = "generatedAt/registry/hosts " + has + "/3 · hosts " +
      (Array.isArray(hosts) ? hosts.length + " 项" : "无");
  }
}

/* ── 6. 非真空：文档里得真出现这些数，且 verify 项数要对 ──────────────── */
// 前面每组都是「出现了就校验」。数字被整句删掉、或换成英文单词，判据会静默通过。
// 这一组把「必须出现」钉住：文档里至少一处写着清楚的数，判据才算真的跑了。
{
  const r = group("6", "非真空与 verify 项数");
  const NUM_DOCS = [
    "README.md",
    "README.en.md",
    "AGENTS.md",
    "docs/USAGE.md",
    "docs/DETAIL.md",
    "bundle/docs/DETAIL.md",
    "CREDITS.md",
  ];
  for (const doc of NUM_DOCS) {
    if (!docLines.has(doc)) {
      const lines = existsSync(abs(doc)) ? readFileSync(abs(doc), "utf8").split("\n").map((text, i) => ({ no: i + 1, text })) : null;
      docLines.set(doc, lines);
    }
    if (!docLines.get(doc)) bad(r, doc + " 不存在 —— 文档被判据删掉，和写对一样绿");
  }
  const all = NUM_DOCS.filter((d) => docLines.get(d)).map((d) => readFileSync(abs(d), "utf8")).join("\n");
  const need = [];
  if (versionCount) need.push({ n: versionCount, alts: ["个版本", "版宿主", "versions", "hosts", "dsh-"], what: "版本数" });
  if (sharedFiles) need.push({ n: sharedFiles, alts: ["个共用文件", "shared files", "项共用"], what: "共用文件数" });
  if (variantCount) need.push({ n: variantCount, alts: ["变体", "variants"], what: "变体数" });
  // tar 项数在组 4 里是局部变量，这里各自重算一次（包只有几百 KB，值得）。
  const tarNums = [];
  try {
    if (multiTgz) tarNums.push(tarEntries(join(releaseDir, multiTgz)).entries.length);
    if (matrixPackages.length && matrixPackages[0].tgz) {
      const tp = tgzAbs(matrixPackages[0].tgz);
      if (existsSync(tp)) tarNums.push(tarEntries(tp).entries.length);
    }
  } catch {
    /* 读不出就不强求这一条 */
  }
  for (const n of new Set(tarNums)) need.push({ n, alts: ["项", "entries"], what: "tar 项数" });
  for (const want of need) {
    const hit = want.alts.some((alt) => all.includes(String(want.n) + " " + alt) || all.includes(String(want.n) + alt) || all.includes(String(want.n).replace(/\B(?=(\d{3})+(?!\d))/g, ",") + " " + alt));
    if (!hit) bad(r, "所有文档里都找不到「" + want.n + " " + want.alts[0] + "」——" + want.what + "被删掉了，判据会静默通过（真空绿）");
  }
  // /armor2/verify 的条数由 index.js 的 checks 数组决定，文档里写的必须等于它。
  let checkCount = null;
  try {
    const idx = readFileSync(abs("bundle", "index.js"), "utf8");
    const start = idx.indexOf("const checks = [");
    if (start >= 0) {
      const end = idx.indexOf("\n    ];", start);
      const seg = idx.slice(start, end > start ? end : start + 20000);
      checkCount = (seg.match(/name:\s*"/g) || []).length;
    }
  } catch {
    /* 读不到就不判这一项 */
  }
  if (checkCount === null) {
    skipped(r, "verify 项数：读不到 bundle/index.js 的 checks 数组");
  } else {
    let seenVerify = 0;
    for (const doc of NUM_DOCS) {
      const lines = docLines.get(doc);
      if (!lines) continue;
      for (const line of lines) {
        // 只认紧跟 verify 的数：同一行里还有「另一张表 14 项」这类别的语境，
        // 拿整行任意「N 项」去比会把正确写法判成错。
        for (const m of line.text.matchAll(/verify[^\n]{0,12}?(\d+)\s*项/g)) {
          seenVerify += 1;
          if (Number(m[1]) !== checkCount) {
            bad(r, doc + ":" + line.no + " 写「" + m[0].trim() + "」→ /armor2/verify 实际返回 " + checkCount + " 项（index.js 的 checks 数组）");
          }
        }
        for (const m of line.text.matchAll(/verify[^\n]{0,8}?(\d+)\s*\/\s*(\d+)/g)) {
          seenVerify += 1;
          if (Number(m[1]) !== checkCount || Number(m[2]) !== checkCount) {
            bad(r, doc + ":" + line.no + " 写「" + m[0].trim() + "」→ /armor2/verify 实际 " + checkCount + "/" + checkCount);
          }
        }
      }
    }
    if (!seenVerify) bad(r, "没有一处文档写着 verify 的项数 —— 这一项无从核对（真空绿）");
    r.detail = "verify " + checkCount + " 项 · 文档 " + seenVerify + " 处声明 · 必现数 " + need.length + " 条";
  }
}

/* ── 输出 ───────────────────────────────────────────────────────────── */
console.log("docs-counts :: 文档写死的计数与体积 ↔ 磁盘实物\n");
for (const r of results) {
  const mark = r.ok === null ? "–" : r.ok ? "✓" : "✗";
  console.log("  " + mark + " " + pad(r.id, 3) + pad(r.name, 16) + r.detail);
}
for (const s of skips) console.log("\n  · SKIP " + s);

if (problems.length) {
  console.log("\n违反项（文档里的现值 → 磁盘实测应为值）：");
  for (const p of problems) console.log("  - " + p);
  console.log("\nDOCS-COUNTS-FAIL（" + problems.length + " 项）");
  process.exit(1);
}
if (skips.length) {
  // 有 SKIP 就说明这一轮没有验证全部条目：说「全部等于磁盘实物」是假话。
  console.log("\nDOCS-COUNTS-SKIP（" + (results.length - skips.length) + " 组通过，" + skips.length + " 组未验证：" + skips.length + " 条 SKIP）");
  process.exit(0);
}
console.log("\nDOCS-COUNTS-OK（文档里的计数与体积全部等于磁盘实物）");
