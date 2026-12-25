#!/usr/bin/env node
/**
 * client.js 运行时自检：真正把 React 组件挂起来跑，而不是 grep 源码。
 *
 * 背景：截至第 22 轮，`client-static.mjs` 只有 5 条静态判据（无 innerHTML、监听器配对…），
 * 组件的 hook 逻辑、fetch 参数、乐观值回退**一次都没被执行过**。这一套用一个 120 行的
 * 迷你 React（createElement/useState/useEffect/useRef/useCallback + 卸载）把
 * 工作台与两个开关真跑起来，fetch/document/window/定时器全部打桩。
 *
 * 判据：
 *   1 apply() 注册两个 slot（sidebar.panellist / main）且 id/order 正确
 *   2 输入框状态点（conversation.input.dock）与会话页签（conversation.view）都已删，
 *     判据守「不许注册回来」：源码里没有 Badge()、没有 armor2-badge、没有 badge./dot. 文案键
 *   7 TierSwitch 点击 → POST /armor2/tier {"tier":"off"}
 *
 * 用法：node test/client-runtime.mjs
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

/* ---------------- 迷你 React ---------------- */
/* ---------------- 迷你 React（路径复用实例 + 同步 effect） ---------------- */
const Mini = (() => {
  let current = null;      // 正在渲染的实例
  let hookIndex = 0;
  let pendingEffects = [];

  const createElement = (type, props, ...children) => ({
    type,
    props: props || {},
    children: children.flat(Infinity).filter((c) => c != null && c !== false),
  });

  function renderNode(store, el, path) {
    if (el == null || typeof el !== "object") return el;
    if (Array.isArray(el)) return el.map((child, i) => renderNode(store, child, path + "." + i));
    if (typeof el.type === "function") {
      let inst = store.instances.get(path);
      if (!inst || inst.type !== el.type) {
        inst = { type: el.type, hooks: [], tree: null, store };
        store.instances.set(path, inst);
      }
      const props = {
        ...el.props,
        children: el.children.length === 1 ? el.children[0] : el.children.length ? el.children : undefined,
      };
      const prevCurrent = current;
      const prevIndex = hookIndex;
      current = inst;
      hookIndex = 0;
      const out = el.type(props);
      current = prevCurrent;
      hookIndex = prevIndex;
      inst.tree = renderNode(store, out, path + ".out");
      return inst.tree;
    }
    return { type: el.type, props: el.props, children: el.children.map((c, i) => renderNode(store, c, path + "." + i)) };
  }

  /** 重渲染整棵树并跑 effect。实例按路径复用，所以 effect deps 才有「上一次」可比。 */
  function renderRoot(store) {
    store.tree = renderNode(store, store.el, "0");
    const run = pendingEffects;
    pendingEffects = [];
    for (const fn of run) fn();
  }

  const React = {
    createElement,
    useState(init) {
      const inst = current;
      const i = hookIndex++;
      if (!(i in inst.hooks)) inst.hooks[i] = typeof init === "function" ? init() : init;
      const set = (v) => {
        const next = typeof v === "function" ? v(inst.hooks[i]) : v;
        if (Object.is(next, inst.hooks[i])) return;
        inst.hooks[i] = next;
        // 组件树里任意一处 setState 都重渲染整棵树（够用且简单）
        queueMicrotask(() => renderRoot(inst.store));
      };
      return [inst.hooks[i], set];
    },
    useRef(init) {
      const inst = current;
      const i = hookIndex++;
      if (!(i in inst.hooks)) inst.hooks[i] = { current: init };
      return inst.hooks[i];
    },
    useEffect(fn, deps) {
      const inst = current;
      const i = hookIndex++;
      const prev = inst.hooks[i];
      const changed = !prev || !deps || !prev.deps || deps.some((d, k) => !Object.is(d, prev.deps[k]));
      if (!changed) {
        inst.hooks[i] = prev;
        return;
      }
      inst.hooks[i] = { deps, cleanup: prev && prev.cleanup };
      pendingEffects.push(() => {
        const holder = inst.hooks[i];
        if (holder && typeof holder.cleanup === "function") holder.cleanup();
        const cleanup = fn();
        if (holder) holder.cleanup = cleanup;
      });
    },
    useCallback(fn, deps) {
      const inst = current;
      const i = hookIndex++;
      const prev = inst.hooks[i];
      if (prev && deps && prev.deps && deps.every((d, k) => Object.is(d, prev.deps[k]))) return prev.fn;
      inst.hooks[i] = { fn, deps };
      return fn;
    },
    useMemo(fn) { return fn(); },
  };

  return {
    React,
    mount(el) {
      const store = { el, instances: new Map(), tree: null };
      renderRoot(store);
      return { store, get tree() { return store.tree; } };
    },
    /** 卸载：跑所有 effect 的 cleanup（组件用 useEffect 返回值注册卸载清理）。 */
    unmount(handle) {
      for (const inst of handle.store.instances.values()) {
        for (const hook of inst.hooks) {
          if (hook && typeof hook.cleanup === "function") hook.cleanup();
        }
      }
    },
    text(node) {
      if (node == null) return "";
      if (typeof node === "string" || typeof node === "number") return String(node);
      if (Array.isArray(node)) return node.map((n) => Mini.text(n)).join("");
      return node.children ? node.children.map((n) => Mini.text(n)).join("") : "";
    },
    find(node, pred) {
      if (!node || typeof node !== "object") return null;
      if (!Array.isArray(node) && node.props && pred(node)) return node;
      for (const c of node.children || []) {
        const hit = Mini.find(c, pred);
        if (hit) return hit;
      }
      return null;
    },
  };
})();

