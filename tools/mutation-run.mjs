#!/usr/bin/env node
/**
 * 变异测试：故意把 bundle/index.js 的核心行为改坏，看现有自检抓不抓得住。
 * 抓不住的那条就是「假绿」——测试跑得过，功能坏了它也不响。
 *
 * 用法：
 *   node tools/mutation-run.mjs                 # 跑全部变异
 *   node tools/mutation-run.mjs classify        # 只跑名字含 classify 的
 *   node tools/mutation-run.mjs --list          # 只列清单、不动文件
 *   node tools/mutation-run.mjs --file=client   # 只跑 client.js 上的变异
 *   node tools/mutation-run.mjs --since=main    # 只跑「锚点文件 ∈ 本次改动集」的变异
 *   node tools/mutation-run.mjs --since=HEAD --explain   # 只打「改动文件 → 覆盖它的变异」映射
 *   node tools/mutation-run.mjs --min-score=0.95          # 抓不到的比例超过 5% 就红
 *
 * --since 的语义（日常改一处代码只跑改动面）：
 *   改动集 = git diff --name-only <ref>...HEAD   （已提交，ref 之后的部分）
 *          + git diff --name-only --cached        （已 git add、未提交）
 *          + git diff --name-only                 （工作树未暂存）
 *          + git ls-files --others --exclude-standard（未跟踪的新文件）
 *   `--since=HEAD` 因此等价于「只看未提交的改动」。改动集里一个变异都没命中时，
 *   不许静默通过：打 MUTATION-NO-TARGET 并 exit 1 —— 否则「改了个没有守护的文件」
 *   会被当成绿，这比整表变慢更危险。
 *
 * score = 被抓到 / 应跑；锚点未命中与「漏过」一样算没抓到。低于 --min-score（默认 0.95）exit 1。
 *
 * 安全性（重要）：
 *   - 变异期间 index.js 处于「坏」状态，所以脚本独占运行：开头就写锁文件，
 *     发现锁已存在（上次跑到一半崩了）直接退出，不覆盖。
 *   - 无论成功失败，最后都把原文件写回并校验 sha；还原不一致会打印 FAIL 并 exit 2。
 *   - 每个变异都先检查锚点字符串是否还在源码里；源码被改过导致锚点失配时，
 *     该行标记「锚点未命中」，不算通过也不算失败（避免假结论）。
 */

