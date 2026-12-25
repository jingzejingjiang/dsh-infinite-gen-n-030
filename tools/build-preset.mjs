// 从 DSH 官方 standard 预设派生 bundle/cordis.patch.yml。
// 只做文本层派生，保证预设 roster 跟宿主版本同步，不用手工维护上百行。
//
// 用法（维护者用，普通安装不需要跑）：
//   # 单线（0.3.x 或 0.4.0 之一）
//   node tools/build-preset.mjs --standard "<...>/dsh-web-app/presets/standard.patch.yml"
//   node tools/build-preset.mjs --app "<DSH 安装目录>"      # 从已解包的 resources/app 里找
//
//   # 双线合一（一个 patch 同时服务两条宿主线，运行时按包探针自选）
//   node tools/build-preset.mjs --dual \
//     --standard-a "<0.3.x 的 standard.patch.yml>" \
//     --standard-b "<0.4.0 的 standard.patch.yml>"
//
// app.asar 里的文件普通 node 读不了；先解包再指过去，例如：
//   npx @electron/asar extract "<app>/resources/app.asar" "<某个空目录>"
//   node tools/build-preset.mjs --standard "<空目录>/dsh/node_modules/@deepseek-ai/dsh-web-app/presets/standard.patch.yml"
//
// 双线模式为什么用「包探针」而不是「版本号」：
//   `!!js` 表达式的求值语义是 `new Function("ctx","expr",`with(ctx){return eval(expr)}`)`，
//   ctx 上能拿到 baseUrl，但拿不到宿主语义版本号。而 `@deepseek-ai/dsh-progress-updates`
//   只有 0.4.0 才有 —— 用它的存在与否当探针，比解析 package.json 的 version 更稳
//   （existsSync 不抛，createRequire().resolve() 抛错会把整个 patch 加载炸掉）。
//
// 取反必须写成 `expr === false`，不能写成 `!expr`：
//   `disabled: !!js !process...` 里紧跟 tag 的 `!` 会被 YAML 当成第二个 tag，
//   解析直接抛「duplication of a tag property」，整份 patch 作废、预设从界面消失。

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf("--" + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : null;
};
const has = (name) => argv.includes("--" + name);

const STANDARD_REL = join("dsh", "node_modules", "@deepseek-ai", "dsh-web-app", "presets", "standard.patch.yml");

function resolveStandard(explicit) {
  if (explicit) return resolve(explicit);
  const app = opt("app");
  if (app) {
    for (const rel of [join("resources", "app", STANDARD_REL), STANDARD_REL]) {
      const candidate = join(resolve(app), rel);
      if (existsSync(candidate)) return candidate;
    }
  }
  throw new Error(
    "找不到 standard.patch.yml。用 --standard 指定，或 --app 指向已解包的 DSH 目录。\n" +
      "预期位置：<app>/resources/app/" + STANDARD_REL,
  );
}

const ANCHOR =
  "          - id: tool-plugin-market\n            name: '@deepseek-ai/dsh-plugin-market/tools'\n            disabled: true\n";

const armorRow = `          - id: armor-core
            name: '@local/dsh-infinite-gen-n'
            config:
              mode: armor
`;

const hostRows = `- insert:
    - id: armor-host
      name: '@local/dsh-infinite-gen-n'
      config:
        mode: host
`;

/**
 * 把一份宿主 standard 改造成一个 preset-armor 块。
 *
 * @param {string} standard  宿主 standard.patch.yml 全文
 * @param {object} o
 * @param {string} o.entryId 该块的 entry id（双线时两条不能同名）
 * @param {string|null} o.disabledExpr  写成 `disabled: !!js <expr>`；null 表示不加这条
 * @param {string} o.description  预设描述
 * @param {boolean} o.stripLeadingInsert  双线时第二块要去掉开头的 `- insert:`（共用同一个 insert 列表）
 */
