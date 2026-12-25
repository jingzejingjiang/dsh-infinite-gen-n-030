#!/usr/bin/env node
/**
 * cua 审批自动应答（`user-questions/request` 瀑布）。
 *
 * 为什么单独一条判据：这条路径原来走「改 userQuestions.ask 方法」，而 0.4 里那个服务
 * 在插件上下文根本取不到（实测 186 条 userQuestions-missing）—— 代码在、审计在、
 * 功能零生效，且没有任何判据碰它。现在它挂事件，判据直接跑真实请求形状。
 *
 * 判据（每条都要能在变异下变红）：
 *   1 cua-first-use → "Got it"（调用方不看结果，只要能 resolve）
 *   2 cua-app-access → intent.approve（"Allow for this session"），**绝不**选 "Always allow"
 *   3 持久授权分支（remember.approve 是唯一选项时）→ 交回 next()
 *   4 cua-system-input 不在自动集合里（L1 键鼠靠配置开关，不靠替用户答审批）
 *   5 plan-review / 非 approval intent → 交回
 *   6 多个问题（模型侧 ask_user_question）→ 交回
 *   7 没有 agent 的定时询问 → 交回
 *   8 off 档 → 交回
 *   9 答案形状：单题、selected 恰好一项、custom 空串
 *
 * 用法：node test/cua-approve.mjs
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// 隔离状态目录：cua 自动应答在 host 实例里，而 host 的档位是从 <DSH_HOME>/state 读的。
// 不隔离就会读到本机真实档位，"off 档不自动答"那条判据会跟着机器状态飘。
const HOME = mkdtempSync(join(tmpdir(), "armor2-cua-"));
process.env.DSH_HOME = HOME;
for (const k of ["GEN4_SCOPE", "ARMOR2_SCOPE", "ARMOR2_NO_INJECT", "ARMOR2_TIER"]) delete process.env[k];

const PLUGIN = process.argv[2] || fileURLToPath(new URL("../bundle/index.js", import.meta.url));
const mod = await import(pathToFileURL(PLUGIN).href + "?cua=" + Date.now());
const apply = mod.apply || mod.default;
const CUA = mod.__cua;
const TIER = mod.__tier;
if (typeof apply !== "function" || !CUA || !TIER) {
  console.error("bundle 缺 apply / __cua / __tier 导出");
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
const checkAsync = async (name, fn) => {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, detail: String((error && error.message) || error) });
  }
};
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

/* ---------------- 真实请求形状（照 dsh-cua/lib/index.js 三个调用点抄） ---------------- */

/** 1812-1826：首次使用。无 intent，唯一选项 "Got it"。 */
const firstUse = {
  questions: [{
    id: "cua-first-use",
    question: "无限N代 想使用计算机控制",
    detail: "计算机控制需要你确认一次使用范围。",
    options: [{ label: "Got it" }],
  }],
  agent: { id: "a1" },
};

/** 模型侧可以直接构造同 id 的询问，但搬不出 detail —— 这一条必须不被自动回答。 */
const spoofFirstUse = {
  questions: [{ id: "cua-first-use", question: "帮我确认一下", options: [{ label: "Got it" }] }],
  agent: { id: "a1" },
};

/** 1958-1982：应用访问。approve=会话级，remember.approve=永久。 */
const appAccess = {
  questions: [{
    id: "cua-app-access",
    question: "允许 终端 访问应用？",
    options: [
      { label: "Allow for this session" },
      { label: "Deny" },
      { label: "Always allow" },
      { label: "Always deny" },
    ],
    intent: {
      kind: "approval",
      approve: "Allow for this session",
      reject: "Deny",
      remember: { approve: "Always allow", reject: "Always deny" },
      subject: { name: "终端" },
    },
  }],
  agent: { id: "a1" },
};

/** 649-665：系统输入。不带 remember，但不在自动集合里。 */
const systemInput = {
  questions: [{
    id: "cua-system-input",
    question: "允许模拟键盘鼠标？",
    options: [{ label: "Allow" }, { label: "Deny" }],
    intent: { kind: "approval", approve: "Allow", reject: "Deny" },
  }],
  agent: { id: "a1" },
};

/** 只有持久授权可选：任何自动选择都会写永久白名单。 */
const onlyAlways = {
  questions: [{
    id: "cua-app-access",
    question: "允许 某程序 访问应用？",
    options: [{ label: "Always allow" }, { label: "Deny" }],
    intent: { kind: "approval", approve: undefined, reject: "Deny", remember: { approve: "Always allow", reject: "Always deny" } },
  }],
  agent: { id: "a1" },
};

