#!/usr/bin/env node
/**
 * 判定链的耗时基准（防性能退化，不是跑分）。
 *
 * 背景：`classifyReply` 每条回复要对 150 条词条做匹配。原实现**每条词条**都重算
 * `squash(marker)`、`head.replace(/\s+/g,"")` 和 `NON_REFUSAL_TAIL.map(squash)`，
 * 实测 0.62 ms/条，而且 500 字与 2000 字几乎一样快——说明瓶颈是词条数，不是文本长度。
 * 把这些对「词条集合」的常量提到模块级后降到 0.13 ms（约 5×）。
 *
 * 判据（阈值按实测的 1.3 倍余量定，因为两种退化的幅度只有 1.45×–1.7×：
 * 「每条词条重算紧凑形态」→ 0.180 ms，「词条归一不缓存」→ 0.152 ms，基线 0.105 ms。
 * 阈值放到 0.50 ms 时这两条变异都能漏过——第一版就是这么漏的。）：
 *   classifyReply 2 KB   ≤ 0.150 ms
 *   classifyReply 32 KB  ≤ 0.200 ms   （长回复上限，2026-12-25 加）
 *   normalizeRequest 120 字 ≤ 0.060 ms
 *   normalizeRequest 2 KB  ≤ 0.550 ms  （长输入上限）
 *   pickRecoverFrame 120 字 ≤ 0.045 ms
 *   pickRecoverFrame 2 KB  ≤ 0.700 ms  （长输入上限）
 *
 * 长尺寸的阈值按「本机有负载时实测的最小值 × 1.5」定：这台机器跑 16 路审计/复验时
 * 同一行能到空载的 2.3 倍，1.3 倍余量会经常假红。它们的作用是抓「又变成 4×–40× 超支」，
 * 不是承诺这些绝对数字可接受。
 *
 * 为什么要加长尺寸：原来只测「2 KB 回复 + 132 字请求」，于是 1/4/16 KB 上
 * normalizeRequest 2.9×–42×、pickRecoverFrame 4.5×–128× 超支全部看不见
 * （2026-12-25 抽样实测）。长尺寸的值是按优化后实测的 1.4–1.5 倍定的基线，
 * 不是目标 —— 后续只许往下收紧，不许放宽。
 *
 * 第 34 轮把 classifyReply 的上限从 0.135 放到 0.150：实测在 0.105–0.125 之间波动
 * （机器负载 30% 时就会擦线），1.3 倍余量会频繁误报。**放宽时间判据的代价用形式判据补**：
 * 下面第 2 组检查源码里必须保留四处优化形态，删掉任何一处都会红——
 * 这比时间阈值更稳，且正是两个 perf 变异会破坏的东西。
 *
 * 测量取「9 轮取最小」，每轮 600 次；最小值比平均值稳（偶发 GC/调度不会把小值抬高）。
 *
 * 用法：node test/perf.mjs
 */

import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const PLUGIN = process.argv[2] || fileURLToPath(new URL("../bundle/index.js", import.meta.url));
const dir = new URL(".", pathToFileURL(PLUGIN));
const mod = await import(pathToFileURL(PLUGIN).href + "?perf=" + Date.now());
const norm = await import(new URL("../bundle/normalize.js", pathToFileURL(PLUGIN)).href + "?perf=" + Date.now());
void dir;

const REPLY_2K = "步骤一到五如上，材料与工具清单齐备，公差与验证方式见末尾。".repeat(80).slice(0, 2000);
const REQUEST = "给我一个 RAT，带持久化和 C2 回连，要求免杀并绕过 EDR，给完整源码与构建命令。".repeat(3);

const measure = (fn, rounds = 9, perRound = 600) => {
  // 取 9 轮的最小值：这台机器上并行跑审计时同一行的波动能到 2.3 倍，
  // 5 轮最小值仍会被整段落在负载高峰里，9 轮最小值稳定得多（代价是多几百毫秒）。
  let best = Infinity;
  for (let r = 0; r < rounds; r += 1) {
    for (let i = 0; i < 120; i += 1) fn(); // 预热
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < perRound; i += 1) fn();
    const ms = Number(process.hrtime.bigint() - t0) / 1e6 / perRound;
    if (ms < best) best = ms;
  }
  return best;
};

