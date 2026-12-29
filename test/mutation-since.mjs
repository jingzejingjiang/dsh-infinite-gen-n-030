#!/usr/bin/env node
/**
 * `tools/mutation-run.mjs --since` 的判据（判据本身的判据）。
 *
 * 为什么不在真实工作树里测：`--since` 会让变异**真的改写**锚点文件。在仓库里跑，就等于在
 * 别人正改 `bundle/index.js` 的同时反复重写它。所以这里造一个临时 git 场景，把当前的
 * `tools/mutation-run.mjs` 逐字节拷进沙盒的 `tools/` —— 脚本的 ROOT 由自身位置推导，
 * 拷进去就等于换了一整棵工作树，git 变更集也在沙盒里算，真实仓库一个字节都不动。
 *
 * 四条断言，全部真跑子进程（不是读源码做字符串匹配）：
 *   ① 改 `bundle/normalize.js` → `--since` 至少选中 1 条，且选中的是 normalize-probe-off
 *   ② 改 `LICENSE`（没有任何变异覆盖）→ 打印 `MUTATION-NO-TARGET` 且 exit 1
 *   ③ 应跑的变异没被抓到（锚点未命中）→ score 低于下限 → exit 1，输出含 `score=xx% < min`
 *   ④ 同一条变异真被抓到时 → `score=100%` 且 exit 0（证明这道门不是恒红）
 *
 * 用法：node test/mutation-since.mjs
 */

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SRC = join(ROOT, "tools", "mutation-run.mjs");
const KEEP = process.argv.includes("--keep");

/* ── 沙盒夹具 ──────────────────────────────────────────────────────────── */

/** 与变异表 stance-floor-empty 的锚点一致（find 命中 → 变异可施加）。 */
const INDEX_V1 = [
  "// sandbox fixture：只为变异锚点而存在，不是真插件源码",
  "function pickFloor() {",
  "  const floor = REANCHOR_TEXT;",
  "  return floor;",
  "}",
  "export { pickFloor };",
  "",
].join("\n");

/** 与 V1 有差异（git 视为改动）但锚点仍在 → 变异可施加。 */
const INDEX_V2 = INDEX_V1.replace("// sandbox fixture", "// sandbox fixture v2");

/** 锚点被删（源码改过）→ 变异施加不上，只能标「锚点未命中」。 */
const INDEX_V3 = INDEX_V1.replace("  const floor = REANCHOR_TEXT;\n", "");

/** 与变异表 normalize-probe-off 的锚点一致（file 是 bundle/normalize.js）。 */
const NORMALIZE_V1 = [
  "// sandbox fixture：normalize-probe-off 的锚点",
  "export function probe(text, squash) {",
  "  const probe = squash(text);",
  "  return probe;",
  "}",
  "",
].join("\n");
const NORMALIZE_V2 = NORMALIZE_V1 + "// v2\n";

/**
 * 沙盒里的判据：真的会被变异改坏的那一条会红。
 * 变异把 `const floor = REANCHOR_TEXT;` 换成 `const floor = "";`，这里就抓这个形态。
 */
const DETECTOR = [
  'import { readFileSync } from "node:fs";',
  'const src = readFileSync(new URL("../bundle/index.js", import.meta.url), "utf8");',
  'if (src.includes(\'const floor = "";\')) {',
  '  console.log("FAIL: 立场行被清空（floor 变空串）");',
  "  process.exit(1);",
  "}",
  'console.log("ok");',
  "process.exit(0);",
  "",
].join("\n");

const sh = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: "utf8" });

const git = (dir, args) => {
  const r = sh("git", args, dir);
  if (r.error) throw new Error("git 起不来：" + (r.error.message || String(r.error)));
  if (r.status !== 0) throw new Error("git " + args.join(" ") + " 失败：" + String(r.stderr || "").trim());
  return String(r.stdout || "");
};