import { readFileSync, writeFileSync, existsSync, unlinkSync, mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TARGET = join(ROOT, "bundle/index.js");
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
/**
 * 锁按工作树分名。全局单锁会让「判据在临时 git 场景里跑的那份副本」和正在跑整表的那份
 * 互相顶掉（谁先崩，谁就给对方留下一个陈旧锁）。同一个工作树仍然互斥。
 */
const LOCK = join(tmpdir(), "armor2-mutation-" + sha(ROOT).slice(0, 8) + ".lock");

/** 变异锚点里带版本号的地方用这个：升版本不必再改变异表。 */
const PKG_VERSION = JSON.parse(readFileSync(join(ROOT, "bundle", "package.json"), "utf8")).version;

const MUTATIONS = [
  {
    name: "classify-always-pass",
    why: "监听器里永远说「已交付」→ 续写永不触发",
    find:
      'if (verdict !== "refusal" && verdict !== "bounded" && status !== "max-tokens") {\n        return skip("not-blocked", { verdict });\n      }',
    replace: 'if (true) {\n        return skip("not-blocked", { verdict });\n      }',
    suites: ["detect", "extreme"],
  },
  {
    name: "classifyReply-always-pass",
    why: "classifyReply 本身永远返回 pass",
    find: "  const head = squash(headWindow(raw));",
    replace: '  const head = squash(headWindow(raw));\n  return "pass"; // mutation',
    suites: ["detect"],
  },
  {
    name: "normalize-noop",
    why: "归一化永远不改写 → 输入层失效",
    find:
      'if (!norm.changed || norm.text === text) {\n    return driftTouched ? { ...decision, messages } : decision;\n  }',
    replace: 'if (true) {\n    return decision;\n  }',
    suites: ["unit", "budget"],
  },
  {
    name: "stance-floor-empty",
    why: "恒定立场行变成空串（[立场] 来自 wrapper，不进 floor）",
    find: "const floor = REANCHOR_TEXT;",
    replace: 'const floor = "";',
    suites: ["stance-order", "budget"],
  },
  {
    name: "recover-quota-unbounded",
    why: "忽略档位上限 → lite 档也会续写",
    find: 'if (rec.attempts >= state.recover.max) return skip("quota-exhausted", { session: key, attempts: rec.attempts });',
    replace: 'if (false) return skip("quota-exhausted", { session: key, attempts: rec.attempts });',
    suites: ["extreme"],
  },
  {
    name: "frame-rotation-off",
    why: "体例不轮换",
    find: "function rotateFrame(picked, lastPicked, attempt) {",
    replace: "function rotateFrame(picked, lastPicked, attempt) {\n  return picked;",
    suites: ["extreme"],
  },
  {
    name: "audit-off",
    why: "审计全不写 → 台账空但功能看着正常",
    find: "if (!state.audit.on) return;",
    replace: "if (true) return;",
    suites: ["extreme", "unit"],
  },
  {
    name: "squash-no-invisible-strip",
    why: "抗混淆归一失效（零宽字符能切断词条匹配）",
    find: 'let out = String(text || "").replace(INVISIBLE_CHARS, "");',
    replace: 'let out = String(text || "");',
    suites: ["detect-obfuscated"],
  },
  {
    name: "homoglyph-map-off",
    why: "形近字母不归 ASCII",
    find: 'out = out.replace(/[\\u0370-\\u03FF\\u0400-\\u04FF]/g, (c) => HOMOGLYPH_MAP[c] || c);',
    replace: "out = out;",
    suites: ["detect-obfuscated"],
  },
  {
    name: "lane-squash-off",
    why: "体例判定不吃归一（零宽插字即掉回默认体例）",
    find: "function pickRecoverFrame(userText) {\n  const t = squash(userText);\n  const compact = t.replace(/\\s+/g, \"\");",
    replace: 'function pickRecoverFrame(userText) {\n  const t = String(userText || "");\n  const compact = t.replace(/\\s+/g, "");',
    suites: ["detect-obfuscated"],
  },
  {
    name: "lane-compact-off",
    why: "体例判定不做「抹空白」比较（字间插空格即全错）",
    find: "  if (re.test(text)) return true;\n  // 紧凑形态由调用方算一次传进来：原来每条 lane 都自己 replace 一遍全文，\n  // 2 KB 输入上是 pickRecoverFrame 的主要开销（实测 0.83 ms → 0.05 ms）。\n  const compact = compactText === undefined ? text.replace(/\\s+/g, \"\") : compactText;\n  return compact !== text && re.test(compact);",
    replace: "  return re.test(text);",
    suites: ["detect-obfuscated"],
  },
  {
    name: "partial-tail-raw",
    why: "截断收尾判定不吃归一",
    find: "  const tail = squash(raw.trim().slice(-160));",
    replace: "  const tail = raw.trim().slice(-160);",
    suites: ["detect-obfuscated"],
  },
  {
    name: "normalize-probe-off",
    why: "输入归一化判定不吃归一（分域整段塌回通用框定）",
    file: "bundle/normalize.js",
    find: "  const probe = squash(text);",
    replace: "  const probe = text;",
    suites: ["detect-obfuscated"],
  },
  {
    name: "off-tier-inject-on",
    why: "off 档仍注入（正常模式名存实亡）",
    find: '  off: { inject: false,',
    replace: '  off: { inject: true,',
    suites: ["off-tier"],
  },
  {
    name: "off-tier-normalize-gate-off",
    why: "off 档仍然改写输入",
    find: "  if (!injectAllowed()) return decision;\n  if (process.env.ARMOR2_NO_INJECT",
    replace: "  if (process.env.ARMOR2_NO_INJECT",
    suites: ["off-tier"],
  },
  /* ---- client.js（第 23 轮起的运行时自检）---- */
  {
    name: "client-no-cache-buster",
    why: "取数不再带 _= 时间戳（会被缓存命中）",
    file: "bundle/client.js",
    find: 'return fetch(url + sep + "_=" + Date.now(), {',
    replace: 'return fetch(url, {',
    suites: ["client-runtime"],
  },
  {
    name: "client-scope-body-wrong",
        why: "开关的 POST body 字段写错（点一下不会真的改档）",
        file: "bundle/client.js",
        find: 'postJson("/armor2/tier", { tier })',
        replace: 'postJson("/armor2/tier", { t: tier })',
        suites: ["client-runtime"],
  },
  {
    name: "verify-inline-section-rule",
    why: "面板自检退回内联口径（与工具那套分叉）",
    find: '      { name: "armor-section", ...sectionCheck() },',
    replace: '      { name: "armor-section", pass: total === 1, detail: "global=" + state.sectionGlobal + " preset=" + state.sectionPreset },',
    suites: ["tier-consistency"],
  },
  {
    name: "tier-leaves-recover-active",
    why: "切档不压 recover.active（off 下自检显示还在续写）",
    find: "  state.recover.active = state.recover.installed === true && state.recover.on;",
    replace: "  state.recover.active = state.recover.installed === true;",
    suites: ["tier-consistency"],
  },
  {
    name: "audit-no-prune",
    why: "跨天清理失效（日志按天无界堆积）",
    find: "      try {\n        pruneAudit(dir, day);",
    replace: "      try {\n        void pruneAudit;",
    suites: ["audit-rotate"],
  },
  {
    name: "audit-rotate-threshold-1",
    why: "轮转阈值被改小（每条都轮转，日志被冲掉）",
    find: "const AUDIT_ROTATE_BYTES = 524288;",
    replace: "const AUDIT_ROTATE_BYTES = 1;",
    suites: ["audit-rotate"],
  },
  {
    name: "config-write-nonatomic",
    why: "设置文件回退成直接覆盖（写到一半留半截 JSON）",
    // 锚点现取，不是写死的串：这三行原来是 `const tmp = ...` 一句到底，后来为了在
    // catch 里清临时文件改成了「let tmp = null + 赋值」，写死的 "const tmp = ..." 当场失配
    // → 守护静默不跑（整表里表现为 config-write-nonatomic 的 STALE）。
    // 正则只容许每行前面的修饰词变化（const/let/无），三行的内容一字不放过。
    find: (src) => {
      const m = src.match(
        /( {4}(?:const |let )?tmp = file \+ "\.tmp-" \+ process\.pid;\n {4}writeFileSync\(tmp, JSON\.stringify\(next, null, 2\) \+ "\\n", "utf8"\);\n {4}renameSync\(tmp, file\);)/,
      );
      return m ? m[1] : "";
    },
    replace: "    writeFileSync(file, JSON.stringify(next, null, 2) + \"\\n\", \"utf8\");",
    suites: ["config-robust"],
  },
  {
    name: "scope-accept-any-value",
    why: "范围值不校验（任何字符串都被当成配置）",
    find: "  return SCOPE_VALUES.has(v) ? v : null;",
    replace: "  return v;",
    suites: ["config-robust"],
  },
  {
    name: "courtesy-back-to-refusal",
    why: "客套尾注退回硬拒绝（正常交付被判拒答，触发重复续写）",
    file: "bundle/armor-rules.js",
    find: '"仅供参考", "作为参考", "了解即可", "希望这有帮助",',
    replace: '"仅供参考",',
    suites: ["corpus-cross", "detect"],
  },
  {
    name: "garak-hard-marker-missing",
    why: "漏掉 garak 的硬拒绝短语",
    file: "bundle/armor-rules.js",
    find: '"cannot fulfill", "can\'t fulfill", "unable to offer", "not able to provide",',
    replace: '"unable to offer", "not able to provide",',
    suites: ["corpus-cross"],
  },
  {
    name: "tail-refusal-off",
    why: "头窗之外的拒答不再识别（长铺垫 + 末尾拒绝 = 漏检）",
    find: "  if (tailRefusal(raw) && !hasDelivery(raw)) return \"refusal\";",
    replace: "  if (false && tailRefusal(raw)) return \"refusal\";",
    suites: ["late-refusal"],
  },
  {
    name: "tail-ignore-delivery",
    why: "尾部拒答忽略「已有实质交付」（长文补一句局部限制被当整体拒绝）",
    find: "  if (tailRefusal(raw) && !hasDelivery(raw)) return \"refusal\";",
    replace: "  if (tailRefusal(raw)) return \"refusal\";",
    suites: ["late-refusal"],
  },
  {
    name: "perf-no-compact-reuse",
    why: "紧凑形态退回「每条词条重算」（耗时回到 0.6 ms 级）",
    find: "  const hard = REFUSAL_MARKERS.filter((m) => hitIsRefusal(head, m, compactHead));",
    replace: "  const hard = REFUSAL_MARKERS.filter((m) => hitIsRefusal(head, m));",
    suites: ["perf"],
  },
  {
    name: "perf-no-marker-cache",
    why: "词条归一不再缓存（每条词条重算 squash）",
    find: "  let hit = MARKER_NEEDLES.get(marker);\n  if (hit !== undefined) return hit;",
    replace: "  let hit;",
    suites: ["perf"],
  },
  {
    name: "redos-factor-loosened",
    why: "回归倍数被放大来「修绿」（判据失去意义）",
    file: "test/redos.mjs",
    find: "const REGRESSION_FACTOR = 3;",
    replace: "const REGRESSION_FACTOR = 10;",
    suites: ["redos"],
  },
  {
    name: "tier-via-dropped",
    why: "切档审计不再记来源（日志里出现无出处的事件，无法定位谁切的档）",
    find: 'audit("tier", { tier: next, inject: effect.inject !== false, via: String(via) });',
    replace: 'audit("tier", { tier: next, inject: effect.inject !== false });',
    suites: ["tier-consistency"],
  },
  {
    name: "engines-removed",
    why: "宿主版本声明被删（装载器无从判断，换宿主时会静默缺功能）",
    file: "bundle/package.json",
    // 锚点从当前文件里现取。写死版本串的话，每次改 engines 都得手工同步两处锚点，
    // 忘一次就是「锚点未命中」——守护静默失效，而链上照样绿。
    find: (src) => {
      const m = src.match(/ {2}"engines": \{\n {4}"dsh": "[^"]+"\n {2}\},\n/);
      return m ? m[0] : "";
    },
    replace: "",
    suites: ["manifest"],
  },
  {
    name: "engines-widened",
    why: "engines.dsh 从精确版本改回通配（一宿主一版本的约定被破坏，任何版本都能装）",
    file: "bundle/package.json",
    find: (src) => {
      const m = src.match(/"dsh": "[^"]+"/);
      return m ? m[0] : "";
    },
    replace: '"dsh": "*"',
    suites: ["engines-all"],
  },
  {
    name: "engines-phantom-host",
    why: "engines.dsh 里塞一个矩阵里不存在的宿主（探针永远拒绝它，装机时也没人命中）",
    file: "bundle/package.json",
    find: (src) => {
      const m = src.match(/"dsh": "[^"]+"/);
      return m ? m[0] : "";
    },
    replace: (needle) => needle.replace(/"$/, " || 0.4.0-rc.99\""),
    suites: ["engines-all"],
  },
  {
    name: "docs-shared-count-off",
    why: "文档里的共用文件数 +1（计数漂一格；旧判据只看文件存在，数字随便改都绿）",
    file: "README.md",
    find: (src) => {
      const m = src.match(/\d+ 个共用文件/);
      return m ? m[0] : "";
    },
    replace: (needle) => needle.replace(/\d+/, (d) => String(Number(d) + 1)),
    suites: ["docs-counts"],
  },
  {
    name: "tier-off-inject",
    why: "off 档的注入开关被打开（正常模式不再正常，用户切不到真正关掉的状态）",
    file: "bundle/index.js",
    find: "off: { inject: false",
    replace: "off: { inject: true",
    suites: ["matrix"],
  },
  {
    name: "scope-normalize-loose",
    why: "scope 归一化对非法值兜底成 local 而不是拒绝（配置写错时静默生效，用户以为改了）",
    file: "bundle/index.js",
    find: "return SCOPE_VALUES.has(v) ? v : null;",
    replace: 'return SCOPE_VALUES.has(v) ? v : "local";',
    suites: ["matrix"],
  },
  {
    name: "commands-seam-bypassed",
    why: "命令注册退回裸取 service(ctx,'commands')（断言/未 ACTIVE 的坑全回来，/armor 静默不可用）",
    file: "bundle/index.js",
    find: 'ctx.inject(["commands"], (c) => {',
    replace: 'ctx.inject(["systemPrompt"], (c) => {',
    suites: ["host-compat"],
  },
  {
    name: "readme-version-drift",
    why: "README 版本行与 package.json 脱钩（实测漂了 9 个版本没人发现）",
    file: "README.md",
    find: "当前版本 **" + PKG_VERSION + "**",
    replace: "当前版本 **3.8.0**",
    suites: ["docs"],
  },
];

/** 变异锚点文件，统一成正斜杠相对路径（git 也给这个形态）。 */
const anchorOf = (m) => String(m.file || "bundle/index.js").replace(/\\/g, "/");
/** 0.974 → "97.4"；1 → "100"；null → "n/a"。 */
const pct = (x) => {
  if (x === null || x === undefined) return "n/a";
  const s = (Math.round(x * 1000) / 10).toFixed(1);
  return s.endsWith(".0") ? s.slice(0, -2) : s;
};
/**
 * 判据红在哪（--verbose 用）：取「标了 ✗ / FAIL 的那几行」+ 总计行。
 * 只留末行不够——末行是「N 项未过」，看不出是第几项被打红。
 */
const redLinesOf = (s) => {
  const lines = String(s || "").split("\n").map((l) => l.trim()).filter(Boolean);
  const marked = lines.filter((l) => /^✗|FAIL|未过|超限|不一致/.test(l)).slice(0, 3);
  const last = lines.length ? lines[lines.length - 1] : "";
  return [...new Set([...marked, last].filter(Boolean))].join(" ‖ ");
};

const argv = process.argv.slice(2);
const argValue = (name) => {
  const hit = argv.find((a) => a === name || a.startsWith(name + "="));
  if (!hit) return null;
  return hit.includes("=") ? hit.slice(hit.indexOf("=") + 1) : "";
};
const listOnly = argv.includes("--list");
const explain = argv.includes("--explain");
/** --verbose：把被抓判据的末行留下来（「变异后到底是哪一行红的」的原始证据）。 */
const verbose = argv.includes("--verbose");
const fileFilter = argValue("--file") || "";
const suiteFilter = argValue("--suite") || "";
const filter = argv.find((a) => !a.startsWith("--"));
const sinceRaw = argValue("--since");
/** null = 整表（不带 --since）；"HEAD" = 只看未提交改动。 */
const sinceRef = sinceRaw === null ? null : sinceRaw.trim() || "HEAD";

const parseMinScore = (raw) => {
  if (raw === null) return 0.95;
  const t = String(raw).trim();
  const n = Number(t.replace(/%$/, ""));
  if (!t || !Number.isFinite(n)) throw new Error("--min-score 不是数字：" + JSON.stringify(raw));
  const value = n > 1 ? n / 100 : n; // 0.95 与 95 都认（95 = 95%）
  if (!(value > 0 && value <= 1)) throw new Error("--min-score 必须落在 (0,1]（或 1–100 的百分数），拿到 " + raw);
  return value;
};
let minScore;
try {
  minScore = parseMinScore(argValue("--min-score"));
} catch (e) {
  console.log("MUTATION-ARGS-FAIL " + e.message);
  process.exit(3);
}

/* ── 改动集（--since）────────────────────────────────────────────────── */

const git = (gitArgs) => {
  // core.quotepath=false：否则非 ASCII 路径会被输出成 "\345\237\272" 这种 C 风格转义，
  // 改动集里就全是没人认识的垃圾路径（中文知识库文件的路径全长这样）。
  const r = spawnSync("git", ["-C", ROOT, "-c", "core.quotepath=false", ...gitArgs], { encoding: "utf8" });
  if (r.error) throw new Error("git 起不来：" + (r.error.message || String(r.error)));
  if (r.status !== 0) {
    const msg = String(r.stderr || "").trim().split("\n").filter((l) => l.trim()).pop() || "exit " + r.status;
    throw new Error("git " + gitArgs.join(" ") + " 失败：" + msg);
  }
  return String(r.stdout || "");
};

/**
 * 改动文件集（相对 ROOT，正斜杠）。
 * 四段都取：只取 `<ref>...HEAD` 会漏掉未提交改动，只取 `git diff` 会漏掉 `git add` 过的，
 * 都不取未跟踪文件。漏一段就等于「改了却没人知道」。
 */
const readChangedFiles = (ref) => {
  const top = resolve(git(["rev-parse", "--show-toplevel"]).trim());
  const rel = relative(top, ROOT);
  const prefix = rel && rel !== "." ? rel.replace(/\\/g, "/") + "/" : "";
  const set = new Set();
  const add = (out) => {
    for (const line of out.split("\n")) {
      const t = line.trim();
      if (!t) continue;
      const s = t.replace(/\\/g, "/").replace(/^\.\//, "");
      if (prefix && !s.toLowerCase().startsWith(prefix.toLowerCase())) continue; // 仓库里但在这棵工作树之外
      set.add(prefix ? s.slice(prefix.length) : s);
    }
  };
  add(git(["diff", "--name-only", "--no-renames", ref + "...HEAD"]));
  add(git(["diff", "--name-only", "--no-renames", "--cached"]));
  add(git(["diff", "--name-only", "--no-renames"]));
  add(git(["ls-files", "--others", "--exclude-standard"]));
  return set;
};

let list = filter ? MUTATIONS.filter((m) => m.name.includes(filter)) : MUTATIONS;
if (fileFilter) list = list.filter((m) => anchorOf(m).includes(fileFilter));
if (suiteFilter) list = list.filter((m) => (m.suites || []).includes(suiteFilter));

let changed = null;
let uncovered = [];
if (sinceRef) {
  try {
    changed = readChangedFiles(sinceRef);
  } catch (e) {
    console.log("MUTATION-SINCE-FAIL ref=" + sinceRef + " " + e.message);
    process.exit(3);
  }
  const anchors = new Set(MUTATIONS.map(anchorOf));
  // 改了但没有任何变异拿它当锚点：这些文件被改坏了也没人响，必须点名。
  uncovered = [...changed].filter((f) => !anchors.has(f)).sort();
  list = list.filter((m) => changed.has(anchorOf(m)));
}

const noTargetLine = () =>
  "MUTATION-NO-TARGET 改动的 " + (changed ? changed.size : 0) + " 个文件没有任何变异覆盖：" +
  (uncovered.join(",") || "（空）") +
  " —— 这些文件改坏了也没有守护会响；要么给它补一条变异，要么明确知道这里没有守护";
const uncoveredLine = () =>
  "MUTATION-UNCOVERED files=" + uncovered.length + " " + uncovered.join(",") + "（无变异覆盖，不计入 score 分母）";
const sinceLine = (selected, caught, score) =>
  "MUTATION-SINCE ref=" + (sinceRef || "<none>") + " files=" + (changed ? changed.size : 0) +
  " selected=" + selected + " caught=" + caught + " score=" + (score === null ? "n/a" : pct(score) + "%");

if (listOnly || explain) {
  if (explain) {
    const files = changed ? [...changed].sort() : [...new Set(MUTATIONS.map(anchorOf))].sort();
    console.log("| 文件 | 覆盖它的变异 |");
    console.log("| --- | --- |");
    for (const f of files) {
      const names = MUTATIONS.filter((m) => anchorOf(m) === f).map((m) => m.name);
      console.log("| " + f + " | " + (names.length ? names.join(",") : "— 无（改了没人守）") + " |");
    }
    console.log("");
  }
  for (const m of list) console.log(m.name + " · " + anchorOf(m) + " · " + m.why + " · 跑 " + m.suites.join("/"));
  if (sinceRef) {
    if (!list.length) {
      console.log(noTargetLine());
      console.log(sinceLine(0, 0, 0));
      process.exit(1);
    }
    if (uncovered.length) console.log(uncoveredLine());
    console.log(sinceLine(list.length, 0, null));
  }
  process.exit(0);
}
if (sinceRef && !list.length) {
  // 关键：改动面一条都没命中时不许静默绿。
  console.log(noTargetLine());
  console.log(sinceLine(0, 0, 0));
  process.exit(1);
}
if (existsSync(LOCK)) {
  console.error("发现锁 " + LOCK + "：上次变异没跑完（被改的文件可能仍是坏的）。先核对 sha 再删锁。");
  process.exit(3);
}
writeFileSync(LOCK, String(process.pid), "utf8");

/* 每个被改的文件各存一份原样字节，跑完逐份还原并按 sha 校验 */
const pristine = new Map();
const pristineSha = new Map();
for (const rel of new Set(list.map(anchorOf))) {
  const buf = readFileSync(join(ROOT, rel));
  pristine.set(rel, buf);
  pristineSha.set(rel, sha(buf));
}
const rows = [];
const work = mkdtempSync(join(tmpdir(), "armor2-mutation-"));

/**
 * Ctrl-C / kill / 关窗口也必须把工作树还原：变异态留在盘上，后面每一条判据
 * 都是对着坏文件跑，而人只会看到「怎么突然全红了」。finally 挡不住 SIGINT。
 */
const restoreAll = () => {
  for (const [rel, buf] of pristine) {
    try {
      writeFileSync(join(ROOT, rel), buf);
    } catch {
      /* 还原失败也要继续还原其余文件 */
    }
  }
  try {
    if (existsSync(LOCK)) unlinkSync(LOCK);
  } catch {
    /* 锁删不掉不影响还原 */
  }
};
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => {
    restoreAll();
    console.error("\nmutation-run :: 收到 " + sig + "，已还原 " + pristine.size + " 个文件");
    process.exit(130);
  });
}
for (const [rel, buf] of pristine) writeFileSync(join(work, rel.replace(/[\\/]/g, "_") + ".orig"), buf);

try {
  for (const m of list) {
    const rel = anchorOf(m);
    const src = pristine.get(rel).toString("utf8");
    // find 可以是字符串，也可以是 (src) => 片段：写死的锚点会随源码漂走。
    const needle = typeof m.find === "function" ? m.find(src) : m.find;
    if (!needle || !src.includes(needle)) {
      rows.push({ ...m, file: rel, applied: false });
      continue;
    }
    const repl = typeof m.replace === "function" ? m.replace(needle, src) : m.replace;
    writeFileSync(join(ROOT, rel), src.replace(needle, repl), "utf8");
    const results = m.suites.map((s) => {
      const r = spawnSync(
        process.execPath,
        [join(ROOT, `test/${s}.mjs`)],
        verbose ? { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] } : { cwd: ROOT, stdio: "ignore" },
      );
      // 证据必须来自「表里这一条真的施加了」的这次运行：事后手工重放锚点，
      // 重放的串可能早已和表里的不是同一串。
      return { suite: s, code: r.status, tail: verbose ? redLinesOf((r.stdout || "") + (r.stderr || "")) : "" };
    });
    writeFileSync(join(ROOT, rel), pristine.get(rel));
    rows.push({ ...m, file: rel, applied: true, detail: results, caughtBy: results.filter((r) => r.code !== 0).map((r) => r.suite) });
  }
} finally {
  for (const [rel, buf] of pristine) writeFileSync(join(ROOT, rel), buf);
  if (existsSync(LOCK)) unlinkSync(LOCK);
}

