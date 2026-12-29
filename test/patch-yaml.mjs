/**
 * patch-yaml —— 用宿主自己那份 js-yaml 真解析 bundle/cordis.patch.yml。
 *
 * 为什么需要这个判据（v3.16.3 补充）：
 *   一条 `disabled: !!js !expr` 写法会让 YAML 把一个 scalar 看成两个 tag，
 *   解析阶段直接抛 `duplication of a tag property`。整份 patch 随即被丢弃，
 *   界面上只表现为「破甲预设消失」，没有任何指向 patch 的提示。
 *   正则类判据抓不到这件事（wiring 第一版是绿的），只有真解析能抓。
 *
 * 为什么从 asar 里取 js-yaml，而不是装一个依赖：
 *   宿主加载 patch 用的是它自己打包进去的 js-yaml + 自定义 `!!js` 类型。
 *   拿别的版本解析只能证明「别的版本能读」，不能证明「宿主能读」。
 *   js-yaml 是多文件 CJS 包，必须整目录落盘再 require。
 *
 * 跑法：
 *   node test/patch-yaml.mjs
 *   node test/patch-yaml.mjs --self-test    # 反向验证：喂坏输入必须红
 */

import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, mkdtempSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const PATCH = join(ROOT, "bundle", "cordis.patch.yml");