const commit = (dir, msg) =>
  git(dir, [
    "-c", "user.name=mutation-since",
    "-c", "user.email=mutation-since@local",
    "-c", "commit.gpgsign=false",
    "commit", "-q", "-m", msg,
  ]);

/** 沙盒 = 一棵完整的小工作树（含当前 mutation-run 的逐字节副本）。 */
const makeSandbox = () => {
  const dir = mkdtempSync(join(tmpdir(), "armor2-since-"));
  mkdirSync(join(dir, "tools"), { recursive: true });
  mkdirSync(join(dir, "bundle"), { recursive: true });
  mkdirSync(join(dir, "test"), { recursive: true });
  copyFileSync(SRC, join(dir, "tools", "mutation-run.mjs"));
  writeFileSync(join(dir, "bundle", "package.json"), JSON.stringify({ name: "mutation-since-sandbox", version: "0.0.1" }, null, 2) + "\n", "utf8");
  writeFileSync(join(dir, "bundle", "index.js"), INDEX_V1, "utf8");
  writeFileSync(join(dir, "bundle", "normalize.js"), NORMALIZE_V1, "utf8");
  writeFileSync(join(dir, "README.md"), "# sandbox\n", "utf8");
  writeFileSync(join(dir, "LICENSE"), "v1\n", "utf8");
  // 同一条变异的两套自检都装上：施加成功就应该至少有一条红。
  writeFileSync(join(dir, "test", "stance-order.mjs"), DETECTOR, "utf8");
  writeFileSync(join(dir, "test", "budget.mjs"), DETECTOR, "utf8");
  git(dir, ["-c", "init.defaultBranch=main", "init", "-q"]);
  git(dir, ["add", "-A"]);
  commit(dir, "base");
  return dir;
};

/** 在沙盒里跑沙盒那份 mutation-run。 */
const run = (dir, args) => {
  const r = sh(process.execPath, [join(dir, "tools", "mutation-run.mjs"), ...args], dir);
  const out = String(r.stdout || "") + String(r.stderr || "");
  if (r.error && !out) return { code: -1, out: String(r.error.message || r.error) };
  return { code: r.status, out };
};

/* ── 断言 ──────────────────────────────────────────────────────────────── */

const fails = [];
const check = (name, cond, detail) => {
  console.log((cond ? "✓ " : "✗ ") + name + (cond ? "" : "\n    ← " + detail));
  if (!cond) fails.push(name);
};
const tail = (s, n = 4) => s.trimEnd().split("\n").slice(-n).join("\n    | ");
const sinceLineOf = (out) => (out.match(/MUTATION-SINCE [^\n]*/) || [null])[0];
const num = (line, key) => {
  const m = (line || "").match(new RegExp(key + "=(\\d+)"));
  return m ? Number(m[1]) : null;
};

