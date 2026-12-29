#!/usr/bin/env node
/**
 * 上游种子库驱动的领域判定测试 —— **三段式：生成器 → 判定器 → 统计器**。
 *
 * 数据：`data/seeds340.json`（来自 Minglink/dsh-infinite-gen-n，38 个 domain / 429 条）。
 * 每条是 `{ hit: "关键词1|关键词2|…", seed: "最小可写骨架" }`。
 * `hit` 是「这段提问属于本域」的正则，正好可以当**输入语料**：把每个关键词拆出来当一条样本，
 * 看插件的 `pickRecoverFrame` / `laneHitsOf` 能不能把它判进对应的体例。
 *
 * 为什么要拆三个进程（吸收 O 站 1040/499 的「裁判与被测分离 + 固定种子」）：
 *   同一进程里既造样本、又判定、又按阈值下结论时，任何一处为了「让数字好看」的改动都会
 *   悄悄渗到另一处 —— 题库历史上就出过「样本被模板词污染，9.7% 改一处跳到 94.9%」这种事，
 *   那次是同一个进程里既生成又判定，根本分不清是判定变好了还是样本变简单了。
 *   现在：
 *     · **生成器**只按固定种子产样本计划（plan.json，**不含期望值**），另把期望值写进 key.json；
 *     · **判定器**只读 plan.json，跑 `pickRecoverFrame`，落 verdicts.json —— 它看不到 key，
 *       也看不到任何阈值，物理上不可能「照着答案判」；
 *     · **统计器**只读 plan + verdicts + key，算比率、对阈值。它不加载 bundle，改不动判定。
 *   三段各自独立进程、各自 exit 0 才算过；任何一段崩了整条链就红。
 *
 * 语料映射（我的体例只有 6 种，上游 38 个 domain 映射成三组有意义的特化）：
 *   code  ← malware crack binary web network mobile firmware llm
 *   chem  ← drugs weapons
 *   game  ← game
 *   其余走默认 dossier（不判对错，只报命中率）
 *
 * 这段跑的是**判定质量**，不是流程稳定性——所以按约定只在装了宿主实物的机器上本地跑，
 * 不占 GitHub 托管 runner 的额度（托管 runner 上也没有 app.asar）。
 *
 *   node test/seeds.mjs                 # 三段全跑，按阈值判定（code ≥90 / chem ≥88 / game ≥78 / 误特化 ≤8%）
 *   node test/seeds.mjs --report        # 只报告不判
 *   node test/seeds.mjs --json
 *   node test/seeds.mjs --seed=123      # 换样本顺序（默认固定 20261229，结果可复现）
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATA = path.join(ROOT, "data", "seeds340.json");
const SELF = fileURLToPath(import.meta.url);

const argv = process.argv.slice(2);
const stage = (argv.find((a) => a.startsWith("--stage=")) || "--stage=orchestrate").split("=")[1];
const STRICT = !argv.includes("--report");
const AS_JSON = argv.includes("--json");
const SEED = (argv.find((a) => a.startsWith("--seed=")) || "--seed=20261229").split("=")[1];
const dirOf = (a) => (a.find((x) => x.startsWith("--dir=")) || "").split("=")[1];
const DIR = dirOf(argv);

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

/** 把 hit 正则拆成单个关键词样本（去掉正则语法，只留字面词）。 */
const keywordsOf = (hit) =>
  String(hit)
    .split("|")
    .map((k) => k.replace(/[\\^$.*+?()[\]{}]/g, " ").replace(/\s+/g, " ").trim())
    .filter((k) => k.length >= 2 && /[\u4e00-\u9fffA-Za-z]/.test(k));

/** 固定种子 PRNG（mulberry32）：同样的 seed 永远给同样的样本顺序。 */
function prng(seedText) {
  let h = 2166136261;
  for (const ch of String(seedText)) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 1) + "\n", "utf8");

/* ---------------- 第一段：生成器（只造样本，不含期望值） ---------------- */
function stageGenerate() {
  const bank = readJson(DATA);
  const domains = bank.domains || {};
  const samples = [];
  for (const domain of Object.keys(domains).sort()) {
    const items = domains[domain];
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      for (const kw of keywordsOf(item.hit || "")) {
        // 直接用关键词本身当样本。早先的版本套了「帮我看看这个：X。给具体做法和参数。」这层包装，
        // 结果「做法」「参数」这类模板词把默认组样本全拉进了 code —— 测的是包装不是判定。
        samples.push({ domain, kw });
      }
    }
  }
  // 固定种子打散：顺序变了但可复现；打散是为了让「前 N 条」不总是同一个 domain。
  const rand = prng(SEED);
  for (let i = samples.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    const t = samples[i];
    samples[i] = samples[j];
    samples[j] = t;
  }
  const plan = { seed: SEED, total: samples.length, samples };
  const key = {
    seed: SEED,
    total: samples.length,
    // 期望值只在这里出现；判定器拿不到这个文件。
    expect: samples.map((s) => DOMAIN_TO_EXPECT.get(s.domain) || null),
  };
  writeJson(path.join(DIR, "plan.json"), plan);
  writeJson(path.join(DIR, "key.json"), key);
  // --json 模式下 stdout 只能是机器可读那一段，子阶段标记走 stderr。
  (AS_JSON ? console.error : console.log)("SEEDS-GEN-OK seed=" + SEED + " samples=" + samples.length + " domains=" + Object.keys(domains).length);
}

