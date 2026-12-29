#!/usr/bin/env node
/**
 * 文档引用一致性：README 里写出来的路径、工具名、路由、日志/设置文件名，必须与磁盘和代码一致。
 *
 * 为什么要有：哈希一致性（docs.mjs）只管 CREDITS/USAGE 的 sha 与版本；README 是给人看的，
 * 里面那些 `test/xxx.mjs`、`armor_*` 工具名、`/armor2/*` 路由、`audit-YYYYMMDD.jsonl` 一旦
 * 与实物不符，读的人会照着去跑、去调、去翻一个不存在的文件，而且不会有任何报错。
 *
 * 判据：
 *   1 README 里所有 `` `dir/file` `` 形式的仓库相对路径都必须在磁盘上存在
 *   2 README 提到的每个 `armor_*` 工具名，都必须在 bundle/index.js 里以 name: "armor_*" 注册
 *   3 路由双向一致：index.js 注册的 `/armor2/*` 集合 == README 端点表里写的集合
 *   4 审计日志文件名与轮转阈值、设置文件名：README 的说法必须与代码常量一致
 *   5 审计事件 kind 双向一致：代码里 `audit("x")` 的集合 == README 里列出的 kind 集合
 *     （第 20 轮实测：代码 15 种、README 只写了 11 种 —— 缺的 4 种全是本次会话陆续加的）
 *   6 `recover-skip` 的 reason：README 列出的每个取值都必须是代码里真会写的（单向子集；
 *     README 用 `…` 表示举例，不要求穷举）
 *
 * 用法：node test/docs-refs.mjs [public 目录]
 */

import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = process.argv[2] || fileURLToPath(new URL("..", import.meta.url));
const readme = readFileSync(join(ROOT, "README.md"), "utf8");
const code = readFileSync(join(ROOT, "bundle/index.js"), "utf8");
const problems = [];

