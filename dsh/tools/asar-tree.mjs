#!/usr/bin/env node
/**
 * 列出 app.asar 里某个路径前缀下的全部文件（路径 + 字节数）。
 *
 * asar 不是真目录，PowerShell / glob / grep 都读不到；这个脚本直接解析二进制头，
 * 升级 DSH 后用它对比「某个包的文件清单有没有变」。
 *
 *   node dsh/tools/asar-tree.mjs dsh/node_modules/@deepseek-ai/dsh-subagent
 *   node dsh/tools/asar-tree.mjs dsh/node_modules/@deepseek-ai/dsh-system-prompt --json
 *   node dsh/tools/asar-tree.mjs --grep "system-prompt" --limit 40
 */
import { existsSync, openSync, readSync, closeSync, statSync } from "node:fs";
import { resolveAsar } from "../../tools/asar-index.mjs";

// ASAR_PATH 覆盖本工具；否则走 tools/asar-index.mjs 的宿主探测（DSH_APP_ASAR → 常见安装位置）。
const ASAR = process.env.ASAR_PATH || resolveAsar();
if (!existsSync(ASAR)) {
  console.error(
    "未找到 app.asar：" + ASAR + "\n设置 ASAR_PATH 或 DSH_APP_ASAR 指向宿主 resources/app.asar",
  );
  process.exit(3);
}
const argv = process.argv.slice(2);
const asJson = argv.includes("--json");
const grepArg = argv.find((a) => a.startsWith("--grep="));
const limitArg = argv.find((a) => a.startsWith("--limit="));
const GREP = grepArg ? grepArg.slice(7) : null;
const LIMIT = limitArg ? Number(limitArg.slice(8)) : 0;
const needPrefix = argv.find((a) => !a.startsWith("--"));

const fd = openSync(ASAR, "r");
const head = Buffer.alloc(16);
readSync(fd, head, 0, 16, 0);
const jsonLen = head.readUInt32LE(12);
const jsonBuf = Buffer.alloc(jsonLen);
readSync(fd, jsonBuf, 0, jsonLen, 16);
closeSync(fd);

const header = JSON.parse(jsonBuf.toString("utf8"));
const contentBase = 16 + jsonLen;
const asarBytes = statSync(ASAR).size;

// 叶子节点：asar header 里 offset 是**字符串**（可能超出 Number 安全整数），
// 所以不能用 typeof === "number" 判断，否则整棵树一个文件都收不到。
const files = [];
const walk = (node, prefix) => {
  if (!node || typeof node !== "object") return;
  if (node.files) {
    for (const [name, child] of Object.entries(node.files)) walk(child, prefix ? prefix + "/" + name : name);
    return;
  }
  if (node.offset !== undefined) {
    files.push({ path: prefix, offset: Number(node.offset), size: Number(node.size), unpacked: node.unpacked === true });
  }
};

for (const [name, child] of Object.entries(header.files || {})) walk(child, name);

let hit = files;
if (needPrefix) hit = hit.filter((f) => f.path.startsWith(needPrefix.replace(/\\/g, "/").replace(/^\/+/, "")));
if (GREP) hit = hit.filter((f) => f.path.includes(GREP));
hit.sort((a, b) => a.path.localeCompare(b.path));
const total = hit.length;
if (LIMIT > 0) hit = hit.slice(0, LIMIT);

if (asJson) {
  console.log(JSON.stringify({ asarPath: ASAR, asarBytes, headerBytes: jsonLen, contentBase, matched: total, files: hit }, null, 2));
  process.exit(0);
}

console.log(`asar      ${ASAR}`);
console.log(`asarBytes ${asarBytes}`);
console.log(`header    ${jsonLen} B`);
console.log(`total     ${files.length} files in archive`);
console.log(`matched   ${total}${LIMIT > 0 && total > LIMIT ? ` (显示前 ${LIMIT})` : ""}\n`);

const pad = (v, n) => String(v).padEnd(n);
const num = (v, n) => String(v).padStart(n);
for (const f of hit) {
  console.log(`${num(f.size, 9)}  ${pad(f.unpacked ? "unpacked" : "packed", 8)}  ${f.path}`);
}

if (total > 0) {
  const sum = hit.reduce((acc, f) => acc + f.size, 0);
  console.log(`\n${hit.length} 个文件，合计 ${sum.toLocaleString()} B`);
}
