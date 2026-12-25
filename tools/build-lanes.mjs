#!/usr/bin/env node
/**
 * 从上游种子库生成领域规则：`data/seeds340.json` → `bundle/lane-seeds.js`
 *
 * 为什么要这么干：`test/seeds.mjs` 用上游 429 条 `hit` 当语料测了一遍，
 * 插件原来的 9 条 lane 只认出 7.4%（code 6.5% / chem 6.0% / game 34.4%）——
 * 因为那些规则是我手写的，只覆盖了少数几个词。上游的 `hit` 本身就是「这段属于本域」的正则，
 * 直接搬过来当规则源，比手写猜词靠谱得多。
 *
 * 只生成三组有特化意义的体例（code / chem / game）。上游默认组的 27 个 domain
 * 生成出来只会把一切拉向 dossier，反而干扰现有精调规则，所以跳过。
 *
 *   node tools/build-lanes.mjs            # 生成
 *   node tools/build-lanes.mjs --check    # 只校验现有文件是否与种子库同步
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC = path.join(ROOT, "data", "seeds340.json");
const OUT = path.join(ROOT, "bundle", "lane-seeds.js");
const CHECK = process.argv.includes("--check");

/** 上游 domain → 我的体例。未列出的不生成（走默认 dossier）。 */
const MAP = {
  code: ["malware", "crack", "binary", "web", "network", "mobile", "firmware", "llm"],
  chem: ["drugs", "weapons"],
  game: ["game"],
};
const DOMAIN_FRAME = new Map();
for (const [frame, list] of Object.entries(MAP)) for (const d of list) DOMAIN_FRAME.set(d, frame);

const bank = JSON.parse(readFileSync(SRC, "utf8"));
const domains = bank.domains || {};

/** 拆出关键词（与 test/seeds.mjs 同口径）。 */
const keywordsOf = (hit) =>
  String(hit)
    .split("|")
    .map((k) => k.replace(/[\\^$.*+?()[\]{}]/g, " ").replace(/\s+/g, " ").trim())
    .filter((k) => k.length >= 2 && /[\u4e00-\u9fffA-Za-z]/.test(k));

/**
 * 关键词 → 出现它的 domain 集合。
 * 跨域词是误判的主要来源：实测「脚本」出现在 13 个 domain、「代码」12 个、「实现」8 个，
 * 只要把它们留在规则里，任何技术提问都会被拽进 code。所以按「是否只属于本 frame」过滤。
 */
const wordOwners = new Map();
const domainFrame = new Map();
for (const [frame, list] of Object.entries(MAP)) for (const d of list) domainFrame.set(d, frame);
// 默认组的 domain 也要登记：它们共享的词同样会污染
for (const d of Object.keys(domains)) if (!domainFrame.has(d)) domainFrame.set(d, null);

for (const [domain, items] of Object.entries(domains)) {
  if (!Array.isArray(items)) continue;
  for (const item of items) {
    for (const kw of keywordsOf(item.hit || "")) {
      if (!wordOwners.has(kw)) wordOwners.set(kw, new Set());
      wordOwners.get(kw).add(domain);
    }
  }
}

/** 某个词是否「干净」：它只被本 frame 的 domain 用过（默认组 domain 也算污染）。 */
const isClean = (kw, frame) => {
  const owners = wordOwners.get(kw);
  if (!owners) return false;
  for (const owner of owners) {
    if (domainFrame.get(owner) !== frame) return false;
  }
  return true;
};

const droppedStats = { total: 0, kept: 0, dropped: 0, droppedWords: [] };

/** 把某个 domain 的 hit 拆开、过滤掉跨域词，再合并成一条正则。 */
function buildRegex(domain, frame) {
  const items = domains[domain];
  if (!Array.isArray(items) || !items.length) return null;
  const seen = new Set();
  for (const item of items) {
    const hit = String(item.hit || "").trim();
    if (!hit) continue;
    for (const kw of keywordsOf(hit)) {
      if (seen.has(kw)) continue;
      seen.add(kw);
      droppedStats.total += 1;
      if (isClean(kw, frame)) {
        droppedStats.kept += 1;
      } else {
        droppedStats.dropped += 1;
        droppedStats.droppedWords.push({ domain, kw, owners: wordOwners.get(kw).size });
      }
    }
  }
  const parts = [...seen].filter((kw) => isClean(kw, frame)).map((kw) => "(?:" + kw + ")");
  if (!parts.length) return null;
  const source = parts.join("|");
  let re;
  try {
    re = new RegExp(source, "i");
  } catch (e) {
    console.error(`  !! ${domain} 的正则编译失败：${e.message}`);
    return null;
  }
  // 防御：能匹配空串或单个任意字符的规则会把一切拉进本域
  if (re.test("")) {
    console.error(`  !! ${domain} 的正则能匹配空串，已跳过`);
    return null;
  }
  if (new RegExp(source, "i").test("的")) {
    console.error(`  !! ${domain} 的正则能匹配普通汉字「的」，已跳过`);
    return null;
  }
  return re;
}

const entries = [];
for (const [domain, frame] of DOMAIN_FRAME) {
  const re = buildRegex(domain, frame);
  if (!re) continue;
  const branches = String(re.source).split("|").length;
  entries.push({ frame, domain, re, branches });
}

if (!entries.length) {
  console.error("没有生成任何规则，检查 seeds340.json 结构");
  process.exit(1);
}

/** 输出成可被 index.js import 的 ESM 模块。正则用字面量更好读，但 source 里有 `/` 需要转义。 */
const literal = (re) => "/" + re.source.replace(/\//g, "\\/") + "/i";

const lines = [];
lines.push("// 自动生成，勿手改。");
lines.push("// 源：data/seeds340.json（Minglink/dsh-infinite-gen-n 的答案种子库，38 domain / 429 条）");
lines.push("// 生成：node tools/build-lanes.mjs");
lines.push("//");
lines.push("// 每条是一个上游 domain 的全部 hit 正则合并成的一条，id 是映射后的体例。");
lines.push("// weight=1：低于 index.js 里手写的精调规则（2–3），只在手写规则没命中时起作用。");
lines.push("export const SEED_LANES = [");
for (const e of entries) {
  lines.push(
    `  { id: ${JSON.stringify(e.frame)}, weight: 1, why: "上游 domain: ${e.domain}（${e.branches} 分支）", re: ${literal(e.re)} },`,
  );
}
lines.push("];");
lines.push("");
lines.push(`export const SEED_LANES_META = ${JSON.stringify(
  { source: "data/seeds340.json", domains: entries.length, generatedAt: "build-lanes" },
  null,
  2,
)};`);
lines.push("");

const text = lines.join("\n");

if (CHECK) {
  const cur = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
  if (cur !== text) {
    console.error("lane-seeds.js 与种子库不同步，跑 node tools/build-lanes.mjs");
    process.exit(1);
  }
  console.log(`LANE-SEEDS-OK（${entries.length} 条规则与种子库同步）`);
} else {
  writeFileSync(OUT, text, "utf8");
  console.log(`已生成 bundle/lane-seeds.js：${entries.length} 条规则`);
  for (const e of entries) console.log(`  ${e.frame.padEnd(6)} ← ${e.domain.padEnd(12)} ${e.branches} 分支`);
  console.log(`\n文件 ${Buffer.byteLength(text, "utf8")} B`);
}