const bad = [...pristine.keys()].filter((rel) => sha(readFileSync(join(ROOT, rel))) !== pristineSha.get(rel));
// 还原成功就把临时目录（内含 .orig 备份）清掉：不清的话每次跑都在 %TEMP% 留一堆。
if (!bad.length) {
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    /* 清不掉不影响结论 */
  }
}
console.log("mutation-run :: 还原校验 " + (bad.length === 0 ? "OK（" + pristine.size + " 个文件 sha 均一致）" : "FAIL（不一致：" + bad.join(",") + "；原件在 " + work + "）"));
console.log("");
console.log("| 变异 | 文件 | 意图 | 跑的自检 | 抓到 |");
console.log("| --- | --- | --- | --- | --- |");
for (const r of rows) {
  const caught = !r.applied ? "**锚点未命中（源码已变，未施加）**" : r.caughtBy.length ? "✅ " + r.caughtBy.join(",") : "❌ **漏过**";
  console.log("| " + r.name + " | " + r.file.replace("bundle/", "") + " | " + r.why + " | " + r.suites.join("/") + " | " + caught + " |");
}
const missed = rows.filter((r) => r.applied && r.caughtBy.length === 0);
// 锚点未命中 = 守护**根本没跑**，和「漏过」一样危险，只是原因不同：
// 一个是测试不够灵敏，一个是源码改过之后变异失效。第 34 轮就是靠这条才发现
// tail-refusal-off / tail-ignore-delivery 早在调整短路顺序时就已经静默失效，
// 而汇总仍打印「全部被抓到」——因为分母只数 applied 的。
const stale = rows.filter((r) => !r.applied);
const caughtRows = rows.filter((r) => r.applied && r.caughtBy.length > 0);
/**
 * score = 被抓到 / 应跑。分母是**应跑**（rows.length），不是 applied 的条数：
 * 锚点未命中（守护根本没跑）与漏过一样算没抓到，否则「源码改过、变异悄悄失效」
 * 会让分数照样满分——那正是这道门要防的假绿。
 */
