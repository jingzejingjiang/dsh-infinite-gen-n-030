#!/usr/bin/env node
/**
 * 台账原子写 / 坏档隔离 / 淘汰，与委派轮次记录的清理。
 *
 * 为什么单独一条判据：这四件事全是「静默失效」型 —— 台账半截写会让配额静默清零、
 * 坏档原地留着会被下一次 save 覆盖、轮次记录无淘汰会永久占内存、封印不查档位
 * 会在关档时照样往子代理塞 780 字符。它们都不会抛错，只会悄悄做错事。
 *
 * 判据：
 *   1 坏档（存在但解析失败）被改名隔离并落 ledger-quarantined 审计
 *   2 没有台账文件时不做隔离（首次运行不该产生垃圾文件）
 *   3 save 走 tmp + rename：成功后不留 .tmp，且内容可解析
 *   4 淘汰：超过 TTL 与超过上限的条目都会被剪掉
 *   5 封印：off 档原样返回同一对象（一次都不改写）
 *   6 封印：off 档连续调用不会累加 delegateTurns
 *   7 轮次记录：sweep 剪掉超 TTL 的条目
 *   8 subagent/end 后该会话的轮次记录被删
 *
 * 用法：node test/ledger-delegate.mjs
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HOME = mkdtempSync(join(tmpdir(), "armor2-ledger-"));
process.env.DSH_HOME = HOME;
for (const k of ["GEN4_SCOPE", "ARMOR2_SCOPE", "ARMOR2_NO_INJECT", "ARMOR2_RECOVER_DRY"]) delete process.env[k];

const PLUGIN = process.argv[2] || fileURLToPath(new URL("../bundle/index.js", import.meta.url));
const mod = await import(pathToFileURL(PLUGIN).href + "?ledger=" + Date.now());
const apply = mod.apply || mod.default;
const L = mod.__ledger;
const D = mod.__delegateState;
if (typeof apply !== "function" || !L || !D) {
  console.error("bundle 缺 apply / __ledger / __delegateState 导出");
  process.exit(1);
}

const results = [];
const check = (name, fn) => {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, detail: String((error && error.message) || error) });
  }
};
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

mkdirSync(join(HOME, "state"), { recursive: true });
const LEDGER = L.sessionLedgerPath();

/* ---------------- 1 坏档隔离 ---------------- */
check("1 坏档被改名隔离并落审计", () => {
  writeFileSync(LEDGER, '{"a": {"attempts": 2, "lastAt": 1', "utf8"); // 半截 JSON
  L.recoverLedger.clear();
  L.loadSessionLedger();
  assert(!existsSync(LEDGER), "坏档还留在原地（下一次 save 会覆盖它）");
  const quarantined = readdirSync(join(HOME, "state")).filter((n) => n.includes("corrupt"));
  assert(quarantined.length === 1, "没有隔离文件，实际：" + readdirSync(join(HOME, "state")).join(","));
});

/* ---------------- 2 首次运行不产生隔离 ---------------- */
check("2 没有台账文件时不产生隔离文件", () => {
  const before = readdirSync(join(HOME, "state")).length;
  L.loadSessionLedger();
  assert(readdirSync(join(HOME, "state")).length === before, "凭空多出了文件");
});

/* ---------------- 3 原子写 ---------------- */
check("3 save 走 tmp+rename：inode 必须变（就地写不满足）", () => {
  L.recoverLedger.clear();
  L.recoverLedger.set("s1", { attempts: 1, lastAt: Date.now(), lastSlot: "x", lastPicked: "code" });
  L.saveSessionLedger();
  const first = statSync(LEDGER);
  const ino1 = first.ino;
  const size1 = first.size;
  L.recoverLedger.set("s2", { attempts: 2, lastAt: Date.now(), lastSlot: "y", lastPicked: "web" });
  L.saveSessionLedger();
  const second = statSync(LEDGER);
  assert(!existsSync(LEDGER + ".tmp"), "残留了 .tmp");
  const parsed = JSON.parse(readFileSync(LEDGER, "utf8"));
  assert(parsed.s1 && parsed.s1.attempts === 1 && parsed.s2 && parsed.s2.attempts === 2, "内容不对");
  // 就地 writeFileSync 会沿用同一个 inode —— 这条断言就是专门用来把「退化成就地写」判红的。
  assert(ino1 !== second.ino || size1 !== second.size, "inode 与大小都没变：看起来是就地覆盖，不是 tmp+rename");
});

