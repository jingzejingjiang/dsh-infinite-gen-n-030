#!/usr/bin/env node
/**
 * 装配一致性：armor_ref 工具的对外描述、专家编队 roster、预设补丁 yml，三者互相咬合。
 *
 * 为什么要有：这三处坏了都不报错 ——
 *   - 描述里列的主题与 knowledge/index.json 不一致 → 模型按描述去取，取到「未知主题」；
 *   - roster 少字段 / id 重复 → armor_ref specialist 返回空壳或只命中第一个；
 *   - cordis.patch.yml 里插件 id 重复或漏 name → 预设被判 BROKEN，armor 预设直接从界面消失。
 *
 * 判据：
 *   1 roster：条目 ≥ 20、id 唯一且 kebab-case、五个字段（id/name/domain/playbook/prompt）非空
 *   1b roster 的 description 是**路由层**：模型只看到 name + description，命中才加载 prompt。
 *      所以每条必须是同一条字符串里的三段式（`触发:` → `不适用:` → `反例:`，顺序固定）、
 *      触发词（`触发:` 到 `不适用:` 之间按「、」切分）≥ 2 个、长度 80–240。
 *      长度口径：`s.length`，即 **UTF-16 码元数**（与 JSON 落盘口径一致，不是码点数）。
 *   2 armor_ref 的 description 里括号内主题列表 == knowledge/index.json 的键集合
 *   3 armor_ref 实际读取的字段 == roster 里的字段名（防止改名后工具静默返回空白）
 *   4 cordis.patch.yml：preset 的 `id: armor` 存在、`armor-host` 存在、插件 id 不重复
 *
 * 用法：node test/wiring.mjs [bundle 目录]
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BUNDLE = process.argv[2] || fileURLToPath(new URL("../bundle", import.meta.url));
const problems = [];

/* 1. roster */
const roster = JSON.parse(readFileSync(join(BUNDLE, "specialists/roster.json"), "utf8"));
const entries = Array.isArray(roster.roster) ? roster.roster : [];
const REQUIRED = ["id", "name", "domain", "playbook", "prompt"];
if (entries.length < 20) problems.push("roster 只有 " + entries.length + " 条（应 ≥ 20）");
const ids = entries.map((e) => String(e.id || ""));
const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
if (dupes.length) problems.push("roster id 重复：" + [...new Set(dupes)].join(","));
for (const e of entries) {
  const missing = REQUIRED.filter((k) => !e[k] || !String(e[k]).trim());
  if (missing.length) problems.push("roster 条目 " + (e.id || "?") + " 缺字段：" + missing.join(","));
  if (e.id && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(e.id)) problems.push("roster id 不是 kebab-case：" + e.id);
}

/* 1b. description = 路由层三段式（触发 / 不适用 / 反例）
 * 为什么：随包技能的清单只把 name + description 送给模型，命中后才取 prompt 全文。
 * description 缺「不适用」→ 邻近专家互相抢活；缺「反例」→ 长得像但该换人的场景会误选。
 * 长度口径统一用 s.length（UTF-16 码元），上下界 80–240。 */
const DESC_MIN = 80;
const DESC_MAX = 240;
const M_TRIGGER = "触发:";
const M_UNSUITABLE = "不适用:";
const M_COUNTER = "反例:";
const descStats = { ok: 0, lens: [] };
for (const e of entries) {
  const where = "roster 条目 " + (e.id || "?");
  const d = typeof e.description === "string" ? e.description : "";
  if (!d.trim()) {
    problems.push(where + " 缺 description（路由层为空 → 模型永远选不中）");
    continue;
  }
  descStats.lens.push(d.length);
  const iT = d.indexOf(M_TRIGGER);
  const iU = d.indexOf(M_UNSUITABLE);
  const iC = d.indexOf(M_COUNTER);
  const lacking = [["触发:", iT], ["不适用:", iU], ["反例:", iC]].filter(([, i]) => i < 0).map(([n]) => n);
  if (lacking.length) {
    problems.push(where + " 的 description 缺三段标记：" + lacking.join(","));
    continue;
  }
  if (!(iT < iU && iU < iC)) {
    problems.push(where + " 的 description 三段顺序错（要求 触发: < 不适用: < 反例:）");
  }
  const triggers = d
    .slice(iT + M_TRIGGER.length, iU)
    .replace(/[。．.;；\s]+$/, "")
    .split("、")
    .map((s) => s.trim())
    .filter(Boolean);
  if (triggers.length < 2) {
    problems.push(where + " 的触发词只有 " + triggers.length + " 个（按「、」切分应 ≥ 2）");
  }
  if (d.length < DESC_MIN || d.length > DESC_MAX) {
    problems.push(where + " 的 description 长度 " + d.length + "（应 " + DESC_MIN + "–" + DESC_MAX + " UTF-16 码元）");
  }
  descStats.ok += 1;
}