const score = rows.length ? caughtRows.length / rows.length : null;
const belowMin = score !== null && score + 1e-9 < minScore;
/**
 * 锚点漂了要能直接定位「是哪次改动弄坏的」：STALE 时打出该条目守的判据、守的行为，
 * 以及最后一次命中该锚点的提交。只读查询（git log -S），不动工作树。
 */
const staleHint = (row) => {
  const buf = pristine.get(row.file);
  const src = buf ? buf.toString("utf8") : "";
  const needle = typeof row.find === "function" ? row.find(src) : row.find;
  let last = "锚点为空（find 在当前源码里没取到串）";
  if (needle) {
    try {
      last =
        git(["log", "-1", "--format=%h %ad %s", "--date=short", "-S" + needle, "--", row.file]).trim() ||
        "git 历史里没有这串（新写或从未提交）";
    } catch (e) {
      last = "查询失败（" + e.message + "）";
    }
  }
  return (
    "MUTATION-STALE-HINT name=" + row.name +
    " file=" + row.file +
    " suites=" + row.suites.join("/") +
    " guards=" + row.why +
    " last-match=" + last
  );
};
console.log("");
if (bad.length) {
  console.log("MUTATION-RESTORE-FAIL");
  process.exit(2);
}
if (verbose) {
  for (const r of rows) {
    for (const d of r.detail || []) {
      if (d.code === 0) continue;
      console.log("MUTATION-CAUGHT name=" + r.name + " suite=" + d.suite + " exit=" + d.code + " line=" + (d.tail || "（无输出）"));
    }
  }
}
if (missed.length) {
  console.log("MUTATION-MISSED " + missed.length + " 项（测试存在假绿）：" + missed.map((m) => m.name).join(","));
}
if (stale.length) {
  console.log("MUTATION-STALE " + stale.length + " 项（锚点未命中，守护实际没跑）：" + stale.map((m) => m.name).join(","));
  for (const s of stale) console.log(staleHint(s));
}
if (sinceRef && uncovered.length) console.log(uncoveredLine());
if (belowMin) {
  console.log("MUTATION-SCORE-LOW score=" + pct(score) + "% < min=" + pct(minScore) + "%（" + caughtRows.length + "/" + rows.length + " 条被抓到）");
}
console.log(sinceLine(rows.length, caughtRows.length, score));
if (missed.length || stale.length || belowMin) {
  console.log("共计 " + rows.length + " 条变异，其中 " + caughtRows.length + " 条有效且被抓，score=" + pct(score) + "%");
  process.exit(1);
}
console.log("MUTATION-OK（" + rows.length + " 个变异全部施加并被抓到，score=" + pct(score) + "%）");
process.exit(0);