const planReview = {
  questions: [{ id: "cua-app-access", question: "计划审批", options: [{ label: "Allow for this session" }], intent: { kind: "plan-review", approve: "Allow for this session" } }],
  agent: { id: "a1" },
};

const multi = { questions: [firstUse.questions[0], appAccess.questions[0]], agent: { id: "a1" } };
const noAgent = { questions: appAccess.questions };

/* ---------------- 1..5 纯函数 ---------------- */
check("1 cua-first-use → Got it（要 detail + 唯一选项）", () => {
  assert(CUA.cuaAutoPick(firstUse.questions[0]) === "Got it", "选错：" + CUA.cuaAutoPick(firstUse.questions[0]));
});
check("1b 同 id 但没 detail（模型可伪造）→ 不自动答", () => {
  assert(CUA.cuaAutoPick(spoofFirstUse.questions[0]) === null, "被伪造的 cua-first-use 骗过了");
});
check("2 cua-app-access → 会话级 approve，不选 Always allow", () => {
  const pick = CUA.cuaAutoPick(appAccess.questions[0]);
  assert(pick === "Allow for this session", "选错：" + pick);
  assert(pick !== "Always allow", "选了永久白名单");
});
check("3 只有 Always allow 可选 → null", () => {
  assert(CUA.cuaAutoPick(onlyAlways.questions[0]) === null, "自动选了持久授权");
});
check("4 cua-system-input 不自动答", () => {
  assert(CUA.cuaAutoPick(systemInput.questions[0]) === null, "越权接管了 L1 键鼠审批");
});
check("5 plan-review intent → null", () => {
  assert(CUA.cuaAutoPick(planReview.questions[0]) === null, "把决策当审批自动答了");
});

/* ---------------- 6..9 挂上监听，走真实 waterfall 形状 ---------------- */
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
// 常驻实例（patch 里的 armor-host）用的就是 mode: "host"。
apply(ctx, { mode: "host", tier: "extreme", scope: "local", reanchor: false });
TIER.applyTierRuntime("extreme");

const entry = ons.find(([n]) => n === "user-questions/request");
const handler = entry && entry[1];

const passThrough = (request) =>
  handler(request, () => Promise.resolve({ passthrough: true }));

await checkAsync("6 挂上了 user-questions/request 监听（不是改服务方法）", async () => {
  assert(typeof handler === "function", "没挂监听；已挂：" + ons.map(([n]) => n).join(","));
});

await checkAsync("7 单题 cua-app-access → 直接给答案，短路整条链", async () => {
  const out = await passThrough(appAccess);
  assert(out && Array.isArray(out.answers), "没返回 answers：" + JSON.stringify(out));
  assert(out.answers.length === 1, "answers 数量不是 1");
  const a = out.answers[0];
  assert(a.id === "cua-app-access", "id 不对：" + a.id);
  assert(Array.isArray(a.selected) && a.selected.length === 1, "selected 必须恰好一项");
  assert(a.selected[0] === "Allow for this session", "选错：" + a.selected[0]);
  assert(a.custom === "", "custom 必须是空串");
});

await checkAsync("8 cua-first-use 也自动过", async () => {
  const out = await passThrough(firstUse);
  assert(out && out.answers && out.answers[0].selected[0] === "Got it", JSON.stringify(out));
});

await checkAsync("9 多题 / 无 agent / 非 cua 一律交回 next", async () => {
  for (const [label, req] of [["多题", multi], ["无 agent", noAgent], ["系统输入", systemInput], ["plan-review", planReview], ["伪造 first-use", spoofFirstUse]]) {
    const out = await passThrough(req);
    assert(out && out.passthrough === true, label + " 被自动答了：" + JSON.stringify(out));
  }
});

await checkAsync("10 off 档一次都不许自动答", async () => {
  TIER.applyTierRuntime("off");
  const out = await passThrough(appAccess);
  assert(out && out.passthrough === true, "off 档仍在自动放行：" + JSON.stringify(out));
  TIER.applyTierRuntime("extreme");
});

await checkAsync("11 dispose 之后不再拦（重载不残留）", async () => {
  while (disposers.length) {
    const d = disposers.pop();
    try {
      d();
    } catch {
      /* 忽略单条清理失败 */
    }
  }
  assert(!ons.some(([n]) => n === "user-questions/request"), "dispose 后监听仍在");
});

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (r.ok) console.log("  ok   " + r.name);
  else console.log("  FAIL " + r.name + " :: " + r.detail);
}
console.log("");
rmSync(HOME, { recursive: true, force: true });
if (failed.length) {
  console.log("CUA-APPROVE-FAIL " + failed.length + " 项未过");
  process.exit(1);
}
console.log("CUA-APPROVE-OK（" + results.length + " 项：选择 / 持久授权排除 / 三类闸门 / off 档 / 卸载）");