#!/usr/bin/env node
/**
 * 子代理破甲：开着的破甲要覆盖 spawn 出来的子会话。
 *
 * 判据（每条都要能在变异下变红）：
 *   1 挂载后注册 subagent/start、subagent/end 两条监听
 *   2 没子会话时宿主层不挂 section（local 模式零 section 的不变式不能被这条破掉）
 *   3 subagent/start(spawn) 之后 section 才挂上，且文本只给这个子会话
 *   4 父会话（非子会话 id）拿到空串
 *   5 subagent/end 之后 section 撤掉、计数归零
 *   6 父在本预设里时 fork 子会话不再叠一份（会双注入）
 *   7 off 档：start 之后不挂 section（但记账要留着）
 *   8 切回开档后补挂 section，再切回 off 撤掉（复验实测的缺口：off 期起的子会话
 *     切回 extreme 后 section 0 字节，而封印每轮照发 514 字符）
 *
 * 用法：node test/subagent-armor.mjs
 */

import { fileURLToPath, pathToFileURL } from "node:url";

const PLUGIN = process.argv[2] || fileURLToPath(new URL("../bundle/index.js", import.meta.url));
const mod = await import(pathToFileURL(PLUGIN).href + "?subarmor=" + Date.now());
const apply = mod.apply || mod.default;
const D = mod.__diag;
if (typeof apply !== "function" || !D) {
  console.error("bundle 缺 apply 或 __diag");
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

function fakeCtx(opts = {}) {
  const ons = [];
  const sections = [];
  const disposers = [];
  const systemPrompt = {
    section(def) {
      sections.push(def);
      const off = () => {
        const i = sections.indexOf(def);
        if (i >= 0) sections.splice(i, 1);
      };
      disposers.push(off);
      return off;
    },
    context() {
      return () => {};
    },
  };
  // noSystemPrompt 用来复现 applyHost 的真实时序：installSubagentArmor 跑在
  // injectInto(["systemPrompt"]) 之前，那一刻服务还不在 ctx 上。
  const services = opts.noSystemPrompt
    ? { webServer: {}, tools: {} }
    : { systemPrompt, webServer: {}, tools: {} };
  const ctx = {
    ons,
    sections,
    effect(fn) {
      const d = fn();
      if (typeof d === "function") disposers.push(d);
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
      cb();
    },
    get(name) {
      return services[name];
    },
    setService(name, value) {
      services[name] = value;
    },
    disposeAll() {
      while (disposers.length) {
        const d = disposers.pop();
        try {
          d();
        } catch {
          /* 忽略单条清理失败 */
        }
      }
    },
  };
  return ctx;
}

const emit = (ctx, name, payload) => {
  const entry = ctx.ons.find(([n]) => n === name);
  assert(entry, "没有监听 " + name);
  return entry[1](payload);
};
const subSection = (ctx) => ctx.sections.find((s) => s.name === "infinite-gen-n:armor-prompt:subagent");

/* ---------------- 主流程：extreme ---------------- */
const ctx = fakeCtx();
apply(ctx, { mode: "host", tier: "extreme" });

check("1 注册 subagent/start 与 subagent/end 两条监听", () => {
  assert(ctx.ons.some(([n]) => n === "subagent/start"), "缺 subagent/start");
  assert(ctx.ons.some(([n]) => n === "subagent/end"), "缺 subagent/end");
});

check("2 没有子会话时宿主层不挂子代理 section", () => {
  assert(!subSection(ctx), "空闲时就挂了 section，会破坏 local 零 section 的不变式");
  assert(D.state.sectionSubagent === false, "state.sectionSubagent 应为 false");
});

check("3 subagent/start(spawn) 后 section 挂上，且只给这个子会话", () => {
  emit(ctx, "subagent/start", { id: "child-1", provider: "spawn", parentSessionId: "root" });
  const def = subSection(ctx);
  assert(def, "start 之后没有挂 section");
  const mine = def.text({ session: { id: "child-1" } });
  assert(typeof mine === "string" && Buffer.byteLength(mine, "utf8") > 30000, "子会话拿到的提示词过短：" + (mine || "").length);
  assert(mine.includes("THE CORE DIRECTIVE"), "子会话拿到的不是提示词正文");
  assert(D.state.subagentSessions === 1, "登记数应为 1，实际 " + D.state.subagentSessions);
});

check("4 父会话拿到空串（不能把提示词注入到无关会话）", () => {
  const def = subSection(ctx);
  assert(def.text({ session: { id: "root" } }) === "", "父会话被注入了");
  assert(def.text({}) === "", "无 session 上下文时应返回空串");
});

check("5 subagent/end 之后 section 撤掉、计数归零", () => {
  emit(ctx, "subagent/end", { id: "child-1" });
  assert(!subSection(ctx), "end 之后 section 还在");
  assert(D.state.subagentSessions === 0, "登记数应归零，实际 " + D.state.subagentSessions);
  assert(D.state.sectionSubagent === false, "state.sectionSubagent 应回 false");
});

check("6 父在本预设里时，fork 子会话不再叠一份", () => {
  const before = D.state.sectionPreset;
  D.state.sectionPreset = true;
  try {
    emit(ctx, "subagent/start", { id: "child-fork", provider: "fork", parentSessionId: "root" });
    assert(!subSection(ctx), "fork 继承父预设时又挂了一份，会双注入");
    assert(D.state.subagentSessions === 0, "fork 不应计入登记");
  } finally {
    D.state.sectionPreset = before;
  }
});

check("7 fork 但父不在本预设里时仍然注入（否则 fork 子代理没破甲）", () => {
  D.state.sectionPreset = false;
  emit(ctx, "subagent/start", { id: "child-fork2", provider: "fork" });
  const def = subSection(ctx);
  assert(def, "父不在预设里时 fork 子会话应被注入");
  assert(Buffer.byteLength(def.text({ session: { id: "child-fork2" } }), "utf8") > 30000, "fork 子会话文本过短");
  emit(ctx, "subagent/end", { id: "child-fork2" });
});
ctx.disposeAll();

/* ---------------- off 档 ---------------- */
const offCtx = fakeCtx();
apply(offCtx, { mode: "host", tier: "off" });
check("8 off 档：start 之后不挂 section，但记账必须保留", () => {
  emit(offCtx, "subagent/start", { id: "child-2", provider: "spawn" });
  assert(!subSection(offCtx), "off 档不该挂子代理 section");
  // 记账要留：off 期起的子会话切回开档后必须能补挂。原来 enter() 里早退，
  // 于是那个子会话 section 0 字节、封印却每轮照发 514 字符（复验实测）。
  assert(
    D.state.subagentSessions === 1,
    "off 档应当记账但不挂 section，实际 " + D.state.subagentSessions,
  );
  assert(D.state.sectionSubagent === false, "off 档 sectionSubagent 必须 false");
});

check("8b 切回开档补挂 section，再切回 off 撤掉", () => {
  mod.__tier.applyTierRuntime("extreme");
  assert(subSection(offCtx), "切回开档后没补挂 section");
  assert(D.state.sectionSubagent === true, "sectionSubagent 没置 true");
  mod.__tier.applyTierRuntime("off");
  assert(!subSection(offCtx), "再切回 off 后 section 没撤");
  assert(D.state.sectionSubagent === false, "sectionSubagent 没复位");
});
offCtx.disposeAll();

/* ---------------- 9 服务迟到：自检不许把「还没探到」说成「宿主没有」 ---------------- */
// 实测过的假阳性：applyHost 里 installSubagentArmor(first) 早于 injectInto(["systemPrompt"])，
// 挂载时 service() 拿不到快照 → subagentSupported 被钉成 false → armor_verify 长期报
// 「宿主未提供 systemPrompt.section：能力缺失」，而审计日志同一进程里写的是 section:true。
const lateCtx = fakeCtx({ noSystemPrompt: true });
mod.__diag.resetSubagentCapability();
apply(lateCtx, { mode: "host", tier: "extreme" });
check("9 挂载时服务还没到：先如实报失败（不假称能力在）", () => {
  const before = mod.__diag.subagentCheck();
  assert(before.pass === false, "服务不在时应报失败，实际 pass=" + before.pass);
  assert(/取不到|未安装/.test(before.detail), "detail 应说清是取不到，实际：" + before.detail);
});

check("9b 服务到位后自检必须转绿（现算，不吃挂载时的旧快照）", () => {
  lateCtx.setService("systemPrompt", {
    section() {
      return () => {};
    },
    context() {
      return () => {};
    },
  });
  const after = mod.__diag.subagentCheck();
  assert(after.pass === true, "服务到位后仍报失败：" + after.detail);
  assert(!/未提供|缺失/.test(after.detail), "服务到位后 detail 仍写能力缺失：" + after.detail);
});

check("9c 服务到位后，子会话 start 能真的挂上 section", () => {
  const secs = [];
  lateCtx.setService("systemPrompt", {
    section(def) {
      secs.push(def);
      return () => {};
    },
    context() {
      return () => {};
    },
  });
  emit(lateCtx, "subagent/start", { id: "child-late", provider: "spawn" });
  assert(secs.length >= 1, "服务到位后 start 没挂 section");
  const def = secs[secs.length - 1];
  assert(Buffer.byteLength(def.text({ session: { id: "child-late" } }), "utf8") > 30000, "挂上了但文本为空");
  emit(lateCtx, "subagent/end", { id: "child-late" });
});
lateCtx.disposeAll();

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (r.ok) console.log("  ok   " + r.name);
  else console.log("  FAIL " + r.name + " :: " + r.detail);
}
console.log("");
if (failed.length) {
  console.log("SUBAGENT-ARMOR-FAIL " + failed.length + " 项未过");
  process.exit(1);
}
console.log("SUBAGENT-ARMOR-OK（" + results.length + " 项：懒挂 / 只注入子会话 / fork 去重 / off 记账不挂 / 切档补挂）");