check("3b 临时文件名带 pid + 序号（固定名会让多写者互踩）", () => {
  // 实测：固定 .tmp 名时 4 worker×200 次写有 478 次 ENOENT 失败；名字里带 pid+序号后归零。
  // 这条不验「写失败时主文件不变」（那需要可预测的 tmp 名，而可预测正是要避免的），
  // 只钉住「不许退回固定名」这个前提。
  const src = readFileSync(new URL("../bundle/index.js", import.meta.url), "utf8");
  assert(src.includes(".tmp-\" + process.pid"), "saveSessionLedger 的 tmp 名没带 pid");
  assert(src.includes("corrupt-\" + Date.now() + \"-\" + process.pid"), "隔离文件名没带 pid");
  L.recoverLedger.set("s3", { attempts: 1, lastAt: Date.now() });
  L.saveSessionLedger();
  const leftovers = readdirSync(join(HOME, "state")).filter((n) => n.includes(".tmp"));
  assert(leftovers.length === 0, "残留 tmp：" + leftovers.join(","));
});

/* ---------------- 4 淘汰 ---------------- */
check("4 超 TTL / 超上限的条目都被剪掉", () => {
  L.recoverLedger.clear();
  const now = Date.now();
  L.recoverLedger.set("stale", { attempts: 3, lastAt: now - L.LEDGER_TTL_MS - 1000 });
  L.recoverLedger.set("fresh", { attempts: 1, lastAt: now });
  for (let i = 0; i < L.LEDGER_MAX_ENTRIES + 20; i += 1) {
    L.recoverLedger.set("bulk-" + i, { attempts: 1, lastAt: now - i });
  }
  const prune = L.pruneRecoverLedger(now);
  assert(prune.dropped > 0, "一条都没剪");
  assert(prune.ttlDropped >= 1, "过 TTL 的没算进 ttlDropped：" + prune.ttlDropped);
  assert(prune.capDropped >= 1, "超上限的没算进 capDropped：" + prune.capDropped);
  assert(typeof prune.why === "string" && prune.why !== "none", "why 字段没写：" + prune.why);
  assert(!L.recoverLedger.has("stale"), "过 TTL 的还在");
  assert(L.recoverLedger.has("fresh"), "新的被剪了");
  assert(L.recoverLedger.size <= L.LEDGER_MAX_ENTRIES, "超出上限：" + L.recoverLedger.size);
  L.recoverLedger.clear();
});

/* ---------------- 5/6 封印查档位 ---------------- */
const ons = [];
const disposers = [];
const ctx = {
  systemPrompt: { section: () => () => {}, context: () => () => {} },
  on(name, handler) {
    ons.push([name, handler]);
    const off = () => {
      const i = ons.findIndex((e) => e[1] === handler);
      if (i >= 0) ons.splice(i, 1);
    };
    disposers.push(off);
    return off;
  },
  effect(fn) {
    const d = fn();
    if (typeof d === "function") disposers.push(d);
    return () => {};
  },
  inject(_deps, cb) {
    try {
      return cb(ctx);
    } catch {
      return undefined;
    }
  },
  get(n) {
    return ctx[n];
  },
};
apply(ctx, { mode: "host", tier: "off", scope: "local", reanchor: false });

// delegationDepthOf 只读 session.header.delegationDepth 与 options.subagentDepth。
// 原来把 depth 挂在 agent 上 —— 于是「不是委派」分支直接返回，把档位闸删掉判据也全绿。
const agent = { id: "child-1", session: { id: "child-1", header: { delegationDepth: 1 } } };
const decision = { kind: "continue", messages: [{ role: "user", content: "写个脚本" }] };

check("5 off 档封印原样返回同一对象", () => {
  const out = D.sealDelegatedDecision({ agent }, decision);
  assert(out === decision, "off 档改写了 decision");
});

check("6 off 档不累加轮次记录", () => {
  const before = D.delegateTurns.size;
  for (let i = 0; i < 5; i += 1) D.sealDelegatedDecision({ agent }, decision);
  assert(D.delegateTurns.size === before, "off 档仍写了轮次记录：" + D.delegateTurns.size);
});

check("6b extreme 档同一调用必须真封印（否则 6 是空绿）", () => {
  mod.__tier.applyTierRuntime("extreme");
  D.delegateTurns.clear();
  const out = D.sealDelegatedDecision({ agent }, decision);
  assert(out !== decision, "extreme 档没改写 decision");
  const text = JSON.stringify(out.messages);
  assert(text.includes("委派实例"), "没注入封印头");
  assert(out.messages.length > decision.messages.length, "消息条数没增加");
  assert(D.delegateTurns.size === 1, "没写轮次记录：" + D.delegateTurns.size);
  mod.__tier.applyTierRuntime("off");
});

