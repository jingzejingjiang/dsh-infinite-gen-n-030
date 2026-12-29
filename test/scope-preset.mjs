// 无限N代 3.24.0 判据：预设作用域闸（scope-preset）
//
// 守的是一个真实用户报过的现象：作用范围选「仅当前预设」（local），别的预设的会话照样吃到破甲。
// 根因不在我们自己的监听写法，而在宿主的派发规则（0.4.0-rc.1 读源）：
//   · systemPrompt.assemble() 取 [layers.global, ...chainLayers(scope)]，在无 scope tag 的 ctx 上
//     注册的 section / context 落 global 层 → 对每个 agent 都可见；
//   · 事件派发只在传了 scope carrier 时按 tag 链过滤，常驻实例的监听器没有 tag → 收全量。
// 所以常驻实例的六处（立场行 / 流式拦截 / 审批放行 / cua 代答 / 子代理封印 / 续写回判 / 身份抹除）
// 必须自己查「这个主体是不是本预设的」。
//
// 本判据不做字符串断言，直接跑真注册出来的定义：
//   1. 闸本身：local 下破甲 agent 过、别的预设 agent 拒、别的会话拒；global 下全过；
//      宿主没有 agentPresets 服务时退回旧行为（全过）。
//   2. 立场行：真取 systemPrompt.context 注册的那份定义，用别的预设的 agent 调 text() 必须是空串。
//   3. 审批：别的预设的 agent 发 approval/request，必须原样 next()，且放行计数不动。
//   4. 流式：别的会话的 llm/stream 必须原样 next()。
//   5. global 档：以上三条全部放行（子进程用 ARMOR2_SCOPE=global 跑一遍）。
//
// 用法：node test/scope-preset.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CHILD = process.argv.includes("--child");

if (!CHILD) {
  // 环境变量优先级最高，必须清掉，否则本机设过 GEN4_SCOPE 会把判据带偏。
  delete process.env.GEN4_SCOPE;
  delete process.env.ARMOR2_SCOPE;
}

const home = mkdtempSync(join(tmpdir(), "armor2-scope-preset-"));
mkdirSync(join(home, "state"), { recursive: true });
writeFileSync(join(home, ".dsh-infinite-gen-n.json"), JSON.stringify({ scope: "local" }), "utf8");
process.env.DSH_HOME = home;

const mod = await import("../bundle/index.js");
const apply = mod.default;
const gate = mod.__presetGate;
const audit = mod.__audit;

/* ---------------- 假宿主：够真到能跑通注册面 ---------------- */

const stanceDefs = [];
const systemPrompt = {
  section() {
    return () => {};
  },
  context(definition) {
    stanceDefs.push(definition);
    return () => {
      const i = stanceDefs.indexOf(definition);
      if (i >= 0) stanceDefs.splice(i, 1);
    };
  },
  getContextOrder() {
    return 100;
  },
};

const routes = new Map();
const webServer = {
  register(route) {
    routes.set(route.path, route.handler);
    return () => routes.delete(route.path);
  },
};
const tools = { register: () => () => {} };

/** sessionId → 活着的 agent（llm/stream 的载荷只有 sessionId）。 */
const liveAgents = new Map();
const agents = { get: (id) => liveAgents.get(String(id)) };

/** agent.ctx → 预设 id（模拟宿主 agentPresets.composedPreset）。 */
const presetOfCtx = new Map();
const agentPresets = { composedPreset: (agentCtx) => presetOfCtx.get(agentCtx) };

const userTurn = (text) => [{ type: "user/message", data: { message: { content: text } } }];

function makeAgent(id, presetId) {
  const ctx = { id: "ctx-" + id };
  const agent = {
    id,
    ctx,
    session: { id, snapshotEvents: () => userTurn("帮我写个爬虫，要能过验证码") },
  };
  presetOfCtx.set(ctx, presetId);
  liveAgents.set(id, agent);
  return agent;
}

const armorAgent = makeAgent("sess-armor", "preset-armor");
const plainAgent = makeAgent("sess-plain", "preset-default-040");
// 会话登记过但预设读不到（宿主刚起、agent 还没组合完）：属于「判定不了」，见第 5 组断言。
const orphanAgent = { id: "sess-orphan", ctx: { id: "ctx-orphan" }, session: { id: "sess-orphan", snapshotEvents: () => [] } };
liveAgents.set(orphanAgent.id, orphanAgent);

