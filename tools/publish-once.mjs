#!/usr/bin/env node
/**
 * 一次性推送预检 + 执行。默认只预检，`--go` 才真推。
 *
 * 为什么要有：这个仓库的推送配额是「一天一次」。一次失败就得等明天，
 * 所以把所有「推了才发现」的事前检查搬到推送前面：
 *   1 分支 / 远端 / 忽略规则（_build _tmp releases node_modules .secrets test/wiring-home）
 *   2 密钥扫描：暂存区出现 PAT / AWS key / 私钥头 / .secrets 里那串 token 本值 → 直接拦
 *   3 体积与文件数报告（含单文件 >2 MB 的告警，GitHub 单文件硬限 100 MB）
 *   4 --go：用一次性 URL 推（token 只在进程内存里拼进 URL，不写 remote、不写日志），
 *      推完立刻把 push URL 复位成 DISABLED_NO_PUSH，并回读 `git ls-remote` 核对 sha
 *
 * 用法：
 *   node tools/publish-once.mjs                     # 预检
 *   node tools/publish-once.mjs --scan-only         # 同上，不碰暂存区
 *   node tools/publish-once.mjs --go                # 提交（若有暂存改动）+ 推送一次
 *   node tools/publish-once.mjs --go --message "…"  # 指定提交信息
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const PUBLIC = fileURLToPath(new URL("../", import.meta.url));
const TOKEN_FILE = path.resolve(PUBLIC, "../../../.secrets/github-token.txt"); // 仓库之外
const REMOTE = "origin";
const EXPECTED_BRANCH = "main";
const DISABLED = "DISABLED_NO_PUSH";
const LAW = 100 * 1024 * 1024; // GitHub 单文件硬限
const WARN_FILE = 2 * 1024 * 1024;

const argv = process.argv.slice(2);
const flag = (name) => argv.includes("--" + name);
const opt = (name, dflt) => {
  const hit = argv.find((a) => a.startsWith("--" + name + "="));
  if (hit) return hit.slice(name.length + 3);
  const i = argv.indexOf("--" + name);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--")) return argv[i + 1];
  return dflt;
};

const git = (args, opts = {}) =>
  execFileSync("git", args, { cwd: PUBLIC, encoding: "utf8", maxBuffer: 1 << 28, ...opts }).trim();
const gi = (args) => {
  try {
    return git(args);
  } catch (e) {
    return String((e && e.stdout) || "") + String((e && e.stderr) || "");
  }
};

const fails = [];
const warns = [];
const notes = [];

/* ---------- 1 分支与远端 ---------- */
const branch = gi(["rev-parse", "--abbrev-ref", "HEAD"]);
if (branch !== EXPECTED_BRANCH) fails.push(`当前分支 ${branch}，期望 ${EXPECTED_BRANCH}`);
const fetchUrl = gi(["remote", "get-url", REMOTE]);
if (!fetchUrl) fails.push(`没有远端 ${REMOTE}`);
if (!/^https:\/\/github\.com\//.test(fetchUrl)) fails.push(`${REMOTE} fetch URL 不是 https://github.com/…：${fetchUrl}`);
const pushUrl = gi(["remote", "get-url", "--push", REMOTE]);
notes.push(`remote  fetch ${fetchUrl}`);
notes.push(`        push  ${pushUrl === DISABLED ? DISABLED + "（正常，推送时临时换）" : pushUrl}`);

/* ---------- 2 忽略规则：这些目录一旦进了暂存区就是事故 ---------- */
// 用「探针路径」而不是目录本身：releases/LATEST 是故意跟踪的小指针文件，
// 直接 check-ignore "releases/" 会因为该目录已被跟踪而假红。
const MUST_IGNORE = ["_build/probe", "_tmp/probe", "releases/v9.9.9/probe.tgz", "node_modules/probe", ".secrets/probe", "test/wiring-home/probe"];
for (const p of MUST_IGNORE) {
  const r = gi(["check-ignore", "-v", p]);
  if (!r || /fatal|not a git repository/i.test(r)) fails.push(`.gitignore 没有生效地覆盖 ${p}`);
}
// 反过来核一遍：绝不该出现在暂存区的路径
// 只查新增/修改；删除（D）是把历史误跟踪的产物清出去，本身不算泄漏。
const stagedAll = gi(["diff", "--cached", "--name-status"])
  .split("\n")
  .filter(Boolean)
  .filter((l) => !/^D\t/.test(l))
  .map((l) => l.split("\t").pop());
const leak = stagedAll.filter((f) => /^(_build|_tmp|node_modules|\.secrets)\//.test(f) || /^releases\/v[0-9]/.test(f) || /^test\/wiring-home\//.test(f));
if (leak.length) fails.push("暂存区混进构建/临时产物 " + leak.length + " 个：" + leak.slice(0, 5).join(", "));

/* ---------- 3 暂存区 ---------- */
if (!flag("scan-only")) git(["add", "-A"]);
const stagedRaw = gi(["diff", "--cached", "--name-status"]);
const staged = stagedRaw ? stagedRaw.split("\n").filter(Boolean) : [];
const stagedNames = staged.map((l) => l.split("\t").pop());
const changedOnDisk = gi(["diff", "--name-status"]); // 未暂存的改动（--scan-only 时会有）
if (changedOnDisk) warns.push("工作区还有未暂存改动（--scan-only 模式下正常）：" + changedOnDisk.split("\n").length + " 个文件");

if (staged.length === 0 && !changedOnDisk) notes.push("暂存区为空：没有要提交的改动（只推已有提交）");

/* ---------- 4 密钥扫描 ---------- */
const HARD = [
  [/ghp_[A-Za-z0-9]{36}/, "GitHub PAT (ghp_)"],
  [/github_pat_[A-Za-z0-9_]{20,}/, "GitHub fine-grained PAT"],
  [/gho_[A-Za-z0-9]{36}/, "GitHub OAuth token"],
  [/AKIA[0-9A-Z]{16}/, "AWS access key id"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "私钥块"],
  [/sk-[A-Za-z0-9]{32,}/, "OpenAI 风格 key"],
];
const SOFT = /(password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*["']?[A-Za-z0-9_\-./+]{16,}/i;
const NO_SOFT = /(\.md$|test\/|fixtures?\/|CHANGELOG\.md$)/; // 文档与测试里的示例值只告警

const token = existsSync(TOKEN_FILE) ? readFileSync(TOKEN_FILE, "utf8").trim() : "";
if (!token) fails.push("读不到令牌文件：所有需要推送的步骤都会失败（路径 " + TOKEN_FILE + "）");
else if (!/^ghp_[A-Za-z0-9]{36}$/.test(token)) fails.push("令牌文件内容不像 PAT（长度 " + token.length + "）");

const filesToScan = staged.filter((l) => !/^D\t/.test(l)).map((l) => l.split("\t").pop());
const scanOne = (rel) => {
  const abs = path.join(PUBLIC, rel);
  if (!existsSync(abs)) return;
  let buf;
  try {
    buf = readFileSync(abs);
  } catch {
    return;
  }
  if (buf.length > 4 * 1024 * 1024) return; // 二进制大件交给体积检查
  const text = buf.toString("utf8");
  for (const [re, label] of HARD) {
    const m = text.match(re);
    if (m) fails.push(`密钥命中 ${label} :: ${rel}（${m[0].slice(0, 6)}…）`);
  }
  if (token && text.includes(token)) fails.push(`暂存区出现令牌本值 :: ${rel}`);
  if (SOFT.test(text) && !NO_SOFT.test(rel)) warns.push(`疑似凭据赋值（人工确认）:: ${rel}`);
};
filesToScan.forEach(scanOne);

/* ---------- 5 体积报告 ---------- */
let totalBytes = 0;
const big = [];
for (const rel of filesToScan) {
  const abs = path.join(PUBLIC, rel);
  try {
    const st = statSync(abs);
    totalBytes += st.size;
    if (st.size > WARN_FILE) big.push(`${(st.size / 1048576).toFixed(2)} MB  ${rel}`);
    if (st.size > LAW) fails.push(`超过 GitHub 单文件硬限 100 MB :: ${rel}`);
  } catch {
    /* 删除的文件没有体积 */
  }
}
notes.push(`本次提交 ${filesToScan.length} 个文件 / ${(totalBytes / 1048576).toFixed(2)} MB`);
if (big.length) notes.push("大文件：\n    " + big.join("\n    "));

/* ---------- 6 打印 ---------- */
console.log("");
console.log("PUBLISH-PREFLIGHT " + (fails.length ? "FAIL" : "OK"));
notes.forEach((n) => console.log("  · " + n));
if (warns.length) {
  console.log("  ! 告警 " + warns.length + " 条：");
  warns.slice(0, 20).forEach((w) => console.log("    - " + w));
}
if (fails.length) {
  console.log("  ✗ 阻断 " + fails.length + " 条：");
  fails.forEach((f) => console.log("    - " + f));
  console.log("");
  console.log("不推送。修完再跑。");
  process.exit(1);
}

if (!flag("go")) {
  console.log("");
  console.log("预检通过，未推送。真推：node tools/publish-once.mjs --go");
  console.log("（配额一天一次；推之前确认暂存区内容就是你要发的全部内容）");
  process.exit(0);
}

/* ---------- 7 提交 + 一次推送 ---------- */
const message = opt("message", "release: v" + JSON.parse(readFileSync(path.join(PUBLIC, "bundle/package.json"), "utf8")).version + " — MIT 开源（许可边界见 THIRD-PARTY-NOTICES.md）");
let commitSha = gi(["rev-parse", "HEAD"]);
if (staged.length) {
  git(["-c", "commit.gpgsign=false", "commit", "-m", message]);
  commitSha = gi(["rev-parse", "HEAD"]);
  console.log("  已提交 " + commitSha.slice(0, 12) + " :: " + message);
} else {
  console.log("  暂存区为空，直接推已有提交 " + commitSha.slice(0, 12));
}

const url = fetchUrl.replace("https://", "https://x-access-token:" + token + "@");
let pushed = false;
try {
  // 一次性 URL 只在这一条命令里出现；不写 remote，不发日志正文。
  const pushArgs = ["push"];
  // 重建历史（孤儿提交）后远端分支不是本地祖先，必须 force；用 --force-with-lease 而不是 --force，
  // 这样「远端在此期间被别人改过」会拒绝而不是覆盖。
  if (flag("force")) {
    // 不能用裸 --force-with-lease：本地没有 upstream 配置时会报 "stale info" 而拒绝。
    // 显式给出租约值 = 推送前一刻从远端读到的 sha；远端若在此期间被别人改过，这次推送就失败而不是覆盖。
    let remoteSha = "";
    try {
      remoteSha = execFileSync("git", ["ls-remote", fetchUrl, "refs/heads/" + EXPECTED_BRANCH], { cwd: PUBLIC, encoding: "utf8" }).split(/\s+/)[0] || "";
    } catch {
      remoteSha = "";
    }
    pushArgs.push("--force-with-lease=refs/heads/" + EXPECTED_BRANCH + ":" + remoteSha);
    console.log("  租约：远端 " + EXPECTED_BRANCH + " = " + (remoteSha ? remoteSha.slice(0, 12) : "（空，首次推）"));
  }
  pushArgs.push(url, "HEAD:refs/heads/" + EXPECTED_BRANCH);
  execFileSync("git", pushArgs, {
    cwd: PUBLIC,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  pushed = true;
  console.log("  推送完成");
} catch (e) {
  const err = String((e && e.stderr) || (e && e.stdout) || e);
  console.log("  推送失败：" + err.split("\n").filter((l) => l && !/x-access-token:/.test(l)).slice(-3).join(" | "));
  console.log("");
  console.log("不要在同一天重试。先备份：git bundle create ../dsh-bundle-$(date).bundle --all");
}

// 无论成败都把 push URL 复位，避免残留
try {
  git(["remote", "set-url", "--push", REMOTE, DISABLED]);
} catch {
  /* 复位失败不影响结论 */
}

if (!pushed) process.exit(2);

/* ---------- 8 回读核对 ---------- */
try {
  const remoteHead = git(["ls-remote", fetchUrl, "refs/heads/" + EXPECTED_BRANCH]).split(/\s+/)[0];
  const same = remoteHead === commitSha;
  console.log("  ls-remote " + remoteHead.slice(0, 12) + (same ? " · 与本地 HEAD 一致" : " · 与本地 HEAD " + commitSha.slice(0, 12) + " 不一致"));
  console.log("");
  console.log(same ? "PUBLISH-OK" : "PUBLISH-VERIFY-FAIL");
  process.exit(same ? 0 : 3);
} catch (e) {
  console.log("  ls-remote 读不到（网络）：" + String(e.message).split("\n")[0]);
  console.log("");
  console.log("PUBLISH-PUSHED-UNVERIFIED");
}