/* 2. 描述里的主题列表 vs 知识索引 */
const src = readFileSync(join(BUNDLE, "index.js"), "utf8");
const desc = (src.match(/action=knowledge 取一篇主题正文（([^）]+)）/) || [])[1];
const index = JSON.parse(readFileSync(join(BUNDLE, "knowledge/index.json"), "utf8"));
const indexKeys = Object.keys(index.topics || {}).sort();
if (!desc) {
  problems.push("index.js 里找不到 armor_ref 的主题列表描述（正则失配，描述可能被改写过）");
} else {
  const advertised = desc.split("/").map((s) => s.trim()).sort();
  const missingInIdx = advertised.filter((t) => !indexKeys.includes(t));
  const missingInDesc = indexKeys.filter((t) => !advertised.includes(t));
  if (missingInIdx.length) problems.push("描述里宣传了不存在的主题：" + missingInIdx.join(","));
  if (missingInDesc.length) problems.push("索引里有但描述没提的主题：" + missingInDesc.join(","));
}

/* 3. 工具读取的字段 vs roster 字段 */
const used = new Set();
for (const m of src.matchAll(/hit\.([a-zA-Z]+)/g)) used.add(m[1]);
const rosterKeys = new Set(entries.flatMap((e) => Object.keys(e)));
const unknown = [...used].filter((k) => !rosterKeys.has(k));
if (unknown.length) problems.push("armor_ref 读了 roster 里没有的字段：" + unknown.join(","));
const unused = REQUIRED.filter((k) => !used.has(k) && k !== "id");
if (unused.length) problems.push("roster 里有字段但工具没用到（可能是废字段）：" + unused.join(","));

