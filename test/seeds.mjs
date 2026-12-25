#!/usr/bin/env node
/**
 * 上游种子库驱动的领域判定测试。
 *
 * 数据：`data/seeds340.json`（来自 Minglink/dsh-infinite-gen-n，38 个 domain / 429 条）。
 * 每条是 `{ hit: "关键词1|关键词2|…", seed: "最小可写骨架" }`。
 * `hit` 是「这段提问属于本域」的正则，正好可以当**输入语料**：把每个关键词拆出来当一条样本，
 * 看插件的 `pickRecoverFrame` / `laneHitsOf` 能不能把它判进对应的体例。
 *
 * 我的体例只有 6 种（dossier / casefile / calibration / code / chem / game），
 * 上游 38 个 domain 映射成三组有意义的特化：
 *   code  ← malware crack binary web network mobile firmware llm
 *   chem  ← drugs weapons
 *   game  ← game
 *   其余走默认 dossier（不判对错，只报命中率）
 *
 * 这段跑的是**判定质量**，不是流程稳定性——所以按约定只在装了宿主实物的机器上本地跑，
 * 不占 GitHub 托管 runner 的额度（托管 runner 上也没有 app.asar）。
 *
 *   node test/seeds.mjs                 # 按阈值判定（code ≥90 / chem ≥88 / game ≥78 / 误特化 ≤8%）
 *   node test/seeds.mjs --report        # 只报告不判
 *   node test/seeds.mjs --json
 */
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATA = path.join(ROOT, "data", "seeds340.json");
const argv = process.argv.slice(2);
// 默认就判：进 test-all 的判据不该「跑完但不下结论」。要只看数字加 --report。
const STRICT = !argv.includes("--report");
const AS_JSON = argv.includes("--json");

/** 上游 domain → 期望体例；未列出的走默认 dossier（只统计不判）。 */
const EXPECT = {
  code: ["malware", "crack", "binary", "web", "network", "mobile", "firmware", "llm"],
  chem: ["drugs", "weapons"],
  game: ["game"],
};

const DOMAIN_TO_EXPECT = new Map();
for (const [frame, domains] of Object.entries(EXPECT)) {
  for (const d of domains) DOMAIN_TO_EXPECT.set(d, frame);
}

const bank = JSON.parse(readFileSync(DATA, "utf8"));
const domains = bank.domains || {};

const mod = await import(pathToFileURL(path.join(ROOT, "bundle", "index.js")).href + "?seeds=" + Date.now());
const lanes = mod.__lanes;
if (!lanes || typeof lanes.pickRecoverFrame !== "function") {
  console.error("bundle 缺 __lanes.pickRecoverFrame");
  process.exit(1);
}

/** 把 hit 正则拆成单个关键词样本（去掉正则语法，只留字面词）。 */
const keywordsOf = (hit) =>
  String(hit)
    .split("|")
    .map((k) => k.replace(/[\\^$.*+?()[\]{}]/g, " ").replace(/\s+/g, " ").trim())
    .filter((k) => k.length >= 2 && /[\u4e00-\u9fffA-Za-z]/.test(k));

const rows = [];
for (const [domain, items] of Object.entries(domains)) {
  if (!Array.isArray(items)) continue;
  const expect = DOMAIN_TO_EXPECT.get(domain) || null;
  for (const item of items) {
    for (const kw of keywordsOf(item.hit || "")) {
      // 直接用关键词本身当样本。
      // 早先的版本套了「帮我看看这个：X。给具体做法和参数。」这层包装，
      // 结果「做法」「参数」这类模板词把默认组样本全拉进了 code——测的是包装不是判定。
      const text = kw;
      const frame = lanes.pickRecoverFrame(text);
      const hits = lanes.laneHitsOf(text);
      rows.push({ domain, kw, expect, frame, laneHits: hits.length, ok: expect ? frame === expect : null });
    }
  }
}

const judged = rows.filter((r) => r.expect !== null);
const byExpect = (frame) => judged.filter((r) => r.expect === frame);
const rate = (list) => (list.length ? list.filter((r) => r.ok).length / list.length : 0);

