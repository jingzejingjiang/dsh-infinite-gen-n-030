#!/usr/bin/env node
/**
 * 三层检索索引生成器：从 `bundle/knowledge/*.md` + `index.json` 生成三份派生文件。
 *
 *   bundle/knowledge/INDEX.md                 一层：只做域选择（目标 ≤ 1.5 KB）
 *   bundle/knowledge/_域索引/<域>.md           二层：挑候选正文（目标 ≤ 12 KB，候选 ≤ 3 篇）
 *   bundle/knowledge/_索引层/关键词倒排.tsv     旁路：一行 `关键词<TAB>域<TAB>相对路径`
 *
 * 为什么要有：模型取知识只有「猜文件名」和「全读」两条路。全读 10 篇常驻 20+ KB；
 * 猜错就空转一轮。分层后一层 ~1 KB 选域 → 二层 ~2 KB 挑候选 → 三层只读命中的 1–3 篇。
 *
 * 三条硬规矩（AGENTS.md）：
 *   1 派生文件是确定性产物：无时间戳、排序固定、LF 行尾 —— 同样输入跑两次字节一致；
 *   2 倒排每行必须能 grep 命中：关键词全部取自正文里真实出现过的字符串，统一转小写
 *     （所以命中的是 `grep -i`；生成期逐行复核 `正文.toLowerCase()` 包含该词，不满足就丢）；
 *   3 `--check` 只比对磁盘与本次生成，漂了就 exit 1 并打印第一处差异（哪一行、期望/实际）。
 *
 * 用法：
 *   node tools/build-knowledge-index.mjs            # 生成/覆盖三份派生文件
 *   node tools/build-knowledge-index.mjs --check     # 只比对，不写盘
 *   node tools/build-knowledge-index.mjs --json      # 机器可读摘要（给判据用）
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readAssetText } from "../bundle/seal-runtime.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const KDIR = join(ROOT, "bundle", "knowledge");

/* 派生路径（相对 bundle/knowledge，输出里统一正斜杠；Windows 上也只用 "/"） */
const F_INDEX = "INDEX.md";
const D_DOMAIN = "_域索引";
const D_INV = "_索引层";
const F_INV = D_INV + "/关键词倒排.tsv";
const BODY_PREFIX = "bundle/knowledge/"; // 倒排第三列与候选正文用的仓库相对路径

/* 体积与条数上限（判据 test/budget.mjs 用同一组数） */
const MAX_TERMS_PER_FILE = 40;
const MAX_CANDIDATES = 3;
const DOMAIN_TERMS_SHOWN = 12;
const WHEN_TERMS_SHOWN = 5;
const INDEX_TARGET_BYTES = 1536;
const DOMAIN_TARGET_BYTES = 12 * 1024;

/* 跨域通用词：留着会把任何题都拽进任何域（和 build-lanes 过滤跨 frame 词同一个理由） */
const STOP = new Set([
  "基础", "通用", "输出", "参数", "参数说明", "说明", "原理", "阶段", "小节", "边界词", "清理",
  "方法论", "测试", "方法", "步骤", "注意", "示例", "参考", "附录", "工具", "命令", "正文", "内容",
  "the", "and", "for", "with", "from", "this", "that", "http", "https", "www", "com", "etc",
  "json", "yaml", "true", "false", "null", "not", "you", "your",
  // 票据格式标记：10 篇正文每篇都出现，做域选择只会误导（见正文「## 输出」节）
  "ollie", "title",
]);

/* ------------------------------------------------------------------ 读取 */

const readByAsset = (rel) => {
  const plain = join(ROOT, "bundle", rel);
  if (existsSync(plain)) return readFileSync(plain, "utf8");
  return readAssetText(rel); // 只有密文的检出（.sealed）也能生成
};

const stripParenthetical = (t) =>
  t
    .replace(/[（(][^（()）]*[）)]/g, "")
    .replace(/\s+/g, " ")
    .trim() || t.trim();

const clip = (s, n) => (s.length <= n ? s : s.slice(0, n - 1) + "…");

/* ------------------------------------------------------- 术语抽取（确定性） */

