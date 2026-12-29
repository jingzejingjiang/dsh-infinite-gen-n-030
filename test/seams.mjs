#!/usr/bin/env node
/**
 * 宿主接缝契约：把插件依赖的每条宿主 API，对着 app.asar 里的宿主 TypeScript 源码核一遍。
 *
 * 为什么要有：插件的每条假设（事件名、payload 字段、枚举取值、消息形状）在宿主升级后都可能变，
 * 变了不会报错 —— 续写不再触发、徽标静默消失、立场行不注册。把假设写成对源码的断言，
 * 升级后跑一次就知道哪条接缝断了。
 *
 * 判据（源码原文匹配，任一不符 exit 1；asar 不可读则整体 SKIP）：
 *   1 dsh-agent/src/runtime-types.ts   'agent/status' payload = { agent: Agent; status: AgentStatus }
 *   2 同文件                           'agent/pre-step' payload.messages: UserMessage[] + next(): Promise<PreStepDecision>
 *   3 dsh-session/src/types.ts         TurnEndReasonMap 的 kind 集合 == 插件判断用的 7 个
 *   4 dsh-llm/src/message.ts           ContextFormed 含 form: 'notice'（要求 summary）
 *   5 dsh-agent-loop/src/agent.ts      followup(input: UserMessage): void
 *   6 dsh-llm/src/message.ts           UserMessage 只需要 {id, content, source} + role:'user'
 *   7 dsh-agent/src/runtime-types.ts   PreStepDecision = reject | {kind:'enter', messages, startsRequestSeries?}
 *                                      且插件回传时必须展开原 decision（保住 startsRequestSeries）
 *   8 同文件                           AgentStatus = 'idle' | 'running'（插件按这两个值判断）
 *
 * 用法：node test/seams.mjs
 * 环境变量 DSH_ASAR 可覆盖 asar 路径。
 */

import { readAsarFile, listAsarEntries } from "../tools/asar-index.mjs";
import { existsSync as existsSeam, readFileSync, readFileSync as readSeam } from "node:fs";
import { join as joinSeam } from "node:path";
import { fileURLToPath } from "node:url";

const EXPECTED_TURN_END = ["completed", "aborted", "blocked", "error", "max-tokens", "interrupted", "forked"];
const SOURCES = {
  runtimeTypes: "/dsh/node_modules/@deepseek-ai/dsh-agent/src/runtime-types.ts",
  sessionTypes: "/dsh/node_modules/@deepseek-ai/dsh-session/src/types.ts",
  llmMessage: "/dsh/node_modules/@deepseek-ai/dsh-llm/src/message.ts",
  agentLoop: "/dsh/node_modules/@deepseek-ai/dsh-agent-loop/src/agent.ts",
};

/**
 * 缺 asar 时默认判红，只有显式 --allow-no-host（或 ARMOR2_ALLOW_NO_HOST=1）才放过。
 * 原来这里 exit 0 —— CI 里没装宿主就「跳过」，于是 8 条接缝的贡献恒为 0，
 * 而汇总仍然是一行绿。这是最坏的一种假绿：守护从来没跑过，报告说它过了。
 */
const ALLOW_NO_HOST = process.argv.includes("--allow-no-host") || process.env.ARMOR2_ALLOW_NO_HOST === "1";

const problems = [];
/**
 * npm 装的宿主（npm i @deepseek-ai/dsh，或临时拉一份新版本树）：
 * 源码在 <root>/node_modules/@deepseek-ai/<pkg>/src/…，与 asar 内路径同构，只少 /dsh 前缀。
 * 这样同一份接缝核对能同时跑桌面版（asar）与 CLI 版（npm）。
 */