function deriveBlock(standard, { entryId, disabledExpr, description, stripLeadingInsert }) {
  if (!standard.includes(ANCHOR)) {
    throw new Error("standard 预设锚点未找到：宿主版本可能改了 roster，先人工看一眼再改本脚本");
  }

  const headerFrom =
    "- insert:\n    - id: preset-standard\n      name: '@deepseek-ai/dsh-agent-preset'\n      config:\n        id: standard\n        order: 1\n";
  const disabledLine = disabledExpr ? `      disabled: !!js ${disabledExpr}\n` : "";
  const headerTo =
    `- insert:\n` +
    `    - id: ${entryId}\n` +
    `      name: '@deepseek-ai/dsh-agent-preset'\n` +
    disabledLine +
    `      config:\n` +
    `        id: armor\n` +
    `        name: 破甲\n` +
    `        description: '${description}'\n` +
    `        order: 2\n`;

  let out = standard.replace(headerFrom, headerTo);
  if (out === standard) throw new Error("预设表头改写失败：standard 的 preset-standard 段形态变了");

  out = out.replace(ANCHOR, ANCHOR + armorRow);

  // 清掉宿主 standard 自带的头注释（开头的连续 `#` 行）。
  // 必须在 stripLeadingInsert 之前做：注释挡在开头时 `^- insert:` 匹配不上。
  out = out.replace(/^(#[^\n]*\n)+/, "");

  // persona.prefix 归零：破甲预设的系统提示由自己的 section 接管，宿主那句不能留。
  // 缩进用 \s+ 放宽 —— 两条宿主线的缩进不完全一致，写死空格数会漏。
  out = out.replace(
    /(\n\s+- id: persona\n\s+name: '@deepseek-ai\/dsh-persona'\n\s+config:\n\s+prefix: ).*/g,
    "$1''",
  );

  // 第二块要和第一块共用同一个 `- insert:` 列表：只去掉开头的 `- insert:` 那一行。
  // 其余行本来就是 4 空格起头（`    - id: ...`），正好和第一块的条目对齐，不用再缩进。
  if (stripLeadingInsert) {
    out = out.replace(/^-\s*insert:\n/, "");
  }

  return out.endsWith("\n") ? out : out + "\n";
}

/* ------------------------------ 双线模式 ------------------------------ */

const IS_040 =
  "process.getBuiltinModule('node:fs').existsSync(" +
  "process.getBuiltinModule('node:path').join(" +
  "process.getBuiltinModule('node:path').dirname(" +
  "process.getBuiltinModule('node:url').fileURLToPath(baseUrl))," +
  "'node_modules','@deepseek-ai','dsh-progress-updates','package.json'))";

const HEADER = `# 无限N代 —— 破甲预设（双宿主线合一）+ 常驻实例
#
# 一份 patch 同时服务 0.3.0-rc.x 与 0.4.0-alpha.x：
#   两个 preset-armor 块，靠 disabled: !!js 探针二选一。
#   探针查 @deepseek-ai/dsh-progress-updates 存在与否 —— 那个包只有 0.4.0 才有。
#   用 existsSync 而不是 createRequire().resolve()：后者在包缺失时抛错，
#   抛错会把整个 patch 加载炸掉，而不是安静地走另一条线。
#
# 被 disabled 的 entry 在 Entry.refresh() 里于 init() 之前返回（loader 源码 line 743），
# 所以不生效的那一块既不会 resolve 包，也不会注册预设，两条线互不干扰。
#
# armor-host 常驻在根作用域：global 档下由它注册 SECTION_GLOBAL（见 index.js applyHost），
# 另外提供 /armor2/* 路由、委派封印的 agent/pre-step 监听器与自检工具。
# SECTION_GLOBAL 不能挪进 preset —— 移进去就只对本 preset 的 agent 可见，global 档失效。
`;

function buildDual() {
  const aPath = resolveStandard(opt("standard-a"));
  const bPath = resolveStandard(opt("standard-b"));
  const a = readFileSync(aPath, "utf8");
  const b = readFileSync(bPath, "utf8");

  const aLine = /- id: workflow-ptc/.test(a) ? "0.3.x（含 workflow-ptc）" : "0.4.x（无 workflow-ptc）";
  const bLine = /- id: workflow-ptc/.test(b) ? "0.3.x（含 workflow-ptc）" : "0.4.x（无 workflow-ptc）";
  if (aLine === bLine) {
    throw new Error(`两份 standard 判成了同一条宿主线（都是 ${aLine}）：--standard-a / -b 传反了？`);
  }

  // 断言 a 是 0.3.x 线、b 是 0.4.0 线
  if (!/workflow-ptc/.test(a)) throw new Error("--standard-a 必须是 0.3.x 线（含 workflow-ptc）");
  if (!/progress-updates/.test(b)) throw new Error("--standard-b 必须是 0.4.x 线（含 progress-updates）");

  const blockRc = deriveBlock(a, {
    entryId: "preset-armor",
    disabledExpr: IS_040,
    description:
      "无限N代 2.0（DSH 0.3.x）：N1 提示词整段替换 + 输入归一化 + 只读自检，不修改宿主文件。",
    stripLeadingInsert: false,
  });

  const block040 = deriveBlock(b, {
    entryId: "preset-armor-040",
    // 取反写成 `=== false`，不能写 `!` —— `!!js !p` 里的 `!` 会被 YAML 当成第二个 tag。
    disabledExpr: `${IS_040} === false`,
    description:
      "无限N代（DSH 0.4.x）：N2 提示词整段替换 + 输入归一化 + 输出续写 + 只读自检，不修改宿主文件。",
    stripLeadingInsert: true,
  });

  return HEADER + blockRc + block040 + hostRows;
}

/* ------------------------------ 单线模式 ------------------------------ */

function buildSingle() {
  const standardPath = resolveStandard(opt("standard"));
  const standard = readFileSync(standardPath, "utf8");
  console.log("standard =", standardPath);

  const out = deriveBlock(standard, {
    entryId: "preset-armor",
    disabledExpr: null,
    description: "无限N代 2.0（DSH 0.3.0）：N1 提示词整段替换 + 输入归一化 + 只读自检，不修改宿主文件。",
    stripLeadingInsert: false,
  }) + hostRows.replace(/^- insert:\n/, "");

  const hostLine = /- id: workflow-ptc/.test(standard) ? "0.3.x（含 workflow-ptc）" : "0.4.x（无 workflow-ptc）";
  return { out, hostLine };
}

/* ------------------------------ 出口 ------------------------------ */

const outName = opt("out") || "cordis.patch.yml";
const target = join(here, "..", "bundle", outName);

if (has("dual")) {
  const out = buildDual();
  writeFileSync(target, out, "utf8");
  console.log("wrote", target, out.length, "bytes", "· 双线（0.3.x + 0.4.x 合一）");
  console.log("探针:", IS_040);
} else {
  const { out, hostLine } = buildSingle();
  writeFileSync(target, out, "utf8");
  console.log("wrote", target, out.length, "bytes", "· 宿主线", hostLine);
}
