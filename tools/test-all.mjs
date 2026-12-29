#!/usr/bin/env node
/**
 * 判据总入口：一条命令跑一层或全部。
 *
 * 为什么要分层（照 SQLite 的 quicktest / veryquick / full 分层思路）：
 *   - 裸机上能跑的判据（静态、判定、文档、打包）必须每次 push 都跑；
 *   - 依赖宿主实物的判据（app.asar、profile 装态）在没有 DSH 的机器上跑不了，
 *     硬跑只会得到「文件不存在」的噪声，或者更糟——被写死成永远绿。
 *     所以这些单独成层，缺环境时**显式 SKIP**，并要求 --allow-no-host 才放行。
 *
 * 层：
 *   quick     静态与判定判据（无外部依赖）
 *   selftest  各判据的反向验证（判据自己失效时能不能红）
 *   mutation  变异守护（故意改坏源码，看判据抓不抓）
 *   host      依赖宿主 asar / profile 装态的判据
 *   all       quick + selftest + mutation + host
 *
 * 用法：
 *   node tools/test-all.mjs                  # 等价 --layer=all，本地默认
 *   node tools/test-all.mjs --layer=quick
 *   node tools/test-all.mjs --layer=quick --allow-no-host   # CI 用
 *   node tools/test-all.mjs --layer=host --allow-no-host    # CI 里会全部 SKIP
 *   node tools/test-all.mjs --json           # 机读输出，CI 汇总用
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { resolveAsar } from "./asar-index.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TEST_DIR = path.join(ROOT, "test");

/** 依赖宿主实物的判据。 */
const HOST_DEPENDENT = new Set([
  "engines-all.mjs",
  "host-compat.mjs",
  "installed-parity.mjs",
  // 用宿主 asar 里那份 js-yaml 真解析 patch —— 正则判据抓不到「!!js !」这类
  // 会在解析阶段整份作废的写法，只有真解析能抓。必须依赖宿主实物。
  "patch-yaml.mjs",
  "seams.mjs",
  "wiring.mjs",
  // 题库（data/seeds340.json 驱动）技术上也只读仓库文件，但按约定归宿主侧：
  // 题库测试量的是判定质量、不是流程稳定性，放自己的机器上跑，不占 GitHub 托管 runner。
  "seeds.mjs",
]);

/** 支持 --self-test 的判据（反向验证）。 */
// 只列真正实现了 --self-test 的。docs/manifest 把第一个参数当 ROOT 路径，
// detect/late-refusal 没有自检入口——硬塞进这一层只会得到 ENOENT 噪声。
const SELF_TESTABLE = new Set([
  "engines-all.mjs",
  "copy.mjs",
  "patch-yaml.mjs",
  // 这两个的 --self-test 一直在，但没登记 → 链上从来没跑过它们。
  // installed-parity 的自检就是「假安装态该红时红」，正是防假绿的最后一层。
  "installed-parity.mjs",
  "host-compat.mjs",
]);

/** 变异守护按套跑，不是按文件。arg 是传给 mutation-run 的参数。 */
const MUTATION_SUITES = [
  // 3.21.9：原来这里只跑 5 个过滤器，全量里两条锚点早已失效
  // （lane-squash-off / lane-compact-off，源码改成 compact 复用之后 find 不再命中），
  // 而链上永远看不到——因为那两条根本不在过滤器里。改为整表一次跑：
  // mutation-run 自己是 exit 1（STALE 与 MISSED 都算红），任何一条锚点失效都会把链打断。
  // 标签不写条数：数是 mutation-run 自己报的，写死的 39 与实际 37 已经对不上过一次。
  { label: "all", arg: "" },
];

const argv = process.argv.slice(2);
const layer = (argv.find((a) => a.startsWith("--layer=")) || "--layer=all").split("=")[1];
const allowNoHost = argv.includes("--allow-no-host");
const asJson = argv.includes("--json");

// 宿主路径：环境变量优先；没设时 DSH_HOME 落 ~/.dsh（同 tools/check-bom.mjs），asar 走宿主探测。
const DSH_HOME = process.env.DSH_HOME || path.join(homedir(), ".dsh");
const ASAR = process.env.ARMOR2_DSH_ASAR || resolveAsar();
const PROFILE = path.join(DSH_HOME, "profiles", "desktop", "node_modules", "@local", "dsh-infinite-gen-n");

const hostAvailable = existsSync(ASAR) && existsSync(PROFILE);
const hostWhy = !existsSync(ASAR)
  ? "缺 app.asar（" + ASAR + "；设置 DSH_APP_ASAR）"
  : "缺装态（" + PROFILE + "；设置 DSH_HOME）";

const allFiles = readdirSync(TEST_DIR).filter((f) => f.endsWith(".mjs")).sort();
const quickFiles = allFiles.filter((f) => !HOST_DEPENDENT.has(f));

const run = (name, script, args = []) => {
  const started = Date.now();
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    // 没有超时的话，一条挂死的判据会把整层拖到 CI 的 6 小时上限。
    timeout: 600000,
    env: { ...process.env, ARMOR2_CI: process.env.ARMOR2_CI || "" },
  });
  const ms = Date.now() - started;
  const out = ((r.stdout || "") + (r.stderr || "")).trimEnd();
  const timedOut = Boolean(r.error && r.error.code === "ETIMEDOUT");
  const lastLine = timedOut
    ? "超时被杀（600 s）：判据没有结束"
    : out.split("\n").filter((l) => l.trim()).pop() || "";
  const ok = r.status === 0 && !timedOut;
  // 末行是 xxx-SKIP（…）说明这一条没有验证任何东西：不能算 ok，只能进 skipped。
  const skippedLine = ok && /-SKIP[（(]/.test(lastLine);
  return { name, script, ok, status: r.status, ms, lastLine, out, skipped: skippedLine };
};