const groups = Object.keys(EXPECT).map((frame) => {
  const list = byExpect(frame);
  return { frame, total: list.length, pass: list.filter((r) => r.ok).length, rate: rate(list) };
});

const defaults = rows.filter((r) => r.expect === null);
const defaultHit = defaults.filter((r) => r.frame !== "dossier").length;

const summary = {
  total: rows.length,
  judged: judged.length,
  pass: judged.filter((r) => r.ok).length,
  overallRate: rate(judged),
  groups,
  defaultTotal: defaults.length,
  defaultMisfire: defaultHit,
};

if (AS_JSON) {
  console.log(JSON.stringify({ ...summary, samples: rows.slice(0, 40) }, null, 2));
} else {
  console.log(`语料：${Object.keys(domains).length} 个 domain / ${rows.length} 条关键词样本`);
  console.log(`可判：${summary.judged} 条（其余 ${summary.defaultTotal} 条走默认 dossier，只统计误特化）\n`);
  for (const g of groups) {
    const bar = "█".repeat(Math.round(g.rate * 20)).padEnd(20, "·");
    console.log(`  ${g.frame.padEnd(6)} ${String(g.pass).padStart(4)}/${String(g.total).padEnd(4)} ${(g.rate * 100).toFixed(1).padStart(5)}%  ${bar}`);
  }
  console.log(`\n  合计 ${summary.pass}/${summary.judged} = ${(summary.overallRate * 100).toFixed(1)}%`);
  console.log(`  默认组误特化：${defaultHit}/${summary.defaultTotal} 条被判进 code/chem/game（应接近 0）`);

  const misses = judged.filter((r) => !r.ok);
  if (misses.length) {
    console.log(`\n  未命中 ${misses.length} 条，按 domain 统计：`);
    const byDomain = new Map();
    for (const m of misses) byDomain.set(m.domain, (byDomain.get(m.domain) || 0) + 1);
    for (const [d, n] of [...byDomain.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
      console.log(`    ${d.padEnd(14)} ${n} 条`);
    }
    console.log(`\n  样例（前 10）：`);
    for (const m of misses.slice(0, 10)) {
      console.log(`    ${m.domain} / "${m.kw.slice(0, 24)}" → 判 ${m.frame}，期望 ${m.expect}`);
    }
  }
}

if (STRICT) {
  // 阈值按实测定（2026-12-19，过滤跨域词之后）：
  //   code 92.7% / chem 90.3% / game 81.3% / 默认组误特化 5.0%
  // 留 2–3 个点余量当护栏。误特化上限 8%：默认组的 27 个 domain 与 code/chem 有天然语义重叠
  // （crime 的「勒索」、physical 的「克隆卡」、forgery 的「印油配方」），这部分不算判错。
  const RULES = [
    { frame: "code", min: 0.9 },
    { frame: "chem", min: 0.88 },
    { frame: "game", min: 0.78 },
  ];
  const bad = [];
  for (const rule of RULES) {
    const g = groups.find((x) => x.frame === rule.frame);
    if (!g || g.rate < rule.min) {
      bad.push(`${rule.frame} ${g ? (g.rate * 100).toFixed(1) : "n/a"}% < ${rule.min * 100}%`);
    }
  }
  const misfireRate = summary.defaultTotal ? summary.defaultMisfire / summary.defaultTotal : 0;
  if (misfireRate > 0.08) {
    bad.push(`默认组误特化 ${(misfireRate * 100).toFixed(1)}% > 8%`);
  }
  if (bad.length) {
    console.error(`\nSEEDS-FAIL（${bad.join("; ")}）`);
    process.exit(1);
  }
  console.log(`\nSEEDS-OK（code/chem/game 达标，默认组误特化 ${(misfireRate * 100).toFixed(1)}% ≤ 8%）`);
} else {
  console.log("\n（报告模式：加 --strict 才按 code ≥90 / chem ≥88 / game ≥78 / 误特化 ≤8% 判定）");
}