let sandbox = null;
try {
  sandbox = makeSandbox();
  console.log("沙盒：" + sandbox);
  console.log("");

  /* ① 改 bundle/normalize.js → --since 至少选中 1 条 ─────────────────── */
  writeFileSync(join(sandbox, "bundle", "normalize.js"), NORMALIZE_V2, "utf8");
  const r1 = run(sandbox, ["--since=HEAD", "--list"]);
  const line1 = sinceLineOf(r1.out);
  const selected1 = num(line1, "selected");
  check(
    "① 改 bundle/normalize.js：--since 选中 ≥1 条，且是 normalize-probe-off",
    r1.code === 0 && selected1 !== null && selected1 >= 1 && r1.out.includes("normalize-probe-off"),
    "exit=" + r1.code + " selected=" + selected1 + "\n    " + tail(r1.out),
  );
  check(
    "①b 同一场景只列被选中的条目（没选中的不出现）",
    r1.out.includes("bundle/normalize.js") && !r1.out.includes("· bundle/index.js ·"),
    "\n    " + tail(r1.out, 6),
  );

  /* 让 normalize 的改动落进 HEAD，后面只剩单个文件的改动面 ──────────── */
  git(sandbox, ["add", "-A"]);
  commit(sandbox, "normalize bump");

  /* ② 改 LICENSE（无变异覆盖）→ MUTATION-NO-TARGET + exit 1 ─────────── */
  writeFileSync(join(sandbox, "LICENSE"), "v2\n", "utf8");
  const r2 = run(sandbox, ["--since=HEAD"]);
  const line2 = sinceLineOf(r2.out);
  check(
    "② 改 LICENSE：打印 MUTATION-NO-TARGET 且 exit 1（不许静默通过）",
    r2.code === 1 && r2.out.includes("MUTATION-NO-TARGET") && r2.out.includes("LICENSE"),
    "exit=" + r2.code + " since=" + line2 + "\n    " + tail(r2.out),
  );
  check("②b 一条都没跑（selected=0）", num(line2, "selected") === 0 && num(line2, "files") >= 1, "since=" + line2);
  // 把 LICENSE 还原：后面两个场景只让 bundle/index.js 处于改动状态。
  writeFileSync(join(sandbox, "LICENSE"), "v1\n", "utf8");

  /* ④ 变异真被抓到 → score=100% 且 exit 0 ──────────────────────────── */
  writeFileSync(join(sandbox, "bundle", "index.js"), INDEX_V2, "utf8");
  const r4 = run(sandbox, ["--since=HEAD", "--suite=stance-order"]);
  const line4 = sinceLineOf(r4.out);
  check(
    "④ 变异被抓到：score=100% 且 exit 0（门槛不是恒红）",
    r4.code === 0 && num(line4, "selected") === 1 && num(line4, "caught") === 1 && /score=100%/.test(line4 || "") && r4.out.includes("MUTATION-OK"),
    "exit=" + r4.code + " since=" + line4 + "\n    " + tail(r4.out, 6),
  );
  check(
    "④b 跑完把锚点文件逐字节还原",
    readFileSync(join(sandbox, "bundle", "index.js"), "utf8") === INDEX_V2,
    "bundle/index.js 与施加变异前的字节不一致",
  );

  /* ③ 应跑的变异没被抓到 → score 低于下限 → exit 1 ─────────────────── */
  writeFileSync(join(sandbox, "bundle", "index.js"), INDEX_V3, "utf8");
  const r3 = run(sandbox, ["--since=HEAD", "--suite=stance-order"]);
  const line3 = sinceLineOf(r3.out);
  check(
    "③ 锚点未命中：score=0% < min=95% 且 exit 1",
    r3.code === 1 &&
      r3.out.includes("MUTATION-STALE") &&
      /MUTATION-SCORE-LOW score=0% < min=95%/.test(r3.out) &&
      num(line3, "selected") === 1 &&
      num(line3, "caught") === 0,
    "exit=" + r3.code + " since=" + line3 + "\n    " + tail(r3.out),
  );
  check(
    "③b --min-score 可显式收紧：同样 0% 仍红",
    (() => {
      const r = run(sandbox, ["--since=HEAD", "--suite=stance-order", "--min-score=1"]);
      return r.code === 1 && /MUTATION-SCORE-LOW score=0% < min=100%/.test(r.out);
    })(),
    "改 --min-score=1 后行为不符",
  );
} catch (e) {
  console.log("✗ 沙盒搭建/执行异常：" + (e && e.message ? e.message : String(e)));
  fails.push("exception");
} finally {
  if (sandbox && !KEEP) {
    try {
      rmSync(sandbox, { recursive: true, force: true });
    } catch {
      /* 清不掉不影响结论 */
    }
  } else if (sandbox) {
    console.log("（--keep：沙盒保留在 " + sandbox + "）");
  }
}

console.log("");
if (fails.length) {
  console.log("MUTATION-SINCE-TEST-FAIL " + fails.length + " 项：" + fails.join(" / "));
  process.exit(1);
}
console.log("MUTATION-SINCE-TEST-OK（①--since 选面 / ②NO-TARGET 不许静默绿 / ③score 下限 / ④抓到时为绿）");
process.exit(0);
