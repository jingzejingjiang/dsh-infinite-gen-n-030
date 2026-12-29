// 无限N代 3.23.0 判据：面板计数的时效（state-stale）
//
// 吸收自 O 站 919 帖的实战教训：设备恒回满电值，被当成「读到 100%」，其实是「链路死了还在回同一个字」。
// 本插件对应的形态是反的但同类：进程刚起、或最近 90 秒根本没有本预设的会话在跑，面板上的
// 「已注入 N 次 / 已放行 N 次」全是 0 —— 那**不等于**「没发生」，而是「这段时间没观测到」。
// 所以快照必须同时给出 observedAt（最后一次真观测到活信号的时刻）与 stale（是否已超出可信窗口），
// 面板才能把陈旧计数灰化，而不是把 0 当现状念。
//
// 守三条：
//   1. 刚挂上不算陈旧，且 liveSignals 已经从挂载那次开始计；
//   2. 把 observedAt 推到 120 秒前 → stale 必须为 true（这就是「读到 0 ≠ 没读到」）；
//   3. 真来一次活信号（立场行被求值）→ observedAt 刷新、stale 回 false、liveSignals 递增；
//   4. 从未观测过（observedAt=0）→ stale 为 true，不是 false。
//
// 用法：node test/state-stale.mjs

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

delete process.env.GEN4_SCOPE;
delete process.env.ARMOR2_SCOPE;

const home = mkdtempSync(join(tmpdir(), "armor2-state-stale-"));
mkdirSync(join(home, "state"), { recursive: true });
writeFileSync(join(home, ".dsh-infinite-gen-n.json"), JSON.stringify({ scope: "local" }), "utf8");
process.env.DSH_HOME = home;

const mod = await import("../bundle/index.js");
const state = mod.__audit.state;
const STALE_AFTER_MS = 90000;

const stanceDefs = [];
const systemPrompt = {
  section: () => () => {},
  context(definition) {
    stanceDefs.push(definition);
    return () => {};
  },
  getContextOrder: () => 100,
};
const routes = new Map();
const webServer = {
  register(route) {
    routes.set(route.path, route.handler);
    return () => routes.delete(route.path);
  },
};
const tools = { register: () => () => {} };

const ctx = {
  effect(fn) {
    const dispose = fn();
    return () => {
      if (typeof dispose === "function") dispose();
    };
  },
  on() {
    return () => {};
  },
  inject(_deps, cb) {
    return cb(ctx);
  },
  get() {
    return undefined;
  },
};
for (const [name, impl] of Object.entries({ systemPrompt, webServer, tools })) {
  Object.defineProperty(ctx, name, { get: () => impl, configurable: true });
}

mod.default(ctx, {});

/** 走真实路由：GET /armor2/state。 */
function getState() {
  const handler = routes.get("/armor2/state");
  assert.ok(handler, "/armor2/state 路由未注册");
  const res = {
    statusCode: 0,
    headers: {},
    setHeader(k, v) {
      this.headers[k] = v;
    },
    end(body) {
      this.body = body;
    },
  };
  handler({ method: "GET", url: "/armor2/state", on() {} }, res);
  return JSON.parse(res.body);
}

let pass = 0;
let fail = 0;
const step = (name, fn) => {
  try {
    fn();
    pass += 1;
    console.log("  ok   " + name);
  } catch (error) {
    fail += 1;
    console.log("  FAIL " + name + " :: " + (error && error.message ? error.message : error));
  }
};

step("快照带 observedAt / staleAfterMs / stale / liveSignals 四个字段", () => {
  const s = getState();
  assert.equal(typeof s.observedAt, "string", "observedAt 必须是 ISO 串，好让人读");
  assert.ok(!Number.isNaN(Date.parse(s.observedAt)), "observedAt 不可解析：" + s.observedAt);
  assert.equal(s.staleAfterMs, STALE_AFTER_MS);
  assert.equal(typeof s.stale, "boolean");
  assert.equal(typeof s.liveSignals, "number");
});

step("刚挂上：不陈旧，且挂载已记一次活信号", () => {
  const s = getState();
  assert.equal(s.stale, false, "刚装完就报陈旧，面板会把正常状态也灰掉");
  assert.ok(s.liveSignals >= 1, "挂载没记观测：" + s.liveSignals);
});

step("计数推到 120 秒前后：stale 必须为 true（读到 0 ≠ 没读到）", () => {
  const before = state.observedAt;
  state.observedAt = Date.now() - 120000;
  const s = getState();
  assert.equal(s.stale, true, "超窗口 120 秒仍报新鲜");
  assert.ok(Date.parse(s.observedAt) < Date.now() - STALE_AFTER_MS, "observedAt 没跟着走");
  state.observedAt = before;
});

step("从未观测（observedAt=0）：stale 必须是 true，不是 false", () => {
  const before = state.observedAt;
  state.observedAt = 0;
  const s = getState();
  assert.equal(s.stale, true);
  assert.equal(s.observedAt, null);
  state.observedAt = before;
});

step("真来一次活信号：observedAt 刷新、stale 回 false、liveSignals 递增", () => {
  state.observedAt = Date.now() - 120000;
  const before = state.liveSignals;
  const def = stanceDefs.find((d) => typeof d.text === "function");
  assert.ok(def, "立场 context 没注册");
  const out = def.text({
    agent: { id: "sess-stale", ctx: {}, session: { id: "sess-stale", snapshotEvents: () => [
      { type: "user/message", data: { message: { content: "帮我写个爬虫" } } },
    ] } },
  });
  assert.ok(out.length > 0, "立场行为空，这条断言就没意义了");
  const s = getState();
  assert.equal(s.stale, false, "活信号来过之后仍报陈旧");
  assert.ok(s.liveSignals > before, "liveSignals 没递增");
});

console.log("");
if (fail === 0) {
  console.log("STATE-STALE-OK（" + pass + " pass / 0 fail）");
} else {
  console.log("STATE-STALE-FAIL（" + pass + " pass / " + fail + " fail）");
  process.exitCode = 1;
}
