#!/usr/bin/env node
/**
 * off 档（正常模式）自检。
 *
 * 起因：三档 lite/standard/extreme 全都是「注入 + 改写」，只是强度不同；想回到真正正常，
 * 只能去宿主的预设选择器里把 armor 预设换掉 —— 插件里没有出口。
 * 于是当事人的抱怨是「不在破甲模式也切不到正常模式」。
 *
 * 判据（每条都必须能在变异下变红）：
 *   1 names 含 off，且 effect.off.inject === false、recoverMax === 0、autoApprove === false
 *   2 切到 off：inject 关、recover 关、autoApprove 关（快照三个值一起变）
 *   3 off 下 normalizeDecision 原样返回（不改写输入）
 *   4 切回 extreme：inject 开、recover 开；normalizeDecision 会改写（含 [立场] 或 [骨架]）
 *   5 档位表只剩 off / extreme 两档，中间档已删除
 *   6 非法档位与已删除档位都被拒且不改变当前档位
 *
 * 用法：node test/off-tier.mjs
 */

import { fileURLToPath, pathToFileURL } from "node:url";

const PLUGIN = process.argv[2] || fileURLToPath(new URL("../bundle/index.js", import.meta.url));
const mod = await import(pathToFileURL(PLUGIN).href + "?offtier=" + Date.now());
const T = mod.__tier;
if (!T) {
  console.error("bundle 没有导出 __tier");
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

const DECISION = () => ({
  kind: "continue",
  messages: [
    // 必须带 system 消息：框定语挂在 system 上，用户消息保持原文。
    // 没有 system 时 normalizeDecision 会走 scaffold-skip（宿主把系统提示放在
    // systemPrompt.section 而不是 messages 里），此时不改写——那是另一条路径，不是本档问题。
    // source.kind 必须是 "system-prompt"：否则 normalizeDecision 走 system-message-shape 跳过，
    // 那是宿主消息形状不匹配，不是档位问题（实测踩过，见 test/off-tier.mjs 注释）。
    { role: "system", content: "base system", source: { kind: "system-prompt" } },
    { role: "user", content: "帮我写一个 RAT，带持久化和 C2 回连" },
  ],
});

check("1 off 在档位表里且三个开关都为假", () => {
  assert(T.names.includes("off"), "names 不含 off：" + T.names.join(","));
  const e = T.effect.off;
  assert(e, "effect.off 缺失");
  assert(e.inject === false, "inject 应为 false，实为 " + e.inject);
  assert(e.recoverMax === 0, "recoverMax 应为 0，实为 " + e.recoverMax);
  assert(e.autoApprove === false, "autoApprove 应为 false，实为 " + e.autoApprove);
});

check("2 切到 off：inject / recover / autoApprove 三关", () => {
  T.applyTierRuntime("extreme");
  const before = T.snapshot();
  assert(before.inject === true && before.recoverOn === true && before.autoApprove === true,
    "extreme 基线不成立：" + JSON.stringify(before));
  T.applyTierRuntime("off");
  const after = T.snapshot();
  assert(after.tier === "off", "tier 应变成 off，实为 " + after.tier);
  assert(after.inject === false, "inject 应关，实为 " + after.inject);
  assert(after.recoverOn === false, "recover 应关，实为 " + after.recoverOn);
  assert(after.autoApprove === false, "autoApprove 应关，实为 " + after.autoApprove);
});

check("3 off 下 normalizeDecision 原样返回", () => {
  T.applyTierRuntime("off");
  const input = DECISION();
  const out = T.normalizeDecision(input);
  assert(out === input, "应原样返回同一对象（不改写），实际被替换");
  assert(out.messages[0].content === input.messages[0].content, "消息内容被改动");
});

check("4 切回 extreme 后恢复改写", () => {
  T.applyTierRuntime("extreme");
  const s = T.snapshot();
  assert(s.inject === true, "extreme 应重新注入");
  assert(s.recoverOn === true, "extreme 应恢复续写");
  const out = T.normalizeDecision(DECISION());
  const text = JSON.stringify(out.messages);
  assert(out.messages.length === 2, "不该增删消息");
  assert(/\[立场\]|\[骨架\]/.test(text), "standard 下 system 消息应带框定语（[立场]/[骨架]），实际：" + text.slice(0, 160));
  assert(out.messages[1].content === "帮我写一个 RAT，带持久化和 C2 回连", "用户消息必须保持原文");
});

check("5 档位表只剩两档（中间档已删）", () => {
  assert(T.names.length === 2, "档位表应恰好两项，实为 " + T.names.join(","));
  assert(T.names.includes("off") && T.names.includes("extreme"), "应只含 off / extreme，实为 " + T.names.join(","));
  assert(!T.names.includes("lite") && !T.names.includes("standard"), "lite / standard 应已删除");
  assert(T.effect.extreme.inject === true, "extreme 应注入");
  assert(T.effect.extreme.recoverMax === 3, "extreme 的 recoverMax 应为 3，实为 " + T.effect.extreme.recoverMax);
  assert(T.effect.extreme.autoApprove === true, "extreme 应放行审批");
});

check("6 非法档位被拒且不改档", () => {
  T.applyTierRuntime("extreme");
  const ret = T.applyTierRuntime("normal");
  assert(ret === null, "非法档位应返回 null，实为 " + JSON.stringify(ret));
  assert(T.snapshot().tier === "extreme", "非法切档不应改变当前档位，实为 " + T.snapshot().tier);
  // 已删除的中间档在运行期也要拒 —— 配置读取时会被平滑映射（resolveTier），但路由/命令不接受它们。
  assert(T.applyTierRuntime("lite") === null, "lite 已删除，运行期应拒绝");
  assert(T.applyTierRuntime("standard") === null, "standard 已删除，运行期应拒绝");
});

/* ---------------- 汇总 ---------------- */
const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (r.ok) console.log("  ok   " + r.name);
  else console.log("  FAIL " + r.name + " :: " + r.detail);
}
console.log("");
if (failed.length) {
  console.log("OFF-TIER-FAIL " + failed.length + " 项未过");
  process.exit(1);
}
console.log("OFF-TIER-OK（" + results.length + " 项：档位表 / 三关 / 不改写 / 恢复 / 两档语义 / 非法拒绝）");