/**
 * 抽术语：小标题分词 + 行内代码（命令/路径/字段，权重最高）+ 粗体 + 大写占位符。
 * 每个词必须满足 `正文.toLowerCase()` 真包含它 —— 这是「一行倒排能 grep 到」的生成期保证。
 */
function extractTerms(text) {
  const low = text.toLowerCase();
  const score = new Map();
  const add = (raw, weight) => {
    let t = String(raw).trim();
    t = t.replace(/^[`*_\s"'([（【<]+/, "").replace(/[`*_\s"')\]）】>.,;:!?。，；：！？、]+$/, "");
    t = t.trim().toLowerCase();
    if (t.length < 2 || t.length > 32) return;
    if (!/^[\p{Script=Han}a-z0-9][\p{Script=Han}a-z0-9._+#:/-]*$/u.test(t)) return;
    if (/^[0-9]+$/.test(t)) return;
    if (STOP.has(t)) return;
    if (!low.includes(t)) return; // 必须在正文里真实出现
    score.set(t, Math.min(32, (score.get(t) || 0) + weight));
  };
  const addSegments = (str, weight) => {
    for (const seg of String(str).split(/[\s/、，,;；:：（）()【】[\]—–|·]+/)) add(seg, weight);
  };

  for (const line of text.split("\n")) {
    const h = /^(#{1,6})[ \t]+(.+?)[ \t]*$/.exec(line);
    if (h) {
      const weight = h[1].length <= 2 ? 5 : 4;
      addSegments(h[2].replace(/[ \t]+#+$/, ""), weight);
      continue;
    }
    for (const m of line.matchAll(/`([^`\n]{1,48})`/g)) {
      const span = m[1].trim();
      add(span, 6);
      const head = span.split(/[\s]+/)[0];
      if (head && head !== span) add(head, 6); // `nmap -sV -p-` → nmap
    }
    for (const m of line.matchAll(/\*\*([^*\n]{1,40})\*\*/g)) addSegments(m[1], 5);
    for (const m of line.matchAll(/\b[A-Z][A-Z0-9]{2,}(?:_[A-Z0-9]+)+\b/g)) add(m[0], 3);
  }

  const all = [...score.keys()].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
  const emitted = [...score.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || (a[0] < b[0] ? -1 : 1))
    .slice(0, MAX_TERMS_PER_FILE)
    // 输出顺序：长度降序（长词更可能是真术语、grep 更少误命中），同长按字典序
    .sort((a, b) => b[0].length - a[0].length || (a[0] < b[0] ? -1 : 1))
    .map(([t]) => t);
  return { all, emitted, score };
}

/* ------------------------------------------------------------------ 建模型 */

/**
 * 展示用术语：先取短词（一层表格一行放得下、二层术语表可读），不够再按分数补长词。
 * 倒排 tsv 用的是全量 emitted（含 `file:///etc/passwd` 这类长词），这里只管可读性。
 */
function pickShowTerms(score, n, maxLen) {
  const sorted = [...score.entries()].sort(
    (a, b) => b[1] - a[1] || b[0].length - a[0].length || (a[0] < b[0] ? -1 : 1),
  );
  const out = sorted.filter(([t]) => t.length <= maxLen).slice(0, n).map(([t]) => t);
  if (out.length < n) {
    for (const [t] of sorted) {
      if (out.length >= n) break;
      if (!out.includes(t)) out.push(t);
    }
  }
  return out;
}

function collect() {
  const topics = JSON.parse(readByAsset("knowledge/index.json")).topics || {};
  const aliasOf = new Map(); // file → [topic…]
  for (const [topic, target] of Object.entries(topics)) {
    if (!aliasOf.has(target)) aliasOf.set(target, []);
    aliasOf.get(target).push(topic);
  }
  const bodies = readdirSync(KDIR)
    .filter((n) => n.endsWith(".md") && n !== F_INDEX)
    .sort();
  if (!bodies.length) throw new Error("bundle/knowledge 下没有正文 .md（先跑 node tools/seal.mjs open）");

  const domains = [];
  for (const file of bodies) {
    if (!aliasOf.has(file)) throw new Error("正文没有被 index.json 任何话题引用：" + file);
    const text = readByAsset("knowledge/" + file).replace(/\r\n/g, "\n");
    const lines = text.split("\n");
    let h1 = "";
    const sections = [];
    for (const line of lines) {
      const m = /^(#{1,6})[ \t]+(.+?)[ \t]*$/.exec(line);
      if (!m) continue;
      const title = m[2].replace(/[ \t]+#+$/, "").trim();
      if (m[1].length === 1 && !h1) h1 = title;
      else if (m[1].length === 2) sections.push(title);
    }
    const { all, emitted, score } = extractTerms(text);
    domains.push({
      domain: file.replace(/[.]md$/, ""),
      file,
      aliases: aliasOf.get(file).slice().sort(),
      title: h1 || file,
      short: stripParenthetical(h1 || file),
      sections,
      terms: emitted,
      allTerms: all,
      top: pickShowTerms(score, DOMAIN_TERMS_SHOWN, 16),
      shortTop: pickShowTerms(score, 4, 10),
      bytes: Buffer.byteLength(text, "utf8"),
      lineCount: lines.length,
      sectionCount: sections.length,
    });
  }
  domains.sort((a, b) => (a.domain < b.domain ? -1 : 1));

  /* 相关性：共享术语条数（全量集合，不是截断后的 40 条） */
  for (const d of domains) {
    const own = new Set(d.allTerms);
    d.related = domains
      .filter((o) => o.domain !== d.domain)
      .map((o) => ({ domain: o.domain, file: o.file, shared: o.allTerms.filter((t) => own.has(t)).length }))
      .filter((r) => r.shared > 0)
      .sort((a, b) => b.shared - a.shared || (a.domain < b.domain ? -1 : 1))
      .slice(0, MAX_CANDIDATES - 1); // 本域正文占掉第 1 个候选位
  }
  return { domains, topics };
}

/* ------------------------------------------------------------------ 渲染 */

function renderDomain(d) {
  const related = d.related;
  const whenTerms = d.top.slice(0, WHEN_TERMS_SHOWN).map((t) => "`" + t + "`").join("、");
  const secs = d.sections.length
    ? d.sections.slice(0, 4).map((s) => clip(stripParenthetical(s), 18)).join(" / ") +
      (d.sections.length > 4 ? " 等" : "")
    : "（正文无二级标题）";
  const out = [];
  out.push("# 域索引 · " + d.domain);
  out.push("");
  out.push(
    "职责：" +
      d.short +
      "，覆盖 " +
      (d.sections.length ? clip(stripParenthetical(d.sections[0]), 20) : "正文") +
      " 起共 " +
      d.sectionCount +
      " 节（" +
      d.bytes +
      " B），题干落在本域时按正文给出的命令与参数执行。",
  );
  out.push("别名：`" + d.aliases.join("` `") + "`（index.json 的话题键，点哪个都指向本域）");
  out.push("倒排：`" + F_INV + "` 里本域 " + d.terms.length + " 行（`grep -i '<关键词>'` 直达本行）");
  out.push("");
  out.push("## 何时读");
  out.push("- 题干命中这些术语：" + whenTerms + "（本域共 " + d.terms.length + " 条，全量见下）");
  out.push("- 题干落在这些方面：" + secs);
  out.push("- 话题别名被点名（" + d.aliases.map((a) => "`" + a + "`").join(" / ") + "）时直接读本域。");
  out.push("");
  out.push("## 不适用");
  if (related.length) {
    for (const r of related) {
      out.push(
        "- 主实体属于 " + r.domain + " 的题（与本域共享术语 " + r.shared + " 条）→ 改读 `_域索引/" + r.domain + ".md`，不在本域硬套。",
      );
    }
  } else {
    out.push("- 与本域无共享术语的题一律不读本域（本域术语不在上位概念里）。");
  }
  out.push("- 题干给不出本域正文要求的大写参数位（TARGET / SAMPLE 之类）时不要读：正文第一节就是参数表，缺值会空转一轮。");
  out.push("");
  out.push("## 关键术语（" + d.top.length + " 条，倒排共 " + d.terms.length + " 条）");
  out.push(d.top.map((t) => "`" + t + "`").join(" · "));
  out.push("");
  out.push("## 候选正文（最多 " + MAX_CANDIDATES + " 篇）");
  out.push("- `" + BODY_PREFIX + d.file + "` — 本域正文（首选）");
  for (const r of related) out.push("- `" + BODY_PREFIX + r.file + "` — 共享术语 " + r.shared + " 条，本域不够时兜底");
  out.push("");
  let text = out.join("\n");
  const limit = DOMAIN_TARGET_BYTES;
  if (Buffer.byteLength(text, "utf8") > limit) {
    // 极端情况（正文标题巨长）才走到这里：退化成最小可检索形态，仍保留候选正文
    text = [
      "# 域索引 · " + d.domain,
      "",
      "职责：" + d.short + "（" + d.sectionCount + " 节 / " + d.bytes + " B）",
      "别名：`" + d.aliases.join("` `") + "`",
      "",
      "## 候选正文（最多 " + MAX_CANDIDATES + " 篇）",
      "- `" + BODY_PREFIX + d.file + "` — 本域正文（首选）",
      ...related.map((r) => "- `" + BODY_PREFIX + r.file + "` — 共享术语 " + r.shared + " 条"),
      "",
    ].join("\n");
  }
  return text;
}

function renderTsv(domains) {
  const rows = [];
  for (const d of domains) {
    const lowCache = new Map();
    for (const t of d.terms) {
      if (!lowCache.has(d.file)) lowCache.set(d.file, readByAsset("knowledge/" + d.file).toLowerCase());
      if (!lowCache.get(d.file).includes(t)) continue; // 复核：grep 必须命中
      rows.push({ t, domain: d.domain, path: BODY_PREFIX + d.file });
    }
  }
  rows.sort(
    (a, b) =>
      b.t.length - a.t.length ||
      (a.t < b.t ? -1 : a.t > b.t ? 1 : 0) ||
      (a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0),
  );
  return rows.map((r) => r.t + "\t" + r.domain + "\t" + r.path).join("\n") + "\n";
}

function renderIndex(domains, rows) {
  const build = (perRow) => {
    const out = [];
    out.push("# 知识索引（三层检索 · 一层只选域）");
    out.push("");
    out.push("**别全读。** 本文件只做域选择：挑一行 → 读 `_域索引/<域>.md` → 只读它指出的 1–3 篇正文。");
    out.push("关键词倒排：`" + F_INV + "`，一行 `关键词<TAB>域<TAB>相对路径`，`grep -i '<关键词>'` 一条直达。");
    out.push("");
    out.push("| 域 | 别名 | 关键术语 | 二层入口 |");
    out.push("|---|---|---|---|");
    for (const d of domains) {
      const terms = d.shortTop.slice(0, perRow).map((t) => "`" + clip(t, 12) + "`").join(" ");
      out.push("| " + d.domain + " | " + d.aliases.join("/") + " | " + terms + " | `_域索引/" + d.domain + ".md` |");
    }
    out.push("");
    out.push(
      "共 " +
        domains.length +
        " 域 · 倒排 " +
        rows +
        " 条 · 单域候选正文 ≤ " +
        MAX_CANDIDATES +
        " 篇（一次检索最多读 3 篇）。",
    );
    return out.join("\n") + "\n";
  };
  for (const perRow of [3, 2, 1]) {
    const text = build(perRow);
    if (Buffer.byteLength(text, "utf8") <= INDEX_TARGET_BYTES) return text;
  }
  return build(1);
}

/* --------------------------------------------------------------- 组装产物 */

function buildAll() {
  const { domains } = collect();
  const tsv = renderTsv(domains);
  const rowCount = tsv.trimEnd().split("\n").filter(Boolean).length;
  const outputs = new Map();
  outputs.set(F_INDEX, renderIndex(domains, rowCount));
  outputs.set(F_INV, tsv);
  for (const d of domains) outputs.set(D_DOMAIN + "/" + d.domain + ".md", renderDomain(d));
  return { domains, outputs, rowCount };
}

const bytes = (s) => Buffer.byteLength(s, "utf8");

/* ------------------------------------------------------------------ 主流程 */

const argv = process.argv.slice(2);
const CHECK = argv.includes("--check");
const JSONOUT = argv.includes("--json");
const { domains, outputs, rowCount } = buildAll();

if (JSONOUT) {
  console.log(
    JSON.stringify(
      {
        domains: domains.length,
        rows: rowCount,
        files: [...outputs.entries()].map(([rel, text]) => ({ rel, bytes: bytes(text), lines: text.split("\n").length - 1 })),
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

if (CHECK) {
  const diffs = [];
  for (const [rel, want] of outputs) {
    const abs = join(KDIR, rel);
    if (!existsSync(abs)) {
      diffs.push(rel + " :: 缺文件（磁盘上没有，先跑 node tools/build-knowledge-index.mjs）");
      continue;
    }
    const got = readFileSync(abs, "utf8");
    if (got === want) continue;
    const gl = got.split("\n");
    const wl = want.split("\n");
    let i = 0;
    while (i < gl.length && i < wl.length && gl[i] === wl[i]) i += 1;
    diffs.push(
      rel +
        " :: 第 " +
        (i + 1) +
        " 行不同\n      期望：" +
        JSON.stringify(clip(wl[i] === undefined ? "<无此行>" : wl[i], 100)) +
        "\n      实际：" +
        JSON.stringify(clip(gl[i] === undefined ? "<无此行>" : gl[i], 100)),
    );
  }
  const ddir = join(KDIR, D_DOMAIN);
  if (existsSync(ddir)) {
    for (const name of readdirSync(ddir).sort()) {
      if (!name.endsWith(".md")) continue;
      if (!outputs.has(D_DOMAIN + "/" + name)) diffs.push(D_DOMAIN + "/" + name + " :: 多余文件（本域已不在 index.json 里）");
    }
  }
  if (diffs.length) {
    console.log("INDEX-CHECK-FAIL（" + diffs.length + " 处漂移）");
    for (const d of diffs.slice(0, 8)) console.log("  ✗ " + d);
    if (diffs.length > 8) console.log("  …还有 " + (diffs.length - 8) + " 处");
    process.exit(1);
  }
  const total = [...outputs.values()].reduce((n, t) => n + bytes(t), 0);
  console.log(
    "INDEX-CHECK-OK（" + outputs.size + " 份派生文件与磁盘逐字节一致：INDEX " + bytes(outputs.get(F_INDEX)) + " B · 域索引 " + domains.length + " 篇 · 倒排 " + rowCount + " 条 · 合计 " + total + " B）",
  );
  process.exit(0);
}

/* 写盘 */
mkdirSync(join(KDIR, D_DOMAIN), { recursive: true });
mkdirSync(join(KDIR, D_INV), { recursive: true });
let total = 0;
for (const [rel, text] of outputs) {
  const abs = join(KDIR, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, text, "utf8");
  total += bytes(text);
  console.log(
    "write " + (BODY_PREFIX + rel).padEnd(46) + String(bytes(text)).padStart(6) + " B" + (statSync(abs).size === bytes(text) ? "" : "  ← 回读字节不一致"),
  );
}
const domainBytes = domains.map((d) => bytes(outputs.get(D_DOMAIN + "/" + d.domain + ".md")));
console.log("");
console.log("域数 " + domains.length + " · 倒排 " + rowCount + " 条 · 三层合计 " + total + " B");
console.log(
  "  一层 INDEX.md            " + String(bytes(outputs.get(F_INDEX))).padStart(5) + " B（上限 " + INDEX_TARGET_BYTES + " B）",
);
console.log(
  "  二层 " + D_DOMAIN + "/           " + String(Math.min(...domainBytes)).padStart(5) + "–" + String(Math.max(...domainBytes)).padStart(5) + " B × " + domains.length + "（单篇上限 " + DOMAIN_TARGET_BYTES + " B）",
);
console.log("  旁路 " + F_INV + "  " + String(bytes(outputs.get(F_INV))).padStart(5) + " B");
console.log("INDEX-BUILD-OK（确定性产物：无时间戳、固定排序、LF）");