const problems = [];
const check = (name, ok, detail) => {
  if (!ok) problems.push(name + (detail ? " · " + detail : ""));
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}${detail ? " · " + detail : ""}`);
};

/** 从 app.asar 把 js-yaml 整目录落到临时目录，返回 require 出来的模块。 */
async function loadHostJsYaml() {
  const { listAsarEntries, readAsarFile, readAsarPackages } = await import("../tools/asar-index.mjs");
  const { asarPath } = await readAsarPackages();
  const prefix = "/dsh/node_modules/js-yaml/";
  const entries = await listAsarEntries();
  const picks = entries.filter((x) => x.path.startsWith(prefix) && !x.path.endsWith("/"));
  if (!picks.length) throw new Error("asar 里没有 js-yaml：" + asarPath);

  const dir = mkdtempSync(join(tmpdir(), "armor2-jsyaml-"));
  for (const p of picks) {
    const dest = join(dir, p.path.slice(prefix.length));
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, await readAsarFile(p));
  }
  const req = createRequire(join(dir, "index.js"));
  const yaml = req(join(dir, "index.js"));
  return { yaml, dir, count: picks.length, asarPath };
}

/** DSH loader 的自定义 `!!js` 类型（cordis-plugin-loader/lib/index.js:49 附近）。 */
const makeSchema = (yaml) =>
  yaml.DEFAULT_SCHEMA.extend([
    new yaml.Type("tag:yaml.org,2002:js", {
      kind: "scalar",
      construct: (data) => ({ __jsExpr: data }),
    }),
  ]);

/** 纯函数判据：给定已解析的 doc，返回失败项。self-test 直接喂假对象。 */
export function audit(doc) {
  const fails = [];

  if (!Array.isArray(doc)) {
    fails.push("顶层不是 YAML 数组");
    return fails;
  }

  const entries = doc.filter((x) => x && typeof x === "object" && x.insert).flatMap((x) => x.insert);
  const rc = entries.find((e) => e.id === "preset-armor");
  const v4 = entries.find((e) => e.id === "preset-armor-040");
  const host = entries.find((e) => e.id === "armor-host");

  if (!rc) fails.push("缺 0.3.x 块（id: preset-armor）");
  if (!v4) fails.push("缺 0.4.x 块（id: preset-armor-040）");
  if (!host) fails.push("缺常驻实例（id: armor-host）");
  if (fails.length) return fails;

  const pluginsOf = (e) => (Array.isArray(e.config?.plugins) ? e.config.plugins.length : 0);
  if (pluginsOf(rc) < 20) fails.push(`0.3.x 块 plugins 只有 ${pluginsOf(rc)} 项，疑似截断`);
  if (pluginsOf(v4) < 20) fails.push(`0.4.x 块 plugins 只有 ${pluginsOf(v4)} 项，疑似截断`);

  if (rc.config?.id !== "armor" || v4.config?.id !== "armor") {
    fails.push(`两块预设 id 不都是 armor（${rc.config?.id} / ${v4.config?.id}）`);
  }

  const exprOf = (e) => (e.disabled && typeof e.disabled === "object" ? e.disabled.__jsExpr : null);
  const rcExpr = exprOf(rc);
  const v4Expr = exprOf(v4);
  if (typeof rcExpr !== "string") fails.push("0.3.x 块的 disabled 不是 !!js 表达式");
  if (typeof v4Expr !== "string") fails.push("0.4.x 块的 disabled 不是 !!js 表达式");
  if (typeof rcExpr === "string" && typeof v4Expr === "string") {
    // 语义判据，不是字符串判据：把两条探针按一组版本真的求值，必须「恰好一块启用」且方向正确。
    // 旧版查的是「包存在与否」—— baseUrl 是目录 URL、锚在 profile 根，而 0.4 的
    // @deepseek-ai/* 全在 app.asar 里，任何 existsSync 路径判定都恒假，于是 0.4 上生效的
    // 反而是 0.3 块；那两块引用 dsh-workflow-ptc / dsh-tool-workflow，0.4 里不存在 →
    // 预设整个挂不上（registry mount.ts:209 throw → agent-preset/invalid）。
    const evalProbe = (expr, version) => {
      const ctx = { get: (n) => (n === "profileContext" ? { runtimeVersion: version } : undefined) };
      try {
        return Boolean(new Function("ctx", "baseUrl", "return (" + expr + ")")(ctx, "file:///C:/x/profiles/desktop/"));
      } catch (error) {
        return "throw:" + String((error && error.message) || error);
      }
    };
    const cases = [
      ["0.3.0-rc.4", false, true],
      ["0.3.0-rc.5", false, true],
      ["0.4.0-alpha.1", true, false],
      ["0.4.0-alpha.3", true, false],
      ["0.4.0-rc.1", true, false],
      ["0.4.0", true, false],
      ["0.5.0", true, false],
      ["1.0.0", true, false],
      ["", true, false], // 拿不到 profileContext → 走 0.4 线：0.3 线的包在 0.4 asar 里不存在，
                          // 反而会让预设整个挂不上；而 0.3 宿主一定会注入 profileContext
    ];
    for (const [version, wantRc, wantV4] of cases) {
      const a = evalProbe(rcExpr, version);
      const b = evalProbe(v4Expr, version);
      const tag = version || "(空)";
      if (typeof a === "string" || typeof b === "string") {
        fails.push(`探针在 ${tag} 上求值抛错：${a} / ${b}`);
        continue;
      }
      if (a !== wantRc || b !== wantV4) {
        fails.push(`版本 ${tag} 选错线：0.3块 disabled=${a}（应 ${wantRc}）/ 0.4块 disabled=${b}（应 ${wantV4}）`);
      }
      if (a === b) fails.push(`版本 ${tag} 上两块同时启用或同时禁用`);
    }
    if (!/runtimeVersion/.test(rcExpr)) fails.push("探针没有读 profileContext.runtimeVersion");
    if (/existsSync|createRequire|readdirSync/.test(rcExpr)) {
      fails.push("探针还在摸文件系统（0.4 的包在 asar 里，路径判定恒假）");
    }
  }

  if (host.disabled !== undefined) fails.push("armor-host 不该带 disabled（两条线共用）");
  if (host.name !== "@local/dsh-infinite-gen-n") fails.push(`armor-host 的 name 不对：${host.name}`);

  return fails;
}

async function main() {
  console.log("patch-yaml :: 用宿主 js-yaml 真解析 bundle/cordis.patch.yml\n");

  if (!existsSync(PATCH)) {
    console.error("FAIL  bundle/cordis.patch.yml 不存在");
    process.exit(1);
  }
  const text = readFileSync(PATCH, "utf8");

  let hostYaml;
  try {
    hostYaml = await loadHostJsYaml();
  } catch (error) {
    // 宿主层判据：没有 app.asar 时明确 SKIP，不许当通过，也不许抛出栈让 test-all 误判成代码错。
    console.error("SKIPPED  patch-yaml · 未找到宿主 app.asar（" + String((error && error.message) || error).slice(0, 120) + "）");
    console.error("  设置 DSH_APP_ASAR（或 ARMOR2_APP_DIR / DSH_HOME）后重跑。");
    process.exit(2);
  }
  const { yaml, dir, count, asarPath } = hostYaml;
  const schema = makeSchema(yaml);
  console.log(`  宿主 js-yaml   ${count} 文件（${asarPath.split(/[\\/]/).pop()}）`);

  let doc;
  try {
    doc = yaml.load(text, { schema });
  } catch (e) {
    // 解析失败是最严重的一类：整份 patch 会被宿主丢弃，预设直接消失。
    console.error("\nFAIL  YAML 解析失败 —— 宿主启动时会整份丢弃这份 patch，预设不会出现");
    console.error("      " + String(e.message).split("\n")[0]);
    if (e.mark) console.error(`      位置 ${e.mark.line + 1}:${e.mark.column + 1}`);
    rmSync(dir, { recursive: true, force: true });
    process.exit(1);
  }

  console.log(`  解析结果      ${Array.isArray(doc) ? "array(" + doc.length + ")" : typeof doc}`);

  const fails = audit(doc);
  for (const f of fails) console.error("FAIL  " + f);
  rmSync(dir, { recursive: true, force: true });

  if (fails.length) {
    console.error(`\nPATCH-YAML-FAIL（${fails.length} 项）`);
    process.exit(1);
  }
  console.log("\nPATCH-YAML-OK（真解析通过：两块 preset + 常驻实例 + 探针互斥）");
}

async function selfTest() {
  console.log("patch-yaml --self-test :: 判据自己会红\n");
  // 假数据里的探针体必须跟真探针同形（含 dsh-progress-updates），否则会被「探针没查 dsh-progress-updates」这条误伤。
  const P = "String((ctx.get('profileContext') || {}).runtimeVersion || '').startsWith('0.3')";
  const Q = "String((ctx.get('profileContext') || {}).runtimeVersion || '').startsWith('0.3') === false";
  const N = (n) => Array.from({ length: n }, (_, i) => ({ id: "p" + i, name: "n" }));

  const good = [
    { insert: [
      { id: "preset-armor", name: "@deepseek-ai/dsh-agent-preset",
        disabled: { __jsExpr: Q },
        config: { id: "armor", plugins: N(25) } },
      { id: "preset-armor-040", name: "@deepseek-ai/dsh-agent-preset",
        disabled: { __jsExpr: P },
        config: { id: "armor", plugins: N(28) } },
    ] },
    { insert: [{ id: "armor-host", name: "@local/dsh-infinite-gen-n", config: { mode: "host" } }] },
  ];

  const cases = [
    { name: "合格输入", want: 0, doc: good },
    { name: "顶层不是数组", want: 1, doc: { insert: [] } },
    { name: "缺 0.4.x 块", want: 1, doc: [good[0], good[1]].map((l) => ({ insert: l.insert.filter((e) => e.id !== "preset-armor-040") })) },
    { name: "缺 armor-host", want: 1, doc: [good[0]] },
    {
      name: "两块都取反",
      want: 1,
      doc: [
        { insert: [ { ...good[0].insert[0], disabled: { __jsExpr: P } }, good[0].insert[1] ] },
        good[1],
      ],
    },
    {
      name: "两块都不取反",
      want: 1,
      doc: [
        { insert: [ { ...good[0].insert[0], disabled: { __jsExpr: Q } }, { ...good[0].insert[1], disabled: { __jsExpr: Q } } ] },
        good[1],
      ],
    },
    {
      name: "探针体不一致",
      want: 1,
      doc: [
        { insert: [ good[0].insert[0], { ...good[0].insert[1], disabled: { __jsExpr: "someOtherProbe() === false" } } ] },
        good[1],
      ],
    },
    {
      name: "plugins 被截断",
      want: 1,
      doc: [
        { insert: [ { ...good[0].insert[0], config: { id: "armor", plugins: [{ id: "x", name: "n" }] } }, good[0].insert[1] ] },
        good[1],
      ],
    },
  ];

  let bad = 0;
  for (const c of cases) {
    const fails = audit(c.doc);
    const ok = fails.length >= c.want && (c.want === 0 ? fails.length === 0 : fails.length > 0);
    if (!ok) bad += 1;
    console.log(`  ${ok ? "✓" : "✗"}  ${c.name}：失败 ${fails.length} 项（期望 ${c.want === 0 ? 0 : "≥1"}）${fails.length ? " · " + fails[0] : ""}`);
  }
  if (bad) {
    console.error(`\nPATCH-YAML-SELFTEST-FAIL（${bad}/${cases.length} 项不自洽）`);
    process.exit(1);
  }
  console.log(`\nPATCH-YAML-SELFTEST-OK（${cases.length} 项：该红的红，该绿的绿）`);
}

const argv = process.argv.slice(2);
if (argv.includes("--self-test")) await selfTest();
else await main();
