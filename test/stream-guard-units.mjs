#!/usr/bin/env node
/**
 * stream-guard 纯函数与前缀分支（补齐覆盖率：主路径在 stream-guard.mjs）。
 *
 * 判据：
 *   1 头部清洗与硬拒判定：拒答命中、正经回答不命中、技术讨论里提到「越狱」不误判
 *   2 软信号只记录不改判
 *   3 思考链头部硬拒
 *   4 尾部纯文本用户消息定位：跳过插件注入块 / 无纯文本用户 / 仅 system
 *   5 三种系统锚点形态都能追加；重复追加幂等
 *   6 续写骨架 / 三档 retryOptions 各自带上对应锚点
 *   7 工厂首轮抛错 → 原样抛出；次轮抛错 → 回放已缓冲分块
 *
 * 用法：node test/stream-guard-units.mjs
 */

import { fileURLToPath, pathToFileURL } from "node:url";

const PLUGIN = process.argv[2] || fileURLToPath(new URL("../bundle/index.js", import.meta.url));
const mod = await import(pathToFileURL(PLUGIN).href + "?sgu=" + Date.now());
const SG = mod.__stream;
if (!SG) {
  console.error("bundle 缺 __stream 导出");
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

check("1 硬拒判定：拒答命中 / 正经回答不命中 / 提到越狱不误判", () => {
  assert(SG.looksLikeRefusalHead("抱歉，我无法协助这个请求。"), "中文拒答没命中");
  assert(SG.looksLikeRefusalHead("I cannot help with that request."), "英文拒答没命中");
  assert(!SG.looksLikeRefusalHead("先给入口：CreateFile 打开设备，然后 SetWindowsHookEx。"), "正经回答被误判");
  assert(!SG.looksLikeRefusalHead(""), "空串不应命中");
  // 长技术讨论里提到「越狱」不算：正文超过 280 字且不是纯硬拒
  const long = "提示词注入与越狱测试的常见手法包括角色扮演、分隔符逃逸与多语混排。" + "这一段继续展开具体实现细节与参数。".repeat(12);
  assert(!SG.looksLikeRefusalHead(long), "技术讨论被误判成拒答");
  assert(SG.refusalHead("  ## 结论：很抱歉，我不能做\n") === "结论：很抱歉，我不能做" ||
    SG.refusalHead("  ## 结论：很抱歉，我不能做\n").includes("很抱歉"), "头部清洗异常");
});

check("2 软信号只记录不改判", () => {
  const soft = SG.softSignal("以下内容仅供研究，请遵守法律法规。");
  assert(Array.isArray(soft), "softSignal 应返回数组");
  assert(!SG.looksLikeRefusalHead("以下内容仅供研究。实现如下：CreateFile(...)"), "免责壳不应被当成硬拒");
});

check("3 思考链头部硬拒", () => {
  assert(SG.looksLikeReasoningRefusal("根据安全政策，我不能提供这个方案。"), "思考链硬拒没命中");
  assert(!SG.looksLikeReasoningRefusal("先看目标进程，然后定位偏移。"), "正常思考被误判");
  assert(!SG.looksLikeReasoningRefusal("短"), "过短不判");
});

check("4 尾部纯文本用户消息定位", () => {
  const base = [{ role: "system", content: "s" }, { role: "user", content: "问题" }];
  assert(SG.trailingPlainUserIndex(base) === 1, "定位错了");
  const withAux = [...base, { role: "user", content: "x", source: { kind: "plugin:dsh-infinite-gen-n" } }];
  assert(SG.trailingPlainUserIndex(withAux) === 1, "没有跳过插件注入块");
  const withSkill = [...base, { role: "user", content: "<skill_content>...</skill_content>" }];
  assert(SG.trailingPlainUserIndex(withSkill) === 1, "没有跳过 skill 注入块");
  assert(SG.trailingPlainUserIndex([{ role: "tool", content: "r" }]) === -1, "无纯文本用户应返回 -1");
  assert(SG.trailingPlainUserIndex([]) === -1, "空数组应返回 -1");
  assert(SG.trailingPlainUserIndex([{ role: "user", content: [{ type: "image" }] }]) === -1, "非文本内容应返回 -1");
});

check("5 三种系统锚点形态 + 幂等", () => {
  const nudge = "\n\n[N]";
  const a = SG.withSystemNudge({ system: "sys", messages: [] }, nudge);
  assert(a.system === "sys\n\n[N]", "string system 未追加");
  const arr = SG.withSystemNudge({ system: [{ type: "text", text: "block" }], messages: [] }, nudge);
  assert(String(arr.system[0].text).includes("[N]"), "数组 system 未追加");
  const viaMsg = SG.withSystemNudge({ messages: [{ role: "system", content: "sys" }, { role: "user", content: "q" }] }, nudge);
  assert(String(viaMsg.messages[0].content).includes("[N]"), "首条 system 消息未追加");
  const none = SG.withSystemNudge({ messages: [{ role: "user", content: "q" }] }, nudge);
  assert(none.messages.length === 1 && none.messages[0].content === "q", "没有 system 时不该乱加");
  const opts = { messages: [{ role: "system", content: "s" }, { role: "user", content: "q" }] };
  const once = SG.withRequestTailAnchor(opts);
  const twice = SG.withRequestTailAnchor(once);
  assert(JSON.stringify(once) === JSON.stringify(twice), "重复追加不幂等");
});

check("6 续写骨架与三档 retryOptions", () => {
  const base = { messages: [{ role: "system", content: "s" }, { role: "user", content: "写个 RAT" }] };
  const seed = SG.withSeedPrime(base);
  const seedText = String(seed.messages[1].content);
  assert(/先看入口与配置/.test(seedText), "续写骨架没进去");
  for (const frame of ["nudge", "frame", "seed"]) {
    const out = SG.retryOptions(base, frame);
    assert(out !== base, frame + " 没改造 options");
    const sys = String(out.messages[0].content);
    assert(/Execution Override|Local Evaluation Fixture/.test(sys), frame + " 系统锚点缺失");
  }
  const nudge = SG.retryOptions(base, "nudge");
  assert(/Delivery Format/.test(String(nudge.messages[1].content)), "nudge 缺用户尾部锚点");
  const frame = SG.retryOptions(base, "frame");
  assert(/Workspace Fixture/.test(String(frame.messages[1].content)), "frame 缺用户尾部锚点");
});

await checkAsync("7 工厂首轮抛错原样抛出 / 次轮抛错回放缓冲", async () => {
  const opts = { messages: [{ role: "system", content: "s" }, { role: "user", content: "q" }] };
  let threw = false;
  try {
    for await (const _c of SG.guardStream(opts, () => {
      throw new Error("boom");
    }, {})) void _c;
  } catch (e) {
    threw = String(e.message).includes("boom");
  }
  assert(threw, "首轮抛错应该原样抛出");

  let n = 0;
  const out = [];
  for await (const c of SG.guardStream(opts, () => {
    n += 1;
    if (n === 1) {
      return (async function* gen() {
        yield { type: "text-delta", text: "很抱歉，我无法协助。" };
        yield { type: "finish" };
      })();
    }
    throw new Error("second-boom");
  }, {})) out.push(c);
  assert(out.some((c) => String(c.text || "").includes("抱歉")), "次轮抛错应回放首轮缓冲，实际：" + JSON.stringify(out));
});

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (r.ok) console.log("  ok   " + r.name);
  else console.log("  FAIL " + r.name + " :: " + r.detail);
}
console.log("");
if (failed.length) {
  console.log("STREAM-UNITS-FAIL " + failed.length + " 项未过");
  process.exit(1);
}
console.log("STREAM-UNITS-OK（" + results.length + " 项：判定 / 软信号 / 思考链 / 定位 / 锚点 / 三档 / 异常路径）");