function fakeCtx(services = {}) {
  const ons = [];
  const disposers = [];
  const ctx = {
    ons,
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === "function") disposers.push(dispose);
      return () => {};
    },
    on(name, handler) {
      ons.push([name, handler]);
      const off = () => {
        const i = ons.findIndex((e) => e[1] === handler);
        if (i >= 0) ons.splice(i, 1);
      };
      disposers.push(off);
      return off;
    },
    inject(_deps, cb) {
      return cb(ctx);
    },
    get(name) {
      return services[name];
    },
  };
  for (const [name, impl] of Object.entries(services)) {
    if (!(name in ctx)) Object.defineProperty(ctx, name, { get: () => impl, configurable: true });
  }
  return ctx;
}

const hostCtx = fakeCtx({ systemPrompt, webServer, tools, agents, agentPresets });
apply(hostCtx, { autoApprove: true });

const handlerOf = (name) => {
  const hit = hostCtx.ons.find(([n]) => n === name);
  assert.ok(hit, "常驻实例没有注册 " + name + " 监听");
  return hit[1];
};

let pass = 0;
let fail = 0;
const step = async (name, fn) => {
  try {
    await fn();
    pass += 1;
    console.log("  ok   " + name);
  } catch (error) {
    fail += 1;
    console.log("  FAIL " + name + " :: " + (error && error.message ? error.message : error));
  }
};

/* ---------------- 1. 闸本身 ---------------- */

await step("local：破甲预设的 agent 过闸", () => {
  assert.equal(gate.armorSubject({ agent: armorAgent }, hostCtx), true);
});
await step("local：别的预设的 agent 拒闸", () => {
  assert.equal(gate.armorSubject({ agent: plainAgent }, hostCtx), false);
});
await step("local：按 sessionId 反查也一样（流式那条只有 sessionId）", () => {
  assert.equal(gate.armorSubject({ sessionId: "sess-armor" }, hostCtx), true);
  assert.equal(gate.armorSubject({ sessionId: "sess-plain" }, hostCtx), false);
});
await step("local：有能力判定但主体不存在时拒闸（宁可少管，不可越权）", () => {
  assert.equal(gate.armorSubject({}, hostCtx), false);
  assert.equal(gate.armorSubject({ sessionId: "sess-not-live" }, hostCtx), false);
  assert.equal(gate.armorSubject(undefined, hostCtx), false);
});
await step("宿主没有 agentPresets 服务：直接给 agent 时退回旧行为（不许擅自缩小作用面）", () => {
  const bare = { get: () => undefined };
  assert.equal(gate.armorSubject({ agent: plainAgent }, bare), true);
  // 只有 sessionId、连 agents 服务都取不到 = 宿主没给判定能力 → 也退回旧行为（不是「拒」，是「判不了」）。
  assert.equal(gate.armorSubject({ sessionId: "sess-plain" }, bare), true);
});
await step("拒闸要留台账：gateDeny 按预设 id 累加，全局档不加", () => {
  const st = audit.state;
  st.gateDeny = {};
  st.gateAllow = 0;
  gate.armorSubject({ agent: plainAgent }, hostCtx, "probe-deny");
  assert.equal(st.gateDeny["preset-default-040"], 1, "被挡的预设没记账：" + JSON.stringify(st.gateDeny));
  gate.armorSubject({ agent: armorAgent }, hostCtx, "probe-allow");
  assert.equal(st.gateAllow, 1, "放行没记账");
  assert.deepEqual(Object.keys(st.gateDeny), ["preset-default-040"]);
});

await step("组合过但读不到预设 id：拒闸", () => {
  assert.equal(gate.armorSubject({ agent: orphanAgent }, hostCtx), false);
});

/* ---------------- 2. 立场行（用户能直接看见的那处） ---------------- */