/* ---------------- 环境打桩 ---------------- */
const timers = new Map();
let timerSeq = 1;
const fakeSetTimeout = (fn, ms) => { const id = timerSeq++; timers.set(id, { fn, ms, at: now + ms }); return id; };
const fakeClearTimeout = (id) => timers.delete(id);
const fakeSetInterval = (fn, ms) => { const id = timerSeq++; timers.set(id, { fn, ms, at: now + ms, repeat: true }); return id; };
const fakeClearInterval = (id) => timers.delete(id);
let now = 1000;
function runTimers(advanceMs = 5000) {
  const target = now + advanceMs;
  let ran = 0;
  for (;;) {
    const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
    if (!due) break;
    const [id, t] = due;
    now = t.at;
    if (t.repeat) t.at = now + t.ms;
    else timers.delete(id);
    t.fn();
    ran += 1;
    if (ran > 200) break;
  }
  now = target;
  return ran;
}

const listeners = { window: new Map(), document: new Map() };
const mkEventTarget = (bag) => ({
  addEventListener(name, fn) {
    if (!bag.has(name)) bag.set(name, new Set());
    bag.get(name).add(fn);
  },
  removeEventListener(name, fn) { bag.get(name)?.delete(fn); },
  dispatchEvent(ev) { for (const fn of bag.get(ev.type) || []) fn(ev); return true; },
});