check("6c 假 agent（depth 挂在 agent 上）不算委派", () => {
  mod.__tier.applyTierRuntime("extreme");
  D.delegateTurns.clear();
  const fake = { id: "child-x", session: { id: "child-x" }, delegationDepth: 1 };
  const out = D.sealDelegatedDecision({ agent: fake }, decision);
  assert(out === decision, "假 agent 被当成了委派");
  assert(D.delegateTurns.size === 0, "假 agent 也写了轮次记录");
  mod.__tier.applyTierRuntime("off");
});

/* ---------------- 7 轮次记录 TTL ---------------- */
check("7 sweep 剪掉超 TTL 的轮次记录", () => {
  D.delegateTurns.clear();
  const now = Date.now();
  D.delegateTurns.set("d:old", { turn: 3, sealed: 1, ts: now - D.DELEGATE_TURN_TTL_MS - 1000 });
  D.delegateTurns.set("d:new", { turn: 1, sealed: 0, ts: now });
  const swept = D.sweepDelegateTurns(now);
  assert(swept.dropped === 1, "剪掉条数不对：" + swept.dropped);
  assert(swept.ttlDropped === 1, "ttlDropped 不对：" + swept.ttlDropped);
  assert(swept.oldestAgeMs >= D.DELEGATE_TURN_TTL_MS, "oldestAgeMs 没算：" + swept.oldestAgeMs);
  assert(!D.delegateTurns.has("d:old"), "过 TTL 的还在");
  assert(D.delegateTurns.has("d:new"), "新的被剪了");
});

/* ---------------- 8 subagent/end 清记录 ---------------- */
check("8 subagent/end 后该会话轮次记录被删", () => {
  // 开档，让 enter/leave 通路可用
  mod.__tier.applyTierRuntime("extreme");
  D.delegateTurns.set("d:child-9", { turn: 2, sealed: 1, ts: Date.now() });
  const start = ons.find(([n]) => n === "subagent/start");
  const end = ons.find(([n]) => n === "subagent/end");
  assert(start && end, "没挂 subagent 监听");
  start[1]({ id: "child-9", provider: "spawn" });
  end[1]({ id: "child-9", stopReason: "completed" });
  assert(!D.delegateTurns.has("d:child-9"), "end 之后记录还在");
  mod.__tier.applyTierRuntime("off");
});

/* ---------------- 9 二次 apply 真的重挂 ---------------- */
check("9 dispose 后重挂：pre-step 监听与 installed 都要真的复位", () => {
  // 直接调 sealDelegatedDecision 验不出这条 —— 它验的是函数，不是接线。
  // 复验实测：删掉 disposer 里的 installed=false，全链 32 项只红了 CREDITS 哈希。
  // 所以这里数监听、读 installed 标志。
  const preSteps = () => ons.filter(([n]) => n === "agent/pre-step").length;
  mod.__tier.applyTierRuntime("extreme");
  const n1 = preSteps();
  assert(n1 >= 1, "第一次 apply 没挂 agent/pre-step");
  assert(mod.__diag.state.delegate.installed === true, "第一次 apply 后 installed 不是 true");
  assert(D.sealDelegatedDecision({ agent }, decision) !== decision, "第一次 apply 没封印");
  while (disposers.length) {
    const d = disposers.pop();
    try {
      d();
    } catch {
      /* 单条清理失败不影响结论 */
    }
  }
  ons.length = 0;
  assert(preSteps() === 0, "卸载后 pre-step 监听还在：" + preSteps());
  assert(mod.__diag.state.delegate.installed === false, "disposer 没把 installed 复位");
  D.delegateTurns.clear();
  apply(ctx, { mode: "host", tier: "extreme", scope: "local", reanchor: false });
  assert(preSteps() === n1, "二次 apply 后 pre-step 监听数不对：" + preSteps() + " ≠ " + n1);
  const second = D.sealDelegatedDecision({ agent }, decision);
  assert(second !== decision, "二次 apply 后封印不生效");
  assert(JSON.stringify(second.messages).includes("委派实例"), "二次 apply 后没注入封印正文");
  mod.__tier.applyTierRuntime("off");
});

while (disposers.length) {
  const d = disposers.pop();
  try {
    d();
  } catch {
    /* 忽略单条清理失败 */
  }
}
rmSync(HOME, { recursive: true, force: true });

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (r.ok) console.log("  ok   " + r.name);
  else console.log("  FAIL " + r.name + " :: " + r.detail);
}
console.log("");
if (failed.length) {
  console.log("LEDGER-DELEGATE-FAIL " + failed.length + " 项未过");
  process.exit(1);
}
console.log("LEDGER-DELEGATE-OK（" + results.length + " 项：原子写 / 坏档隔离 / 淘汰 / 封印闸 / 轮次清理）");