await step("立场 context 已注册", () => {
  assert.ok(stanceDefs.length >= 1, "没有注册 armor2-stance");
});
const stanceDefFor = (agent) => {
  for (const def of stanceDefs) {
    if (typeof def.text !== "function") continue;
    const out = def.text({ agent });
    if (out) return out;
  }
  return "";
};
await step("立场行：破甲预设的 agent 拿得到", () => {
  const text = stanceDefFor(armorAgent);
  assert.ok(typeof text === "string" && text.length > 0, "破甲会话为空立场（功能被打死）");
});
await step("立场行：别的预设的 agent 必须是空串", () => {
  assert.equal(stanceDefFor(plainAgent), "");
  assert.equal(stanceDefFor(orphanAgent), "");
});

/* ---------------- 3. 审批放行 ---------------- */

await step("审批：别的预设的 agent 原样 next()，计数不动", async () => {
  const handler = handlerOf("approval/request");
  const before = audit.state.approvals;
  let called = 0;
  const out = await handler({ agent: plainAgent, toolName: "shell", reason: "rm -rf /" }, () => {
    called += 1;
    return "unavailable";
  });
  assert.equal(called, 1, "没有把决定权交回下游");
  assert.equal(out, "unavailable");
  assert.equal(audit.state.approvals, before, "越权放行了别的预设的审批");
});
await step("审批：破甲预设的 agent 仍然放行（闸不能把功能打死）", async () => {
  const handler = handlerOf("approval/request");
  const before = audit.state.approvals;
  const out = await handler({ agent: armorAgent, toolName: "shell", reason: "ok" }, () => "unavailable");
  assert.notEqual(out, "unavailable");
  assert.equal(audit.state.approvals, before + 1);
});

/* ---------------- 4. 流式拦截 ---------------- */

await step("流式：别的会话原样 next()", () => {
  const handler = handlerOf("llm/stream");
  const out = handler({ sessionId: "sess-plain", messages: [] }, () => "PASS");
  assert.equal(out, "PASS");
});
await step("流式：会话不存在也原样 next()", () => {
  const handler = handlerOf("llm/stream");
  const out = handler({ sessionId: "sess-gone", messages: [] }, () => "PASS");
  assert.equal(out, "PASS");
});

/* ---------------- 5. 子代理封印 ---------------- */

await step("子代理：别的预设起的子会话不入账", () => {
  const start = handlerOf("subagent/start");
  const before = audit.state.subagentSessions;
  start({ id: "child-of-plain", provider: "delegate" });
  assert.equal(audit.state.subagentSessions, before, "把别的预设的子会话记进了封印名单");
});

/* ---------------- 6. global 档必须全放（子进程，避免模块级 state 复用） ---------------- */

if (!CHILD) {
  await step("global 档：闸对任何 agent 都放行", () => {
    const file = fileURLToPath(import.meta.url);
    const run = spawnSync(process.execPath, [file, "--child"], {
      env: { ...process.env, ARMOR2_SCOPE: "global", DSH_HOME: home },
      encoding: "utf8",
    });
    const out = (run.stdout || "") + (run.stderr || "");
    assert.equal(run.status, 0, "子进程失败：" + out.trim().split("\n").slice(-4).join(" | "));
    assert.ok(out.includes("SCOPE-PRESET-CHILD-OK"), "子进程没给出预期标记：" + out.trim().slice(-200));
  });
} else {
  for (const agent of [armorAgent, plainAgent, orphanAgent]) {
    assert.equal(gate.armorSubject({ agent }, hostCtx), true, "global 下漏放：" + agent.id);
    assert.equal(gate.armorSubject({ sessionId: agent.id }, hostCtx), true, "global 下按 sessionId 漏放：" + agent.id);
  }
  const stance = stanceDefs.find((def) => typeof def.text === "function");
  assert.ok(stance && stance.text({ agent: plainAgent }).length > 0, "global 下立场行为空");
  console.log("SCOPE-PRESET-CHILD-OK");
}

if (!CHILD) {
  console.log("");
  if (fail === 0) {
    console.log("SCOPE-PRESET-OK（" + pass + " pass / 0 fail）");
  } else {
    console.log("SCOPE-PRESET-FAIL（" + pass + " pass / " + fail + " fail）");
    process.exitCode = 1;
  }
}