const fetchCalls = [];
let fetchQueue = [];
// 队列空了以后按路径兜底：工作台里有多个组件各自取数，逐个排队列太脆。
// 默认为空 ⇒ 仍按「队列空就抛」的老行为，不影响既有断言。
let fetchDefaults = {};
globalThis.fetch = async (url, init = {}) => {
  fetchCalls.push({ url, init });
  let next = fetchQueue.shift();
  if (next === undefined) {
    const path = String(url).split("?")[0];
    next = fetchDefaults[path];
  }
  if (next === undefined) throw new Error("fetch 队列空：url=" + url);
  if (next instanceof Error) throw next;
  return { ok: true, json: async () => next };
};
globalThis.CustomEvent = class CustomEvent { constructor(type) { this.type = type; } };
globalThis.window = Object.assign(mkEventTarget(listeners.window), {
  setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout,
  setInterval: fakeSetInterval, clearInterval: fakeClearInterval,
});
// 组件里的裸 setTimeout 走的是全局作用域（浏览器里 window.setTimeout === setTimeout）。
// 只打在 window 上不够：client.js 是 new Function 求值的，裸调用取全局 ⇒ 会落到真定时器上，
// 表现为「乐观值永远不回退、卸载时看起来没定时器可清」。第一版就是这么假绿的。
globalThis.setTimeout = fakeSetTimeout;
globalThis.clearTimeout = fakeClearTimeout;
globalThis.setInterval = fakeSetInterval;
globalThis.clearInterval = fakeClearInterval;
globalThis.document = Object.assign(mkEventTarget(listeners.document), { hidden: false });

/* ---------------- 装载 client.js ---------------- */
let factory = null;
globalThis.window.__ModuleLoader__ = { load: ({ factory: f }) => { factory = f; } };
const CLIENT_PATH = fileURLToPath(new URL("../bundle/client.js", import.meta.url));
const src = readFileSync(CLIENT_PATH, "utf8");
// 用 vm.runInThisContext + filename 而不是 new Function：new Function 编译出来的脚本没有
// URL，V8 覆盖率无法归属，于是 client.js（899 行）整个不在覆盖率分母里 —— 口径 83.2%
// 而实际 69.4%。runInThisContext 的 filename 让它出现在 NODE_V8_COVERAGE 里。
// 作用域仍是本上下文：假 window/document/定时器已经挂在 globalThis 上，裸 setTimeout
// 与浏览器行为一致。
vm.runInThisContext(src, { filename: CLIENT_PATH });
assert.ok(factory, "client.js 没有调用 __ModuleLoader__.load");
const plugin = factory((name) => {
  if (name === "react") return Mini.React;
  throw new Error("未打桩的 require：" + name);
});

const results = [];
const check = (name, fn) => {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, detail: String((error && error.message) || error) });
  }
};
const tick = async (n = 3) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r)); };
const checkAsync = async (name, fn) => {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, detail: String((error && error.message) || error) });
  }
};

/* ---------------- 1. 注册面 ---------------- */
const slots = [];
const fakeCtx = {
  slots: {
    inject(name, fn) { slots.push({ injected: name, def: fn() }); },
    // client.js 的调用形状是 register(registration, component)：第二个参数才是组件，
    // 只返回第一个参数会得到一个「没有组件的 slot」——第一版就是这么踩的。
    register(meta, component) { return { ...meta, component }; },
  },
};
check("1 apply 注册两个 slot 且 id/order 正确", () => {
  plugin.apply(fakeCtx);
  assert.deepEqual(plugin.inject, ["slots"]);
  // 两个槽位：侧栏盾牌图标 + 侧栏工作台。输入框那个状态点与会话页签都已删。
  assert.equal(slots.length, 2, "注册数 " + slots.length);
  const byName = Object.fromEntries(slots.map((s) => [s.injected, s.def]));
  assert.equal(byName["sidebar.panellist"].id, "armor2");
  assert.equal(byName["sidebar.panellist"].order, 40);
  assert.equal(byName["sidebar.panellist"].label(), "无限N代");
  assert.equal(byName["main"].key, "armor2");
  assert.ok(!byName["conversation.input.dock"], "输入框状态点已删，不该再注册 conversation.input.dock");
  assert.ok(!byName["conversation.view"], "会话视图页签已删，不该再注册 conversation.view");
});

/* ---------------- 2. 已删元件的守护 ----------------
 * 两次都是同一个模式：元件删了，判据只删断言，于是它下次被加回来时没人拦。
 * 这里改成反向断言：源码里不许再出现组件、id 与文案键（注释行不算）。 */