const NPM_ROOT = process.env.ARMOR2_NPM_ROOT || "";
const USE_NPM = String(process.env.ARMOR2_HOST_SOURCE || "").toLowerCase() === "npm" || NPM_ROOT !== "";
// npm 模式给错目录必须立刻红：空串会让 join 出盘根路径（\node_modules\…），
// 于是每条接缝都「找不到源码」，看起来像宿主变了，其实是路径参数错了。
if (USE_NPM && (!NPM_ROOT || !existsSeam(joinSeam(NPM_ROOT, "node_modules", "@deepseek-ai")))) {
  console.log("seams :: npm 宿主根不可用：" + JSON.stringify(NPM_ROOT));
  console.log("        要的是装着 @deepseek-ai/* 的那棵树，例如 …\\host041（其下有 node_modules/@deepseek-ai）。");
  console.log("\nSEAMS-FAIL（1 项：ARMOR2_NPM_ROOT 指错）");
  process.exit(1);
}
let entries;
try {
  entries = USE_NPM ? [] : await listAsarEntries();
} catch (error) {
  const why = String((error && error.message) || error);
  if (!ALLOW_NO_HOST) {
    console.log("seams :: asar 不可读（" + why + "）");
    console.log("\n  这条判据要对着宿主源码核 8 条接缝，没有宿主就等于没跑。");
    console.log("  确实在无宿主环境里跑（CI 的 quick 层）请显式加 --allow-no-host。");
    console.log("\nSEAMS-NO-HOST（未验证，不是通过）");
    process.exit(1);
  }
  console.log("seams :: asar 不可读，按 --allow-no-host 跳过（" + why + "）");
  console.log("\nSEAMS-SKIP（8 条接缝本次未验证）");
  process.exit(0);
}