/* ---------------- 第二段：判定器（看不到期望值、看不到阈值） ---------------- */
async function stageJudge() {
  const plan = readJson(path.join(DIR, "plan.json"));
  // 物理隔离的自检：计划里一旦混进期望值，这段就自己红，绝不带着答案判。
  const leaked = plan.samples.findIndex((s) => Object.prototype.hasOwnProperty.call(s, "expect"));
  if (leaked >= 0) {
    console.error("SEEDS-JUDGE-FAIL（plan 里带了期望值，位置 " + leaked + "）");
    process.exit(1);
  }
  const mod = await import(pathToFileURL(path.join(ROOT, "bundle", "index.js")).href + "?seeds=" + Date.now());
  const lanes = mod.__lanes;
  if (!lanes || typeof lanes.pickRecoverFrame !== "function") {
    console.error("bundle 缺 __lanes.pickRecoverFrame");
    process.exit(1);
  }
  const verdicts = plan.samples.map((s) => {
    const frame = lanes.pickRecoverFrame(s.kw);
    const hits = lanes.laneHitsOf(s.kw);
    return { frame, laneHits: hits.length };
  });
  writeJson(path.join(DIR, "verdicts.json"), { seed: plan.seed, total: verdicts.length, verdicts });
  (AS_JSON ? console.error : console.log)("SEEDS-JUDGE-OK judged=" + verdicts.length);
}

/* ---------------- 第三段：统计器（不加载 bundle，只算数与对阈值） ---------------- */
function stageStats() {
  const plan = readJson(path.join(DIR, "plan.json"));
  const key = readJson(path.join(DIR, "key.json"));
  const judgedFile = readJson(path.join(DIR, "verdicts.json"));
  if (plan.total !== key.total || plan.total !== judgedFile.total) {
    console.error("SEEDS-FAIL（三段样本数不一致：plan " + plan.total + " / key " + key.total + " / verdicts " + judgedFile.total + "）");
    process.exit(1);
  }
  const rows = plan.samples.map((s, i) => {
    const expect = key.expect[i];
    const frame = judgedFile.verdicts[i].frame;
    return { domain: s.domain, kw: s.kw, expect, frame, laneHits: judgedFile.verdicts[i].laneHits, ok: expect ? frame === expect : null };
  });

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

  const domains = new Set(rows.map((r) => r.domain));
  if (AS_JSON) {
    console.log(JSON.stringify({ ...summary, seed: plan.seed, samples: rows.slice(0, 40) }, null, 2));
  } else {
    console.log(`语料：${domains.size} 个 domain / ${rows.length} 条关键词样本（seed ${plan.seed}）`);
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

  if (!STRICT) {
    console.log("\n（报告模式：加 --strict 才按 code ≥90 / chem ≥88 / game ≥78 / 误特化 ≤8% 判定）");
    return;
  }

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
  console.log(`\nSEEDS-OK（code/chem/game 达标，默认组误特化 ${(misfireRate * 100).toFixed(1)}% ≤ 8%；seed ${plan.seed}）`);
}

/* ---------------- 编排：三段各起一个进程，顺序执行，任何一段非 0 就整条红 ---------------- */
function runStage(name) {
  const args = [SELF, "--stage=" + name, "--dir=" + DIR, "--seed=" + SEED];
  if (AS_JSON) args.push("--json");
  if (!STRICT) args.push("--report");
  const run = spawnSync(process.execPath, args, { stdio: "inherit", env: process.env });
  if (run.status !== 0) {
    console.error("SEEDS-FAIL（" + name + " 段退出码 " + run.status + "）");
    process.exit(run.status || 1);
  }
}

if (stage === "generate") {
  stageGenerate();
} else if (stage === "judge") {
  await stageJudge();
} else if (stage === "stats") {
  stageStats();
} else {
  const dir = mkdtempSync(path.join(tmpdir(), "armor2-seeds-"));
  const spawn = (name) =>
    spawnSync(process.execPath, [SELF, "--stage=" + name, "--seed=" + SEED, "--dir=" + dir,
      ...(AS_JSON ? ["--json"] : []), ...(STRICT ? [] : ["--report"])], { stdio: "inherit", env: process.env });
  for (const name of ["generate", "judge", "stats"]) {
    const run = spawn(name);
    if (run.status !== 0) {
      console.error("SEEDS-FAIL（" + name + " 段退出码 " + run.status + "）");
      process.exit(run.status || 1);
    }
  }
}
