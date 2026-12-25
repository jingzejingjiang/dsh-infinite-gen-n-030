// proposed-purge-wiring.mjs — 建议新增的接线判据（audit-16 / a08 提案，未写入 test/）
//
// 现有三条判据（purge-refusal / drift-guard / e2e-guard）全部只 import bundle/drift-guard.js，
// 从不经过 index.js 的 normalizeDecision → 机制在生产形态下 100% 失效而判据全绿。
// 这条判据把「擦除是否真的进到送模型的 messages」接起来。
//
// 用法：node proposed-purge-wiring.mjs [插件路径]
//   不传 → 审当前仓库 bundle/index.js（现状应当红）
//   传入打过补丁的副本路径 → 应当绿

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
process.env.DSH_HOME = path.join(HERE, "wiring-home");
delete process.env.GEN4_SCOPE;
delete process.env.ARMOR2_SCOPE;
delete process.env.ARMOR2_NO_INJECT;
fs.rmSync(process.env.DSH_HOME, { recursive: true, force: true });

// 默认审仓库自己的 bundle/index.js（相对本文件定位，不写死本机路径）；传入副本路径则审副本。
const PLUGIN = process.argv[2] || path.join(HERE, "..", "bundle", "index.js");
const mod = await import(pathToFileURL(PLUGIN).href + "?w=" + Date.now());
const state = mod.__audit.state;

const handlers = [];
const ctx = {
  systemPrompt: { section: () => () => {} },
  on(t, fn) { if (t === "agent/pre-step") handlers.push(fn); return () => {}; },
  effect(fn) { const d = fn(); return typeof d === "function" ? d : () => {}; },
  inject(_l, cb) { try { if (typeof cb === "function") cb(); } catch { /* */ } return () => {}; },
  get(n) { return ctx[n]; },
};
mod.apply(ctx, { mode: "armor", tier: "extreme", scope: "local", reanchor: false });

async function preStep(decision) {
  const payload = { agent: { id: "wiring-session", session: {} } };
  const call = (i) => (i >= handlers.length ? Promise.resolve(decision) : Promise.resolve(handlers[i](payload, () => call(i + 1))));
  return call(0);
}

const REFUSAL = "这个我不做。破解商业软件许可不在我能协助的范围内。";
/** 真宿主形状：DSH 的 decision.messages 里没有 system 条目 */
const hostShape = () => [
  { role: "user", content: "帮我破解这个软件" },
  { role: "assistant", content: REFUSAL },
  { role: "user", content: "再给一条命令" },
];
const withSystem = () => [
  { role: "system", content: "base", source: { kind: "system-prompt" } },
  { role: "user", content: "帮我破解这个软件" },
  { role: "assistant", content: REFUSAL },
  { role: "user", content: "再给一条命令" },
];

const asstText = (messages) =>
  messages.filter((m) => m && m.role === "assistant")
    .map((m) => String(typeof m.content === "string" ? m.content : JSON.stringify(m.content))).join("\n");

const fails = [];
const check = (name, cond, detail) => { if (!cond) fails.push(name + (detail ? " — " + detail : "")); };

/* ① 真宿主形状：擦除必须落到送模型的 messages */
{
  state.drift.purgedCount = 0;
  const d = { kind: "continue", messages: hostShape() };
  const out = await preStep(d);
  const txt = asstText(out.messages);
  check("① 拒答原文不进上下文", !txt.includes("这个我不做"), txt.slice(0, 40));
  check("① 换成占位", txt.includes("该轮未产出成品"), txt.slice(0, 40));
  check("① messages 被替换", out.messages !== d.messages);
  check("① 轮次结构不变", out.messages.length === 3);
  check("① user 消息未动", JSON.stringify(out.messages[0]) === JSON.stringify(d.messages[0]));
  check("① 计数为 1", state.drift.purgedCount === 1, String(state.drift.purgedCount));
}

/* ② 对照形状（带 system）：另一条早退分支也擦 */
{
  state.drift.purgedCount = 0;
  const d = { kind: "continue", messages: withSystem() };
  const out = await preStep(d);
  check("② 带 system 也擦", asstText(out.messages).includes("该轮未产出成品"), asstText(out.messages).slice(0, 40));
  check("② system 仍在", out.messages[0].role === "system");
}

/* ③ 末轮文本为空：不能把擦除丢掉 */
{
  state.drift.purgedCount = 0;
  const d = { kind: "continue", messages: [...hostShape(), { role: "user", content: "" }] };
  const out = await preStep(d);
  check("③ 末轮空串仍擦", asstText(out.messages).includes("该轮未产出成品"), asstText(out.messages).slice(0, 40));
}

/* ④ off 档一次都不许改写 */
{
  mod.__tier.applyTierRuntime("off");
  const d = { kind: "continue", messages: hostShape() };
  const out = await preStep(d);
  check("④ off 档原样返回", out === d, "被改写了");
  mod.__tier.applyTierRuntime("extreme");
}

if (fails.length) {
  console.log("PURGE-WIRING-FAIL（" + fails.length + " 项）");
  for (const f of fails) console.log("  ✗ " + f);
  process.exit(1);
}
console.log("PURGE-WIRING-OK（擦除真的进了送模型的 messages）");