const results = [];
const skipped = [];

/** 结果分流：SKIP 末行进 skipped（不参与 ok 统计），其余进 results。 */
const collect = (r) => {
  if (r.skipped) skipped.push({ name: r.name, why: r.lastLine.slice(0, 120) });
  else results.push(r);
  return r;
};

const runLayer = (files) => {
  for (const f of files) collect(run(f, path.join(TEST_DIR, f)));
};

/**
 * 产物自愈：releases/ 不进 git，干净检出上一条 tarball 都没有，而 matrix-build /
 * docs-counts 要靠它判。这里只做「缺就生成」，是否过期仍交给判据 —— 构建不能自证。
 * 必须在所有层之前跑：原来它排在 quick 之后，于是同一个命令第一次与第二次看到的
 * 磁盘状态不同（第一次 docs-counts 无 releases 可看，第二次有）。
 */
if (layer !== "quick") {
  const version = JSON.parse(readFileSync(path.join(ROOT, "bundle", "package.json"), "utf8")).version;
  const matrixDir = path.join(ROOT, "releases", "v" + version);
  if (!existsSync(path.join(matrixDir, "MATRIX.json"))) {
    console.log("产物缺失：先跑 build-matrix 生成按版包…");
    const built = spawnSync(process.execPath, [path.join(ROOT, "tools", "build-matrix.mjs")], { cwd: ROOT, encoding: "utf8" });
    if (built.status !== 0) {
      console.log("  注意 build-matrix 退出码 " + built.status + "：" + String(built.stderr || "").split("\n")[0]);
    }
  }
}

if (layer === "quick" || layer === "all") runLayer(quickFiles);

if (layer === "host" || layer === "all") {
  const hostFiles = allFiles.filter((f) => HOST_DEPENDENT.has(f));
  if (!hostAvailable) {
    if (!allowNoHost) {
      for (const f of hostFiles) results.push({ name: f, ok: false, skipped: false, lastLine: "缺宿主环境：" + hostWhy, ms: 0 });
    } else {
      for (const f of hostFiles) skipped.push({ name: f, why: hostWhy });
    }
  } else {
    runLayer(hostFiles);
  }
}

if (layer === "selftest" || layer === "all") {
  for (const f of [...SELF_TESTABLE].filter((x) => allFiles.includes(x))) {
    // engines-all 的自检要先从宿主 asar 里提 semver，裸机跑必然失败。
    // 这不是判据不过，是环境不具备——和 host 层同样处理，绝不混成红或假绿。
    if (f === "engines-all.mjs" && !hostAvailable) {
      if (allowNoHost) skipped.push({ name: f + " --self-test", why: hostWhy });
      else results.push({ name: f + " --self-test", ok: false, skipped: false, lastLine: "缺宿主环境：" + hostWhy, ms: 0 });
      continue;
    }
    collect(run(f + " --self-test", path.join(TEST_DIR, f), ["--self-test"]));
  }
}

if (layer === "mutation" || layer === "all") {
  for (const suite of MUTATION_SUITES) {
    collect(run("mutation:" + suite.label, path.join(ROOT, "tools", "mutation-run.mjs"), [suite.arg]));
  }
}

/* 产物自愈已上移到分层执行之前（见上面 ensure 段）。 */
if (layer === "coverage" || layer === "all") {
  // 阈值 80%：实测 82.3%（index 82.9 / normalize 75.2 / armor-rules 94.3），
  // 留 2% 余量当护栏——低于它说明有整块路径没人跑过。
  collect(run("coverage (min 80%)", path.join(ROOT, "tools", "coverage.mjs"), ["--min=80"]));
}

const failed = results.filter((r) => !r.ok);

if (asJson) {
  console.log(JSON.stringify({
    layer,
    hostAvailable,
    total: results.length,
    failed: failed.length,
    skipped,
    results: results.map(({ out, ...rest }) => rest),
  }, null, 2));
} else {
  for (const r of results) {
    const mark = r.ok ? "ok  " : "FAIL";
    console.log(`${mark}  ${String(r.name).padEnd(34)} ${String(r.ms).padStart(6)} ms  ${r.lastLine.slice(0, 90)}`);
  }
  for (const s of skipped) console.log(`skip  ${s.name.padEnd(34)} ${"".padStart(6)}     ${s.why}`);

  console.log("");
  const tail =
    `${results.length} 项跑完，失败 ${failed.length}` +
    (skipped.length ? `，跳过 ${skipped.length}（未验证，不算通过）` : "");
  if (failed.length) {
    console.log("TEST-ALL-FAIL（" + tail + "）");
    for (const f of failed) {
      console.log("\n---- " + f.name + " ----");
      console.log((f.out || "").split("\n").slice(-15).join("\n"));
    }
    process.exit(1);
  }
  console.log("TEST-ALL-OK（" + tail + "）");
  if (skipped.length) {
    for (const s of skipped) console.log("  未验证 · " + String(s.name).padEnd(30) + " " + String(s.why).slice(0, 110));
    console.log("注意：上面这些项没有验证任何东西（不是通过）。要覆盖宿主相关项，在装了 DSH 的机器上跑 node tools/test-all.mjs --layer=host。");
  }
}

process.exit(failed.length ? 1 : 0);
