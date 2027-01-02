#!/usr/bin/env node
/**
 * 不许自己造裸 system 消息。
 *
 * 为什么（2026-12-15 事故，3.3.0）：
 *   插件为了补骨架，往请求里 unshift 了一条 `{ role: "system", content: [...] }` —— 没有 `source`。
 *   宿主 `dsh-api-session-controller/lib/client.js` 读的是
 *   `const source = message && message.source; if (source.kind !== "user") …`，
 *   这个读取没有空判断 → `message.source` 为 undefined 时抛
 *   `Cannot read properties of undefined (reading 'kind')`，整轮运行失败。
 *   症状极难定位：报错文本里只有一个属性名，不指向任何一行插件代码。
 *
 * 判据：bundle/*.js 里不允许出现构造 system 消息的写法。
 *   `role: "system"` / `role:'system'` 一律视为构造；要改系统提示词必须走
 *   `systemPrompt.section`（complete section），那是宿主的正规通道。
 *
 * 用法：node test/no-bare-system.mjs
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const BUNDLE = fileURLToPath(new URL("../bundle/", import.meta.url));
const files = readdirSync(BUNDLE).filter((n) => n.endsWith(".js"));
const problems = [];

for (const name of files) {
  const src = readFileSync(path.join(BUNDLE, name), "utf8");
  const lines = src.split("\n");
  lines.forEach((line, i) => {
    if (/\/\/|\*/.test(line.split("role")[0])) return; // 注释里的示例不算
    if (/role\s*:\s*["']system["']/.test(line)) problems.push(name + ":" + (i + 1) + " 构造了 system 消息：" + line.trim().slice(0, 120));
  });
  // 反例也要挡住：inbox / messages 上直接 unshift/push 一条裸对象
  lines.forEach((line, i) => {
    if (/\.(unshift|push)\(\s*\{\s*role\s*:/.test(line)) problems.push(name + ":" + (i + 1) + " 往消息数组塞裸对象：" + line.trim().slice(0, 120));
  });
  // 同样挡住任何构造的 role: "user" 消息对象缺少 source（宿主读 message.source.kind 无空判断）
  lines.forEach((line, i) => {
    if (/\/\/|\*/.test(line.split("role")[0])) return;
    if (!/role\s*:\s*["']user["']/.test(line)) return;
    const window = lines.slice(i, i + 16).join("\n");
    if (!/source\s*:\s*\{\s*kind\s*:/.test(window)) {
      problems.push(name + ":" + (i + 1) + " 构造的 user 消息缺 source.kind：" + line.trim().slice(0, 120));
    }
  });
}

if (problems.length) {
  for (const p of problems) console.log("  FAIL " + p);
  console.log("");
  console.log("NO-BARE-SYSTEM-FAIL " + problems.length + " 处（宿主会抛 reading 'kind'，整轮失败）");
  process.exit(1);
}
console.log("NO-BARE-SYSTEM-OK（" + files.length + " 个 bundle 文件里没有构造 system 消息；系统提示词只走 section）");