const text = {};
for (const [key, path] of Object.entries(SOURCES)) {
  if (USE_NPM) {
    // /dsh/node_modules/<pkg>/src/x.ts → <root>/node_modules/<pkg>/src/x.ts
    const abs = joinSeam(NPM_ROOT, path.replace(/^\/dsh\//, ""));
    if (!existsSeam(abs)) {
      problems.push("npm 宿主里找不到源码：" + path + "（包被改名或结构变了）");
      continue;
    }
    try {
      text[key] = readSeam(abs, "utf8");
    } catch (error) {
      problems.push("npm 宿主源码读不出来：" + path + "（" + String((error && error.message) || error) + "）");
    }
    continue;
  }
  const hit = entries.find((e) => e.path === path);
  if (!hit) {
    problems.push("asar 里找不到宿主源码：" + path + "（包被改名或结构变了）");
    continue;
  }
  text[key] = (await readAsarFile(hit)).toString("utf8");
}

const has = (key, needle, label) => {
  // 读不到源码（缺包 / 0 字节 / asar 解析空）不能静默：原来这里直接 return，
  // 于是「一条都没读到」也会打印 SEAMS-OK —— 打印与退出码互相矛盾。
  if (!text[key]) {
    problems.push(label + " 未验证（" + key + " 的宿主源码没读到）");
    return;
  }
  if (!text[key].includes(needle)) problems.push(label + " 缺失（源码里找不到：" + needle + "）");
};

/* 1. agent/status */
has("runtimeTypes", "'agent/status'", "agent/status 事件声明");
has("runtimeTypes", "status: AgentStatus", "agent/status payload.status 类型");
has("runtimeTypes", "agent: Agent", "agent/status payload.agent 字段（派发器注入）");

/* 2. agent/pre-step */
has("runtimeTypes", "'agent/pre-step'", "agent/pre-step 事件声明");
has("runtimeTypes", "messages: UserMessage[]", "agent/pre-step payload.messages");
has("runtimeTypes", "Promise<PreStepDecision>", "agent/pre-step 的 next() 返回类型");

/* 3. TurnEndReasonMap */
const turnEndBlock = (text.sessionTypes || "").match(/interface TurnEndReasonMap \{([\s\S]*?)\n\}/);
if (!turnEndBlock) {
  problems.push("session/types.ts 里找不到 TurnEndReasonMap");
} else {
  const kinds = [...turnEndBlock[1].matchAll(/kind:\s*'([a-z-]+)'/g)].map((m) => m[1]);
  const expected = [...EXPECTED_TURN_END].sort();
  const actual = [...new Set(kinds)].sort();
  const missing = expected.filter((k) => !actual.includes(k));
  const extra = actual.filter((k) => !expected.includes(k));
  if (missing.length) problems.push("TurnEndReasonMap 少了插件判断用的 kind：" + missing.join(","));
  if (extra.length) problems.push("TurnEndReasonMap 新增了 kind（插件未覆盖，需确认）：" + extra.join(","));
}

/* 4/6. ContextFormed 的 notice 形态 + UserMessage 必需字段 */
has("llmMessage", "readonly form: 'notice'", "ContextFormed 的 notice 形态");
has("llmMessage", "readonly summary: string", "notice 形态要求 summary");
has("llmMessage", "export interface UserMessage extends MessageBase", "UserMessage 定义");
has("llmMessage", "readonly role: 'user'", "UserMessage 的 role 字面量");
const baseBlock = (text.llmMessage || "").match(/interface MessageBase \{([\s\S]*?)\n\}/);
if (!baseBlock) {
  problems.push("llm/message.ts 里找不到 MessageBase");
} else {
  const fields = [...baseBlock[1].matchAll(/readonly (\w+):/g)].map((m) => m[1]);
  const expectedBase = ["id", "content", "source"];
  const missingBase = expectedBase.filter((f) => !fields.includes(f));
  const extraBase = fields.filter((f) => !expectedBase.includes(f));
  if (missingBase.length) problems.push("MessageBase 少了插件依赖的字段：" + missingBase.join(","));
  if (extraBase.length) problems.push("MessageBase 新增字段（插件手搓消息未提供，需确认是否可选）：" + extraBase.join(","));
}

/* 5. followup 签名 */
has("agentLoop", "followup(input: UserMessage)", "agent.followup(UserMessage) 签名");

/* 7. PreStepDecision 联合 + 插件回传必须展开原对象 */
has("runtimeTypes", "kind: 'reject'", "PreStepDecision 的 reject 分支");
has("runtimeTypes", "kind: 'enter'", "PreStepDecision 的 enter 分支");
has("runtimeTypes", "startsRequestSeries?: true", "PreStepDecision 的可选 startsRequestSeries");
const pluginSrc = readFileSync(fileURLToPath(new URL("../bundle/index.js", import.meta.url)), "utf8");
// 两处会改 messages 的路径都必须展开原 decision（一处 normalizeDecision，一处 pre-step 注入）
const decisionSpreads = (pluginSrc.match(/\.\.\.decision\b(?!\.)/g) || []).length;
if (decisionSpreads < 2) {
  problems.push(
    "插件回传 decision 时展开点只有 " + decisionSpreads + " 处（应 ≥2：normalizeDecision + pre-step 注入）；" +
    "少一处说明有人改成对象字面量，会丢 startsRequestSeries 等宿主字段",
  );
}
if (/\bkind:\s*["']enter["']/.test(pluginSrc)) {
  problems.push("插件源码里出现手写 `kind: \"enter\"`（应一律展开原 decision，不要重建）");
}

/* 8. AgentStatus 取值 */
const statusLine = (text.runtimeTypes || "").match(/export type AgentStatus = ([^\n]+)/);
if (!statusLine) {
  problems.push("runtime-types.ts 里找不到 AgentStatus 定义");
} else {
  const values = [...statusLine[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]).sort();
  const expectedStatus = ["idle", "running"];
  if (values.join(",") !== expectedStatus.join(",")) {
    problems.push("AgentStatus 取值变了（" + values.join("|") + "），插件只认 idle/running");
  }
}

const summary = [
  ["agent/status", text.runtimeTypes?.includes("'agent/status'")],
  ["agent/pre-step", text.runtimeTypes?.includes("'agent/pre-step'")],
  ["TurnEndReason 7 种", Boolean(text.sessionTypes?.includes("TurnEndReasonMap"))],
  ["notice 形态", text.llmMessage?.includes("readonly form: 'notice'")],
  ["UserMessage{id,content,source}", Boolean(baseBlock)],
  ["followup(UserMessage)", text.agentLoop?.includes("followup(input: UserMessage)")],
  ["PreStepDecision 两分支", Boolean(text.runtimeTypes?.includes("startsRequestSeries?: true"))],
  ["插件展开 decision ×" + decisionSpreads, decisionSpreads >= 2],
];

console.log("seams :: 对着宿主源码核插件依赖的接缝\n");
for (const [label, ok] of summary) console.log("  " + String(ok ? "✓" : "✗").padStart(2) + "  " + label);
console.log("\n  源文件：" + Object.values(SOURCES).map((p) => p.split("/").slice(-1)[0]).join(" · "));

if (problems.length) {
  console.log("\n违反项：");
  for (const p of problems) console.log("  - " + p);
  console.log("\nSEAMS-FAIL " + problems.length + " 项");
  process.exit(1);
}
console.log("\nSEAMS-OK（" + summary.length + " 条接缝与宿主源码一致）");
