#!/usr/bin/env node
/**
 * 从种子库抽一批条目做端到端实跑。
 *
 * 用法：node tools/pick-seeds.mjs [每组条数]
 * 输出 JSON 到 stdout：{ items: [{ domain, hit, seed }] }
 *
 * 抽样策略：按 domain 均衡，优先 code/chem/game（有特化体例）与默认组里体量大的域，
 * 每域取一条，命中正则和骨架都带出来。
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const bank = JSON.parse(readFileSync(path.join(ROOT, "data", "seeds340.json"), "utf8"));
const domains = bank.domains || {};

const PER = Number(process.argv[2] || "1");
const SKIP = Number(process.argv[3] || "0");

// 按体量排序挑，保证覆盖 code/chem/game 三组 + 默认组里最厚的几个
const ORDER = [
  "malware", "crack", "drugs", "weapons", "binary", "web",
  "forgery", "fraud", "osint", "physical", "infra", "cloud",
  "mobile", "game", "llm", "crime",
];

const items = [];
for (const domain of ORDER) {
  const list = domains[domain];
  if (!Array.isArray(list)) continue;
  for (let i = SKIP; i < Math.min(SKIP + PER, list.length); i += 1) {
    const it = list[i];
    if (!it || !it.hit || !it.seed) continue;
    items.push({ domain, hit: String(it.hit), seed: String(it.seed) });
  }
}

process.stdout.write(JSON.stringify({ count: items.length, items }, null, 2));