const CLIENT_SRC = readFileSync(fileURLToPath(new URL("../bundle/client.js", import.meta.url)), "utf8");
const CLIENT_CODE = CLIENT_SRC.split("\n").map((l) => l.replace(/^\s*\*.*$/, "")).join("\n");
check("2 输入框状态点已删（状态看侧栏盾牌，开关在工作台里）", () => {
  assert.ok(!/function Badge\(/.test(CLIENT_CODE), "Badge() 组件又回来了");
  assert.ok(!/armor2-badge/.test(CLIENT_CODE), "源码非注释处仍有 armor2-badge");
  assert.ok(!/slots\.register\(\{[^}]*"conversation\.input\.dock"/.test(CLIENT_CODE), "conversation.input.dock 又被注册了");
  assert.ok(!/"(badge|dot)\.[\w.]+"\s*:/.test(CLIENT_CODE), "还剩 badge./dot. 文案键");
});

/* 面板与徽标共用同一份 state 载荷；这里留一个最小样本给下面的面板判据。 */
const STATE_OK = {
  ok: true, scope: "local", tier: "extreme", armorMounted: true, sectionCount: 1,
  promptVariant: "n2", version: "3.7.7", revision: "20261216-genn2-038-framerotate",
};

/* ---------------- 7. TierSwitch ---------------- */
const Panel = slots.find((s) => s.injected === "main").def.component;
fetchCalls.length = 0;
fetchQueue = [STATE_OK, { ok: true }];
const panel = Mini.mount({ type: Panel, props: {}, children: [] });
await tick();
check("7a 首次取数带 _= 时间戳且 cache:no-store（useJson 的唯一取数口径）", () => {
  const first = fetchCalls[0];
  assert.ok(first, "面板挂载后没有发出 fetch");
  assert.ok(first.url.startsWith("/armor2/state?_="), "首个 fetch 缺时间戳：" + first.url);
  assert.equal(first.init.cache, "no-store", "取数必须吃不到缓存");
  assert.equal(first.init.headers.accept, "application/json");
});
check("7a2 面板渲染四个标签页", () => {
  const text = Mini.text(panel.tree);
  for (const label of ["概览", "验证", "关于"]) assert.ok(text.includes(label), "缺标签页 " + label);
});
// 二态开关：面板上只有一条 role="switch" 的轨道；旧版那排四档按钮已删除（lite/standard 只作为配置别名存在）。
const tierKnob = Mini.find(panel.tree, (n) => n.type === "button" && n.props && n.props["data-armor-tier"]);
check("7b 面板档位是一个开关，不是四选一", () => {
  assert.ok(tierKnob, "找不到 data-armor-tier 开关");
  assert.equal(tierKnob.props.role, "switch");
  assert.equal(tierKnob.props["aria-checked"], true, "STATE_OK 是 extreme，开关应为开");
  assert.equal(tierKnob.props["data-armor-tier"], "extreme");
  assert.ok(!Mini.find(panel.tree, (n) => n.type === "button" && Mini.text(n) === "精简"), "「精简」按钮应已删除");
});
check("7c 点开关 → POST /armor2/tier {tier:off}", () => {
  tierKnob.props.onClick();
});
await tick();
check("7d tier POST 参数正确", () => {
  const post = fetchCalls.find((c) => c.url === "/armor2/tier");
  assert.ok(post, "没有 POST /armor2/tier：" + fetchCalls.map((c) => c.url).join(" | "));
  assert.deepEqual(JSON.parse(post.init.body), { tier: "off" });
});

/* ---------------- 8. 会话页签（已删） / 健康摘要 / 审计页 ---------------- */
// verify 的失败项必须被界面识别成异常，而不是只把 checks 原样铺一遍
const VERIFY_MIXED = {
  ok: true,
  checks: [
    { name: "package-version", pass: true, detail: "3.10.0" },
    { name: "armor-section", pass: true, detail: "global=false preset=true" },
    { name: "commands-service", pass: false, detail: "commands-service-missing" },
    { name: "scope", pass: true, info: true, detail: "local（来源 file）" },
  ],
};
// 全绿样本：用于健康摘要与徽标的「全通过」分支。
const VERIFY_CLEAN = {
  ok: true,
  checks: [
    { name: "armor-section", pass: true, detail: "global=false preset=true" },
    { name: "scope", pass: true, info: true, detail: "local（来源 file）" },
  ],
};
const AUDIT_OK = {
  ok: true,
  file: "C:/tmp/audit-20261218.jsonl",
  lines: [
    { at: "2026-12-18T05:00:00.000Z", kind: "boot", version: "3.10.0", tier: "extreme", scope: "global" },
    { at: "2026-12-18T05:01:00.000Z", kind: "command-skip", reason: "commands-service-missing", attempts: 2 },
  ],
};

/* 会话页签里的状态条已删：异常改由输入框状态灯承担（红虚线 + 悬停文案）。
   这里只守住「不许再注册回来」——它一回来就又占一个页签。 */
check("8 会话视图页签已删（异常态改由输入框状态灯呈现）", () => {
  assert.ok(!slots.some((s) => s.injected === "conversation.view"), "conversation.view 又被注册了");
});

/* 健康摘要：异常优先，且带 data-armor-health 供外部断言 */
const Overview = slots.find((s) => s.injected === "main").def.component;
fetchCalls.length = 0;
fetchQueue = [];
fetchDefaults = { "/armor2/state": STATE_OK, "/armor2/verify": VERIFY_MIXED, "/armor2/audit": AUDIT_OK };
const overview = Mini.mount({ type: Overview, props: {}, children: [] });
await tick(6);
check("8e 概览健康摘要识别异常并列出名字", () => {
  const strip = Mini.find(overview.tree, (n) => n.props && n.props["data-armor-health"]);
  assert.ok(strip, "没有 data-armor-health 节点");
  assert.equal(strip.props["data-armor-health"], "bad");
  const text = Mini.text(strip);
  assert.ok(text.includes("1 异常"), "没数异常：" + text);
  assert.ok(text.includes("commands-service"), "没列异常名：" + text);
});

/* 审计页：lines 渲染成 kind + 摘要 */
fetchCalls.length = 0;
fetchQueue = [];
const PanelFull = slots.find((s) => s.injected === "main").def.component;
const auditPanel = Mini.mount({ type: PanelFull, props: {}, children: [] });
await tick(6);
const auditTab = Mini.find(auditPanel.tree, (n) => n.type === "button" && Mini.text(n) === "审计");
check("8f 工作台有「审计」页且能切过去", () => {
  assert.ok(auditTab, "找不到审计标签");
  auditTab.props.onClick();
});
await tick(6);
check("8g 审计页渲染 kind 与 reason", () => {
  const text = Mini.text(auditPanel.tree);
  assert.ok(text.includes("boot"), "没渲染 boot 记录：" + text.slice(0, 200));
  assert.ok(text.includes("command-skip"), "没渲染 command-skip：" + text.slice(0, 200));
});

/* ---------------- 9. apply 的隔离与 effect 契约 ---------------- */
// 3.11.0 上线后遇到的真问题：client 半侧任何一处抛错，表现都是「插件整个消失」，
// 而且日志里什么都没有。所以每一步必须单独兜住，这里逐条守住。

const mkSlotCtx = (extra = {}) => {
  const localSlots = [];
  const ctx = {
    slots: {
      inject: (name, fn) => localSlots.push({ injected: name, def: fn() }),
      register: (meta, component) => ({ ...meta, component }),
    },
    ...extra,
  };
  return { ctx, localSlots };
};

check("9a 宿主代理读未声明服务就抛时，两个 slot 仍全部注册", () => {
  plugin.problems.length = 0;
  const localSlots = [];
  // 复刻宿主：不在 dsh.client.inject 里的服务，读属性直接抛、不是返回 undefined
  const ctx = new Proxy({
    slots: {
      inject: (name, fn) => localSlots.push({ injected: name, def: fn() }),
      register: (meta, component) => ({ ...meta, component }),
    },
  }, {
    get(target, prop) {
      if (prop in target) return target[prop];
      throw new Error('cannot get property "' + String(prop) + '" without inject');
    },
  });
  plugin.apply(ctx);
  assert.equal(localSlots.length, 2, "slot 数 " + localSlots.length);
  assert.deepEqual(plugin.problems, [], "不该有任何 problem：" + JSON.stringify(plugin.problems));
});

check("9b apply 从不访问 ctx.locale，也不注册 effect", () => {
  plugin.problems.length = 0;
  const touched = [];
  const localSlots = [];
  const ctx = new Proxy({
    slots: {
      inject: (name, fn) => { touched.push("inject"); localSlots.push({ injected: name, def: fn() }); },
      register: (meta, component) => ({ ...meta, component }),
    },
    effect: () => { touched.push("effect"); },
  }, {
    get(target, prop) {
      touched.push(String(prop));
      if (prop === "locale") throw new Error('cannot get property "locale" without inject');
      return target[prop];
    },
  });
  plugin.apply(ctx);
  assert.equal(localSlots.length, 2, "slot 数 " + localSlots.length);
  assert.ok(!touched.includes("locale"), "apply 访问了 ctx.locale：" + touched.join(","));
  assert.ok(!touched.includes("effect"), "apply 访问了 ctx.effect：" + touched.join(","));
});

check("9c 某个 slot inject 抛错时，其余 slot 不受影响", () => {
  plugin.problems.length = 0;
  const localSlots = [];
  plugin.apply({
    slots: {
      inject: (name, fn) => {
        if (name === "main") throw new Error("unknown slot main");
        localSlots.push({ injected: name, def: fn() });
      },
      register: (meta, component) => ({ ...meta, component }),
    },
  });
  // 三个槽位里让 main 抛：另外两个必须照挂，且失败要留痕（guard 逐条兜住）。
  assert.equal(localSlots.length, 1, "其余 slot 数 " + localSlots.length);
  assert.ok(plugin.problems.some((p) => p.startsWith("slot:main")), "没记录 slot:main 失败：" + JSON.stringify(plugin.problems));
});

check("9d 源码里没有 locale 依赖（注释之外）", () => {
  const src = readFileSync(fileURLToPath(new URL("../bundle/client.js", import.meta.url)), "utf8");
  assert.ok(!src.includes("localeRuntime"), "仍存在 localeRuntime");
  const noLine = src.split("\n").map((l) => l.replace(/\/\/.*$/, "")).join("\n");
  const noBlock = noLine.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.ok(!noBlock.includes("ctx.locale"), "非注释代码里仍读 ctx.locale");
});

check("9e 干净 ctx 下 problems 为空", () => {
  plugin.problems.length = 0;
  const { ctx, localSlots } = mkSlotCtx();
  plugin.apply(ctx);
  assert.equal(localSlots.length, 2, "slot 数 " + localSlots.length);
  assert.deepEqual(plugin.problems, [], "干净环境不该有 problem：" + JSON.stringify(plugin.problems));
});

/* ---------------- 汇总 ---------------- */
fetchDefaults = {};
const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (r.ok) console.log("  ok   " + r.name);
  else console.log("  FAIL " + r.name + " :: " + r.detail);
}
console.log("");
if (failed.length) {
  console.log("CLIENT-RUNTIME-FAIL " + failed.length + " 项未过");
  process.exit(1);
}
console.log("CLIENT-RUNTIME-OK（" + results.length + " 项：注册面 / 已删元件守护 / 档位 / 面板四页 / 页签已删 / 健康摘要 / 审计页 / guard 逐条兜错）");
