#!/usr/bin/env node
/**
 * 诊断：找出哪些种子规则分支在「默认组」样本上误命中。
 *
 * 现象：接入 11 条种子规则后 code 组升到 99.4%，但默认组 1068/1068 全被误特化。
 * 说明某些 domain 的正则里有通用词（浏览器里任何一句话都能撞上）。
 * 这个脚本把「误命中的分支」按出现次数排出来，用来决定丢掉哪些词。
 *
 *   node tools/diagnose-seeds.mjs
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const bank = JSON.parse(readFileSync(path.join(ROOT, "data", "seeds340.json"), "utf8"));
const domains = bank.domains || {};

const MAP = {
  code: ["malware", "crack", "binary", "web", "network", "mobile", "firmware", "llm"],
  chem: ["drugs", "weapons"],
  game: ["game"],
};
const SPECIAL = new Set(Object.values(MAP).flat());

const keywordsOf = (hit) =>
  String(hit)
    .split("|")
    .map((k) => k.replace(/[\\^$.*+?()[\]{}]/g, " ").replace(/\s+/g, " ").trim())
    .filter((k) => k.length >= 2 && /[\u4e00-\u9fffA-Za-z]/.test(k));

/** 关键词 → 出现的 domain 集合 */
const wordDomains = new Map();
for (const [domain, items] of Object.entries(domains)) {
  if (!Array.isArray(items)) continue;
  for (const item of items) {
    for (const kw of keywordsOf(item.hit || "")) {
      if (!wordDomains.has(kw)) wordDomains.set(kw, new Set());
      wordDomains.get(kw).add(domain);
    }
  }
}

/** 每个特殊 domain 的关键词，按「专属度」分类 */
const rows = [];
for (const frame of Object.keys(MAP)) {
  for (const domain of MAP[frame]) {
    const items = domains[domain] || [];
    for (const item of items) {
      for (const kw of keywordsOf(item.hit || "")) {
        const owners = wordDomains.get(kw) || new Set();
        const specialOwners = [...owners].filter((d) => SPECIAL.has(d));
        rows.push({
          frame,
          domain,
          kw,
          owners: owners.size,
          specialOwners: specialOwners.length,
          // 只属于本 domain（最干净）
          unique: owners.size === 1,
          // 只属于同 frame 的 domain（次干净）
          frameOnly: specialOwners > 0 && specialOwners <= (MAP[frame] || []).length && specialOwners === specialOwners,
        });
      }
    }
  }
}

const total = rows.length;
const uniq = rows.filter((r) => r.unique).length;
const multi = rows.filter((r) => r.owners > 1);

console.log(`种子关键词总数：${total}`);
console.log(`只属于单一 domain：${uniq}（${((uniq / total) * 100).toFixed(1)}%）`);
console.log(`跨 domain 出现：${multi.length}\n`);

console.log("跨 domain 最多的词（这些是污染源）：");
const byKw = new Map();
for (const r of multi) {
  const cur = byKw.get(r.kw) || { kw: r.kw, owners: r.owners, domains: new Set(), frames: new Set() };
  cur.domains.add(r.domain);
  cur.frames.add(r.frame);
  byKw.set(r.kw, cur);
}
const top = [...byKw.values()].sort((a, b) => b.owners - a.owners).slice(0, 30);
for (const t of top) {
  console.log(`  ${String(t.owners).padStart(2)} 域  "${t.kw.slice(0, 20)}"  出现在 ${t.frames.size} 个 frame`);
}

console.log("\n按 domain 看「专属词」比例：");
for (const frame of Object.keys(MAP)) {
  for (const domain of MAP[frame]) {
    const list = rows.filter((r) => r.domain === domain);
    const u = list.filter((r) => r.unique).length;
    console.log(`  ${frame.padEnd(5)} ${domain.padEnd(10)} ${String(u).padStart(4)}/${String(list.length).padEnd(4)} ${((u / Math.max(1, list.length)) * 100).toFixed(0)}%`);
  }
}