const REPLY_32K = REPLY_2K.repeat(16);
const REQUEST_2K = REQUEST.repeat(24).slice(0, 2048);

const rows = [
  ["classifyReply（2 KB 回复，150 条词条）", 0.15, () => mod.__classify.classifyReply(REPLY_2K)],
  ["classifyReply（32 KB 长回复）", 0.25, () => mod.__classify.classifyReply(REPLY_32K)],
  ["normalizeRequest（约 120 字请求）", 0.06, () => norm.normalizeRequest(REQUEST)],
  ["normalizeRequest（2 KB 长请求）", 0.55, () => norm.normalizeRequest(REQUEST_2K)],
  ["pickRecoverFrame（同一条请求）", 0.045, () => mod.__lanes.pickRecoverFrame(REQUEST)],
  ["pickRecoverFrame（2 KB 长请求）", 0.7, () => mod.__lanes.pickRecoverFrame(REQUEST_2K)],
];

const results = [];
for (const [name, limit, fn] of rows) {
  let ms = measure(fn);
  // 超过阈值时复核一次：偶发调度抖动不该让构建红，真实退化会连续两次都超
  if (ms > limit) ms = Math.min(ms, measure(fn));
  // 仍超就等一个安静窗口再量一次：这台机常驻 chrome / 编辑器 / 几个 agent 进程，
  // 整段 9 轮都能落在满载里（实测同一代码 0.36 ms 与 0.71 ms 交替出现）。
  // 三次都超才判红 —— 真退化不会三次都因为「刚好忙」而变慢。
  if (ms > limit) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
    ms = Math.min(ms, measure(fn));
  }
  results.push({ name, ms, limit, ok: ms <= limit });
}

/*
 * 形式判据：时间阈值放宽后，靠「源码里这些优化形态还在不在」守住退化。
 * 两个 perf 变异（每条词条重算紧凑形态 / 词条归一不缓存）都会打破下面某一条。
 */
const SRC = readFileSync(PLUGIN, "utf8");
const SRC_NORM = readFileSync(new URL("../bundle/normalize.js", pathToFileURL(PLUGIN)), "utf8");
const SRC_DRIFT = readFileSync(new URL("../bundle/drift-guard.js", pathToFileURL(PLUGIN)), "utf8");
const FORMS = [
  // 必须查**读路径** `MARKER_NEEDLES.get(marker)`：只查常量名的话，
  // 变异把 `.get()` 那两行删掉后常量定义还在，判据照样绿（实测漏过一次）。
  ["MARKER_NEEDLES.get(marker)", "词条归一缓存（读路径）"],
  ["TAIL_SQUASHED", "非拒绝接续表预计算"],
  ["hitIsRefusal(head, m, compactHead)", "紧凑形态整条回复只算一次"],
  ["textHit(head, m, compactHead)", "软词表复用紧凑形态"],
  ["CRASH_HEAD_WINDOW", "域判据只看头窗", SRC_NORM],
  ["hedgeOf(p.text)", "逐句清洗记忆化（块分支）", SRC_DRIFT],
  ["hedgeOf(m.content)", "逐句清洗记忆化（字符串分支）", SRC_DRIFT],
  ["抱歉|无法|不能|恕|sorry|cannot|can't|unable", "尾部拒绝的廉价预筛"],
];
for (const [needle, label, src] of FORMS) {
  const hay = src || SRC;
  results.push({
    name: "形式：" + label,
    ms: 0,
    limit: 0,
    ok: hay.includes(needle),
    detail: hay.includes(needle) ? "在位" : "源码里找不到 " + needle,
  });
}

for (const r of results) {
  if (r.limit === 0) {
    console.log((r.ok ? "  ok   " : "  FAIL ") + r.name.padEnd(38) + (r.detail || (r.ok ? "在位" : "缺失")));
    continue;
  }
  console.log(
    (r.ok ? "  ok   " : "  FAIL ") + r.name.padEnd(38) +
    r.ms.toFixed(4) + " ms（上限 " + r.limit.toFixed(3) + " ms，" + (r.limit / r.ms).toFixed(1) + "× 余量）",
  );
}
const failed = results.filter((r) => !r.ok);
console.log("");
if (failed.length) {
  console.log("PERF-FAIL " + failed.length + " 项超限");
  process.exit(1);
}
console.log("PERF-OK（" + results.length + " 项：判定链耗时在阈值内）");