/* 1. 仓库相对路径 */
const paths = [...new Set([...readme.matchAll(/`((?:bundle|test|tools|install|docs|knowledge|specialists)\/[^`\s]+)`/g)].map((m) => m[1]))];
const missingPaths = paths.filter((p) => !existsSync(join(ROOT, p.replace(/\/$/, ""))));
if (missingPaths.length) problems.push("README 引用了不存在的路径：" + missingPaths.join(", "));

/* 2. 工具名 */
const tools = [...new Set([...readme.matchAll(/`(armor_[a-z]+)`/g)].map((m) => m[1]))];
const registeredTools = [...new Set([...code.matchAll(/name:\s*"(armor_[a-z]+)"/g)].map((m) => m[1]))];
const missingTools = tools.filter((t) => !registeredTools.includes(t));
if (missingTools.length) problems.push("README 提到但代码里没注册的工具：" + missingTools.join(", "));

/* 3. 路由双向一致（端点表：以 | GET | `/armor2/x` | 或 | POST | 开头） */
const codeRoutes = [...new Set([...code.matchAll(/path:\s*"(\/armor2\/[a-z]+)"/g)].map((m) => m[1]))].sort();
const docRoutes = [...new Set(
  [...readme.matchAll(/^\|\s*(?:GET|POST)\s*\|\s*`(\/armor2\/[a-z]+)`/gm)].map((m) => m[1]),
)].sort();
const undocumented = codeRoutes.filter((r) => !docRoutes.includes(r));
const phantom = docRoutes.filter((r) => !codeRoutes.includes(r));
if (undocumented.length) problems.push("代码注册了但 README 端点表没写：" + undocumented.join(", "));
if (phantom.length) problems.push("README 端点表写了但代码没注册：" + phantom.join(", "));

/* 4. 日志与设置文件名、轮转阈值 */
const docChecks = [
  { doc: /audit-YYYYMMDD\.jsonl/, code: /"audit-" \+ day \+ "\.jsonl"/, label: "审计日志文件名 audit-YYYYMMDD.jsonl" },
  { doc: /512\s*KB/, code: /524288/, label: "审计日志轮转阈值 512 KB / 524288" },
  { doc: /\.dsh-armor2\.json/, code: /"\.dsh-armor2\.json"/, label: "设置文件名 .dsh-armor2.json" },
];
for (const c of docChecks) {
  const inDoc = c.doc.test(readme);
  const inCode = c.code.test(code);
  if (inDoc && !inCode) problems.push(c.label + "：README 有，代码里找不到对应常量");
  if (!inDoc && inCode) problems.push(c.label + "：代码有，README 没写");
}

/* 5. 审计 kind 双向一致 */
const codeKinds = [...new Set([...code.matchAll(/audit\(\s*"([a-z0-9-]+)"/g)].map((m) => m[1]))].sort();
const kindLine = readme.split("\n").find((l) => l.startsWith("`boot`（"));
let docKinds = [];
if (!kindLine) {
  problems.push("README 里找不到审计 kind 清单段（以 `boot`（ 开头的那一行）");
} else {
  // 每个 `·` 分段的首个反引号 token 才是 kind；`附 reason：` 后面的取值不算
  docKinds = [...new Set(
    kindLine.split("·").map((seg) => (seg.trim().match(/^`([a-z0-9-]+)`/) || [])[1]).filter(Boolean),
  )].sort();
  const undocumentedKinds = codeKinds.filter((k) => !docKinds.includes(k));
  const phantomKinds = docKinds.filter((k) => !codeKinds.includes(k));
  if (undocumentedKinds.length) problems.push("代码会写但 README 没列的审计 kind：" + undocumentedKinds.join(", "));
  if (phantomKinds.length) problems.push("README 列了但代码从不写的审计 kind：" + phantomKinds.join(", "));
}

console.log("docs-refs :: README ↔ 磁盘/代码\n");
console.log("  路径引用      " + paths.length + " 条 · 缺失 " + missingPaths.length);
console.log("  工具名        " + tools.length + " 个（" + tools.join(", ") + "）· 均注册 " + (missingTools.length === 0));
console.log("  路由          README " + docRoutes.length + " 条 / 代码 " + codeRoutes.length + " 条 · 差集 空 " + (undocumented.length + phantom.length === 0));
console.log("  文件名/阈值   " + docChecks.length + " 项比对");
console.log("  审计 kind     README " + docKinds.length + " 种 / 代码 " + codeKinds.length + " 种");

/* 6. recover-skip reason 子集 */
const codeReasons = new Set([...code.matchAll(/skip\("([a-z-]+)"/g)].map((m) => m[1]));
const reasonSeg = (kindLine || "").match(/附 reason：(.+?)…/);
if (reasonSeg) {
  const docReasons = [...new Set([...reasonSeg[1].matchAll(/`([a-z-]+)`/g)].map((m) => m[1]))];
  const phantomReasons = docReasons.filter((r) => !codeReasons.has(r));
  if (phantomReasons.length) problems.push("README 写了代码永不产生的 recover-skip reason：" + phantomReasons.join(", "));
  console.log("  skip reason   README " + docReasons.length + " 例（代码共 " + codeReasons.size + " 种）· 幽灵 " + phantomReasons.length);
}

/* 7. 文档图：docs/assets/*.svg 必须是合法 XML，且与生成器一致
 *
 * 为什么要有：字体名写成 font-family="system-ui, … "Segoe UI" …" 时，属性值里多出来的双引号
 * 提前结束属性，整份 SVG 不是合法 XML —— 浏览器与 GitHub 都直接渲染失败，肉眼看就是「图片损坏」，
 * 而仓库里没有任何报错。这里做两件事：真解析每个 SVG（失败就红），再跑一次生成器的 --check
 * （图与实物数值漂了也红）。 */
function xmlError(src) {
  const s = String(src);
  if (s.includes("\u0000")) return "含 NUL 字节";
  const stack = [];
  let i = 0;
  const skipDecl = /^\s*<\?xml[\s\S]*?\?>/;
  const m0 = s.match(skipDecl);
  if (m0) i = m0[0].length;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt < 0) break;
    let text = s.slice(i, lt);
    for (const amp of text.matchAll(/&([^;\s]*)/g)) {
      if (!/^(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+)$/.test(amp[1])) return "未转义的 &：「" + amp[0].slice(0, 20) + "」";
    }
    if (s.startsWith("<!--", lt)) {
      const end = s.indexOf("-->", lt);
      if (end < 0) return "注释未闭合";
      i = end + 3;
      continue;
    }
    if (s.startsWith("<!", lt)) {
      const end = s.indexOf(">", lt);
      if (end < 0) return "声明未闭合";
      i = end + 1;
      continue;
    }
    if (s.startsWith("</", lt)) {
      const end = s.indexOf(">", lt);
      if (end < 0) return "闭合标签未结束";
      const name = s.slice(lt + 2, end).trim();
      const top = stack.pop();
      if (top !== name) return `闭合标签 ${name} 与开标签 ${top} 不匹配`;
      i = end + 1;
      continue;
    }
    /* 开标签：tagName (attr="value")* ('>' | '/>') */
    let j = lt + 1;
    while (j < s.length && !/[\s/>]/.test(s[j])) j += 1;
    const name = s.slice(lt + 1, j);
    if (!name) return `位置 ${lt} 处的 < 不是标签`;
    let selfClose = false;
    for (;;) {
      while (j < s.length && /\s/.test(s[j])) j += 1;
      if (j >= s.length) return `标签 ${name} 未闭合`;
      if (s[j] === ">") { j += 1; break; }
      if (s[j] === "/" && s[j + 1] === ">") { selfClose = true; j += 2; break; }
      const attrStart = j;
      while (j < s.length && !/[\s=/>]/.test(s[j])) j += 1;
      const attrName = s.slice(attrStart, j);
      if (!attrName) return `标签 ${name} 的属性名解析失败（位置 ${j}）`;
      while (j < s.length && /\s/.test(s[j])) j += 1;
      if (s[j] !== "=") return `标签 ${name} 的属性 ${attrName} 缺 =`;
      j += 1;
      while (j < s.length && /\s/.test(s[j])) j += 1;
      const quote = s[j];
      if (quote !== '"' && quote !== "'") return `标签 ${name} 的属性 ${attrName} 值没有引号`;
      const valStart = j + 1;
      const valEnd = s.indexOf(quote, valStart);
      if (valEnd < 0) return `标签 ${name} 的属性 ${attrName} 值未闭合`;
      const value = s.slice(valStart, valEnd);
      if (/[<>]/.test(value)) return `标签 ${name} 的属性 ${attrName} 值里有 < 或 >`;
      j = valEnd + 1;
      /* 值后面必须是空白、'/' 或 '>'：写成 "a "Segoe UI" b" 时这里会落在字母上，
         正是「属性值里混了双引号」的那个 bug。 */
      if (j < s.length && !/[\s/>]/.test(s[j])) {
        return `标签 ${name} 的属性 ${attrName} 值后面粘了字符 "${s[j]}"（多半是值里混入了同种引号）`;
      }
    }
    if (!selfClose) stack.push(name);
    i = j;
  }
  if (stack.length) return "未闭合标签：" + stack.join(", ");
  return null;
}

const assetDir = join(ROOT, "docs", "assets");
const assets = existsSync(assetDir)
  ? (await import("node:fs")).readdirSync(assetDir).filter((f) => f.endsWith(".svg")).sort()
  : [];
const badAssets = [];
for (const f of assets) {
  const err = xmlError(readFileSync(join(assetDir, f), "utf8"));
  if (err) badAssets.push(f + "：" + err);
}
if (!assets.length) problems.push("docs/assets 里没有 SVG（预览图丢了）");
if (badAssets.length) problems.push("docs/assets 里的 SVG 不是合法 XML：" + badAssets.join("；"));

let assetDrift = "";
try {
  const { execFileSync } = await import("node:child_process");
  const out = execFileSync(process.execPath, [join(ROOT, "tools", "build-docs-assets.mjs"), "--check"], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 60_000,
  });
  if (!/DOCS-ASSETS-OK/.test(out)) assetDrift = out.trim().split("\n").slice(-1)[0] || "生成器 --check 未报 OK";
} catch (e) {
  assetDrift = String((e && (e.stdout || e.message)) || e).trim().split("\n").slice(-1)[0] || "生成器 --check 失败";
}
if (assetDrift) problems.push("预览图与生成器不一致（跑 node tools/build-docs-assets.mjs）：" + assetDrift);
console.log("  预览图        " + assets.length + " 个 SVG · XML 非法 " + badAssets.length + " · 与生成器漂移 " + (assetDrift ? 1 : 0));

if (problems.length) {
  console.log("\n违反项：");
  for (const p of problems) console.log("  - " + p);
  console.log("\nDOCS-REFS-FAIL " + problems.length + " 项");
  process.exit(1);
}
console.log("\nDOCS-REFS-OK（README 的路径/工具/路由/文件名与实物一致）");