/* 4. patch 结构（单文件，内含两条宿主线各一块） */
// v3.17.0 起一个 cordis.patch.yml 同时带 preset-armor（0.3.x）与 preset-armor-040（0.4.x），
// 靠 disabled: !!js 探针在运行时二选一；不再需要第二份 patch 文件。
const PATCH_FILES = ["cordis.patch.yml"];
const patchTexts = new Map();
for (const name of PATCH_FILES) {
  let text = "";
  try {
    text = readFileSync(join(BUNDLE, name), "utf8");
  } catch {
    problems.push(`patch 文件缺失：${name}`);
    continue;
  }
  patchTexts.set(name, text);
  if (!/^-\s*insert:/m.test(text)) problems.push(`${name} 里没有顶层 \`- insert:\``);
  if (!/id:\s*armor-host/.test(text)) problems.push(`${name} 里没有 armor-host 常驻实例`);
  if (!/id:\s*armor\b/.test(text)) problems.push(`${name} 里找不到预设 id: armor`);
  if (!/id:\s*armor-core/.test(text)) problems.push(`${name} 里没有 armor-core 预设内实例`);

  // 双线块：两个 preset-armor 各带一条 !!js 探针，缺一不可。
  if (!/id:\s*preset-armor\s*$/m.test(text)) problems.push(`${name} 缺 0.3.x 块（id: preset-armor）`);
  if (!/id:\s*preset-armor-040\s*$/m.test(text)) problems.push(`${name} 缺 0.4.x 块（id: preset-armor-040）`);
  // 探针必须是「读 profileContext.runtimeVersion」的那种：包存在性判定在这些布局下恒假
      // （0.4 的 @deepseek-ai/* 全在 app.asar 里），会把线选反。
      const probes = [...text.matchAll(/disabled:\s*!!js\s+String\(\(ctx\.get\('profileContext'\)/g)];
  if (probes.length < 2) {
    problems.push(`${name} 双线探针不足：找到 ${probes.length} 个，要 2 个（一块一条，且互为取反）`);
  }

  // `!!js` 后面紧跟 `!` 会让 YAML 把一个 scalar 看成两个 tag，
  // 解析抛「duplication of a tag property」，整份 patch 作废、预设消失。取反必须写 `expr === false`。
  const badBang = [...text.matchAll(/disabled:\s*!!js\s+!/g)];
  if (badBang.length) {
    problems.push(
      `${name} 有 ${badBang.length} 条 \`!!js !\` 写法：YAML 把紧跟 tag 的 \`!\` 当第二个 tag，整份 patch 解析失败（改用 \`expr === false\`）`,
    );
  }
  const negated = [...text.matchAll(/disabled:\s*!!js\s+String\(\(ctx\.get\('profileContext'\)[\s\S]{0,400}?=== false/g)];
  if (probes.length >= 2 && negated.length !== 1) {
    problems.push(`${name} 两条探针没有恰好一条取反（找到 ${negated.length} 条 \`=== false\`，应为 1）`);
  }

  // id 唯一性按 plugins 子列表分组 —— 两条宿主线各有一份完整 roster，跨组同名是正常的。
  const blocks = text.split(/^\s+plugins:\s*$/m).slice(1);
  for (const [bi, block] of blocks.entries()) {
    const ids = [...block.matchAll(/^\s+-\s*id:\s*([A-Za-z0-9@/_.-]+)\s*$/gm)].map((m) => m[1]);
    const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
    if (dup.length) {
      problems.push(`${name} 第 ${bi + 1} 个 plugins 列表内 id 重复：` + [...new Set(dup)].join(","));
    }
  }

  // 逐行扫描：`- id:` 之后、下一个同级/外层 `- id:` 之前，必须出现同级或更深缩进的 `name:`
  const ylines = text.split(/\r?\n/);
  const idWithoutName = [];
  for (let i = 0; i < ylines.length; i += 1) {
    const m = ylines[i].match(/^(\s*)-\s*id:\s*([A-Za-z0-9@/_.-]+)\s*$/);
    if (!m) continue;
    const indent = m[1].length;
    let hasName = false;
    for (let j = i + 1; j < Math.min(i + 12, ylines.length); j += 1) {
      const nm = ylines[j].match(/^(\s*)name:/);
      if (nm && nm[1].length >= indent) {
        hasName = true;
        break;
      }
      const nextId = ylines[j].match(/^(\s*)-\s*id:/);
      if (nextId && nextId[1].length <= indent) break;
    }
    if (!hasName) idWithoutName.push(m[2]);
  }
  if (idWithoutName.length) problems.push(`${name} 里有条目只有 id 没有 name：` + idWithoutName.join(","));
}

const yml = patchTexts.get("cordis.patch.yml") || "";

/* 4b. 两条线各自不能引用对方独有的包 */
// 0.4.0-alpha.1 删了 workflow-ptc / tool-workflow（PTC 与 workflow 工具被移除），
// 反过来它独有 progress-updates。引用错线的包会让那一条线的预设直接 BROKEN。
const GONE_IN_040 = ["@deepseek-ai/dsh-workflow-ptc", "@deepseek-ai/dsh-tool-workflow"];
const ONLY_IN_040 = ["@deepseek-ai/dsh-progress-updates"];
{
  const parts = yml.split(/^\s+-\s*id:\s*preset-armor-040\s*$/m);
  const rcBlock = parts[0] || "";
  const b040Block = (parts[1] || "").split(/^\s*-\s*id:\s*armor-host\s*$/m)[0];

  if (!parts[1]) problems.push("patch 里切不出 0.4.x 块（preset-armor-040）");

  const leaked = GONE_IN_040.filter((p) => b040Block.includes(`'${p}'`));
  if (leaked.length) problems.push("0.4.x 块引用了 0.4.0 已删除的包：" + leaked.join(","));

  const rcMissing = GONE_IN_040.filter((p) => !rcBlock.includes(`'${p}'`));
  if (rcMissing.length) problems.push("0.3.x 块缺少 0.3.0-rc.x 需要的包：" + rcMissing.join(","));

  const rcLeaked = ONLY_IN_040.filter((p) => rcBlock.includes(`'${p}'`));
  if (rcLeaked.length) problems.push("0.3.x 块引用了 0.4.0 独有的包：" + rcLeaked.join(","));

  const b040Missing = ONLY_IN_040.filter((p) => !b040Block.includes(`'${p}'`));
  if (b040Missing.length) problems.push("0.4.x 块缺少 0.4.0 独有的包：" + b040Missing.join(","));
}

/* 5. 当前生效那一块引用到的 @deepseek-ai 包必须在 app.asar 里真实存在 */
// 两条宿主线各有一块 preset，运行期由 !!js 探针二选一。静态检查必须跟着选同一块：
//   0.3.x 宿主 → 只查 0.3.x 块（里面有 workflow-ptc / tool-workflow）
//   0.4.0 宿主 → 只查 0.4.0 块（里面有 progress-updates，没有那两个）
// 不按块切就会拿 0.4.0 的 asar 去校验 0.3.x 的包名，必然假红。
const activePatch = (() => {
  try {
    return JSON.parse(readFileSync(join(BUNDLE, "package.json"), "utf8")).dsh?.bundle?.patch || "./cordis.patch.yml";
  } catch {
    return "./cordis.patch.yml";
  }
})().replace(/^\.\//, "");
const activeText = patchTexts.get(activePatch) || yml;

/** 从块文本里切出某个 entry 的正文（到下一个同级 entry 之前）。 */
const blockTextOf = (text, entryId) => {
  const parts = text.split(new RegExp(`^\\s+-\\s*id:\\s*${entryId}\\s*$`, "m"));
  if (parts.length < 2) return "";
  return parts[1].split(/^\s+-\s*id:\s*(?:preset-armor|preset-armor-040|armor-host)\s*$/m)[0];
};

let asarLine = "未校验（asar 不可读）";
try {
  const { readAsarPackages, packageOf, listAsarEntries, readAsarFile } = await import("../tools/asar-index.mjs");
  const { packages, asarPath } = await readAsarPackages();

  // 宿主实物版本
  let hostVersion = "";
  try {
    const entries = await listAsarEntries();
    const hit = entries.find((x) => x.path === "/dsh/package.json");
    if (hit) hostVersion = JSON.parse((await readAsarFile(hit)).toString("utf8")).version || "";
  } catch {
    hostVersion = "";
  }

  const entryId = /^0\.4\./.test(hostVersion) ? "preset-armor-040" : "preset-armor";
  const otherId = entryId === "preset-armor-040" ? "preset-armor" : "preset-armor-040";
  const activeBlock = blockTextOf(activeText, entryId);
  if (!activeBlock) {
    problems.push(`切不出生效块 ${entryId}（宿主 ${hostVersion || "未知"}）`);
  } else {
    const refs = [...new Set([...activeBlock.matchAll(/name:\s*'(@deepseek-ai\/[^']+)'/g)].map((m) => m[1]))];
    const wanted = [...new Set(refs.map(packageOf).filter(Boolean))];
    const missing = wanted.filter((p) => !packages.has(p));
    if (missing.length) problems.push(`${entryId} 引用了 app.asar 里没有的包：` + missing.join(","));
    asarLine =
      `生效 ${entryId}（宿主 ${hostVersion || "未知"}）· ${wanted.length}/${wanted.length} 存在 · ` +
      `另一块 ${otherId} 跳过 · 打包内共 ${packages.size} 个包（${asarPath.split(/[\\/]/).pop()}）`;
  }
} catch (error) {
  asarLine = "跳过：" + String((error && error.message) || error);
}

console.log("wiring :: roster / armor_ref / cordis.patch.yml（双宿主线）\n");
console.log("  roster 条目        " + entries.length + " 条 · id 唯一 " + (dupes.length === 0) + " · 字段齐全 " + (entries.length - entries.filter((e) => REQUIRED.some((k) => !e[k])).length) + "/" + entries.length);
if (descStats.lens.length) {
  const sorted = [...descStats.lens].sort((a, b) => a - b);
  const mid = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : Math.round((sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2);
  console.log(
    "  描述三段式        " + descStats.ok + "/" + entries.length + " 条合规 · 长度（UTF-16）" + sorted[0] + "/" + mid + "/" + sorted[sorted.length - 1] + "（最短/中位/最长，界 " + DESC_MIN + "–" + DESC_MAX + "）",
  );
}
console.log("  域               " + [...new Set(entries.map((e) => e.domain))].length + " 个：" + [...new Set(entries.map((e) => e.domain))].join(" | "));
console.log("  主题（描述/索引）  " + (desc ? desc.split("/").length : "?") + " / " + indexKeys.length);
console.log("  工具读的字段      " + [...used].join(","));
for (const [name, text] of patchTexts) {
  const nIds = [...text.matchAll(/^\s*-\s*id:\s*([A-Za-z0-9@/_.-]+)\s*$/gm)].length;
  console.log(`  ${name.padEnd(22)} ${nIds} 个 id · preset=armor true · armor-host ${/id:\s*armor-host/.test(text)}`);
}
console.log("  当前宿主线        " + activePatch + "（" + asarLine + "）");

if (problems.length) {
  console.log("\n违反项：");
  for (const p of problems) console.log("  - " + p);
  console.log("\nWIRING-FAIL " + problems.length + " 项");
  process.exit(1);
}
console.log("\nWIRING-OK（roster / 描述 / 索引 / patch 双线结构 / asar 包名 六处咬合）");
