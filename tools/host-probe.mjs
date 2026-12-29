#!/usr/bin/env node
/**
 * 逐版宿主验契约面（按归属包查，不猜）。
 *
 * 为什么不能直接拆 `@deepseek-ai/dsh` 那个包：它只是 CLI 外壳（8 个 .js + 774 个 .md），
 * 真正的瀑布（llm/stream、agent/pre-step…）在它的依赖里。所以这一版改成：
 *   1 取宿主版本的发布时间 T
 *   2 对每个「拥有该标识的包」，在它自己的版本表里选「发布时刻 ≤ T 的最新版」
 *   3 只下那个包的小 tarball，在包里数标识出现次数
 *
 * 归属表（标识 → 包）不是猜的，是宿主 asar 里读到的事实：
 *   llm/stream            @deepseek-ai/dsh-llm
 *   agent/pre-step        @deepseek-ai/dsh-agent-loop
 *   agent/request-finish  @deepseek-ai/dsh-agent-loop
 *   systemPrompt          @deepseek-ai/dsh-system-prompt
 *   webServer             @deepseek-ai/dsh-host-webserver
 *   agentPresets          @deepseek-ai/dsh-agent-preset-registry
 *   commands              @deepseek-ai/dsh-commands
 *
 * 用法：
 *   node tools/host-probe.mjs                 # 矩阵全部版本
 *   node tools/host-probe.mjs --only=0.3.0-rc.5
 *   node tools/host-probe.mjs --update-matrix # 全绿的版本在 hosts.json 标 static
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const PUBLIC = fileURLToPath(new URL("../", import.meta.url));
const MATRIX = path.join(PUBLIC, "matrix", "hosts.json");
const PROBE = path.join(PUBLIC, "matrix", "probe.json");
const CACHE = path.join(PUBLIC, "_tmp", "host-probe");

const OWNER = {
  "llm/stream": "@deepseek-ai/dsh-llm",
  "agent/pre-step": "@deepseek-ai/dsh-agent-loop",
  "agent/request-finish": "@deepseek-ai/dsh-agent-loop",
  systemPrompt: "@deepseek-ai/dsh-system-prompt",
  webServer: "@deepseek-ai/dsh-host-webserver",
  agentPresets: "@deepseek-ai/dsh-agent-preset-registry",
  commands: "@deepseek-ai/dsh-commands",
};
// 必需：插件没有它们就跑不起来。
const CORE = ["llm/stream", "agent/pre-step", "systemPrompt", "webServer"];
// 可选：有则用、无则退化，逐版差异在这里显形（`agent/request-finish` 是 0.4.0-alpha.1 才有的，
// 0.3.x 全线没有 —— 这正是「把续写重发改走 request-finish」会砍掉 6 个版本的原因）。
const OPTIONAL = ["agent/request-finish", "agentPresets", "commands"];

async function fetchJson(url) {
  for (let i = 0; i < 5; i += 1) {
    try {
      // 没有超时的 fetch 会让一次镜像抖动把整轮探测挂住，之后写出来的表是半成品。
      const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
    } catch {
      /* 重试 */
    }
    await new Promise((res) => setTimeout(res, 1500));
  }
  return null;
}

function sh(cmd, args, cwd) {
  const useShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(cmd);
  return execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], shell: useShell });
}
function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const abs = path.join(dir, n);
    if (statSync(abs).isDirectory()) walk(abs, out);
    else out.push(abs);
  }
  return out;
}

/** 包版本表缓存（一份 1–5 MB，逐版复用）。 */
const regCache = new Map();
// registry 基址可覆盖：registry.npmjs.org 在部分网络里 SSL 直接失败（实测这台机），
// npmmirror 有同一份版本表与 time 字段。ARMOR2_REGISTRY 可指内网镜像。
const REGISTRY = (process.env.ARMOR2_REGISTRY || "https://registry.npmmirror.com").replace(/\/$/, "");
async function registryOf(pkg) {
  if (regCache.has(pkg)) return regCache.get(pkg);
  const doc = await fetchJson(REGISTRY + "/" + pkg.replace("/", "%2F"));
  regCache.set(pkg, doc);
  return doc;
}

/** 发布时刻 ≤ hostTime 的最新版本；找不到返回 null。 */
function versionAtOrBefore(doc, hostTime) {
  if (!doc || !doc.time || !doc.versions) return null;
  const hostMs = Date.parse(hostTime);
  let best = null;
  let bestMs = -Infinity;
  for (const [v, iso] of Object.entries(doc.time)) {
    if (v === "created" || v === "modified") continue;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms) || ms > hostMs) continue;
    if (!doc.versions[v]) continue;
    if (ms > bestMs) {
      bestMs = ms;
      best = v;
    }
  }
  return best;
}

async function ensurePkg(pkg, version) {
  const dir = path.join(CACHE, "pkg", pkg.replace(/[@/]/g, "_") + "@" + version);
  const inner = path.join(dir, "package");
  if (existsSync(inner)) return inner;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  sh(npmCmd, ["pack", pkg + "@" + version, "--json"], dir);
  const tgz = readdirSync(dir).find((n) => n.endsWith(".tgz"));
  if (!tgz) throw new Error("npm pack 无产物：" + pkg + "@" + version);
  sh("tar", ["-xzf", tgz], dir);
  return inner;
}

const matrix = JSON.parse(readFileSync(MATRIX, "utf8"));
const argv = process.argv.slice(2);
const only = (argv.find((a) => a.startsWith("--only=")) || "").slice("--only=".length);
const targets = only ? matrix.versions.filter((v) => v.host === only) : matrix.versions;
if (!targets.length) {
  console.error("矩阵里没有这个宿主版本：" + only);
  process.exit(2);
}

const results = [];
/** 因为 registry/网络没探成的版本：不许覆盖旧结论，也不许据此改 hosts.json。 */
const registryFailures = [];
for (const entry of targets) {
  process.stdout.write("probe " + entry.host.padEnd(14));
  const hostDoc = await registryOf("@deepseek-ai/dsh");
  const hostTime = hostDoc && hostDoc.time && hostDoc.time[entry.host];
  if (!hostTime) {
    // 与「宿主真的缺 CORE」区分开：这是探测没成功，不能覆盖上一次的结论。
    console.log("  FAIL 拿不到该版本的发布时间（registry 或网络）");
    results.push({ host: entry.host, ok: false, why: "registry" });
    registryFailures.push(entry.host);
    continue;
  }
  const perPackage = {};
  const found = {};
  const missing = [];
  for (const token of [...CORE, ...OPTIONAL]) {
    const pkg = OWNER[token];
    if (!perPackage[pkg]) {
      const doc = await registryOf(pkg);
      const ver = versionAtOrBefore(doc, hostTime);
      perPackage[pkg] = { version: ver, dir: ver ? await ensurePkg(pkg, ver) : null };
    }
    const slot = perPackage[pkg];
    let n = 0;
    if (slot.dir) {
      for (const f of walk(slot.dir)) {
        if (!/\.(js|mjs|cjs)$/.test(f)) continue;
        n += readFileSync(f, "utf8").split(token).length - 1;
      }
    }
    found[token] = n;
    if (n === 0 && CORE.includes(token)) missing.push(token);
  }
  const caps = Object.fromEntries(OPTIONAL.map((t) => [t, found[t] > 0]));
  const ok = missing.length === 0;
  results.push({
    host: entry.host,
    ok,
    hostPublishedAt: hostTime,
    packages: Object.fromEntries(Object.entries(perPackage).map(([k, v]) => [k, v.version])),
    tokens: found,
    missing,
    caps,
  });
  const capText = OPTIONAL.map((t) => t + "=" + (caps[t] ? "有" : "无")).join(" ");
  console.log((ok ? "  ok  " : "  FAIL") + " " + new Date(hostTime).toISOString().slice(0, 10) + (missing.length ? " · 缺 " + missing.join(",") : " · CORE 全在") + " · " + capText);
}

let prev = { versions: [] };
if (existsSync(PROBE)) {
  try {
    prev = JSON.parse(readFileSync(PROBE, "utf8"));
  } catch {
    /* 重写 */
  }
}
const merged = new Map((prev.versions || []).map((v) => [v.host, v]));
// 只有真正探到的结论才写回：一次网络抖动不该把 10 版都写成 ok:false。
for (const r of results) {
  if (r.why === "registry") continue;
  merged.set(r.host, r);
}
const versions = [...merged.values()].sort((a, b) => a.host.localeCompare(b.host, "en"));
const doc = {
  $comment:
    "node tools/host-probe.mjs 生成。CORE 全部在归属包里出现过才算 ok；ok 的版本才允许 hosts.json 标 static。" +
    "hosts 取自 matrix/hosts.json（不是历史并集）；registry 与 generatedAt 只在这一版结论变化时更新。",
  // provenance：换 registry 之后这张表要能自证来源与时间，否则「镜像少了版本」无法追。
  // generatedAt 只在结论真的变了才动 —— 否则每跑一次 probe.json 都 dirty，判据与提交全是噪声。
  generatedAt:
    prev.registry === REGISTRY && JSON.stringify(prev.versions || []) === JSON.stringify(versions) && prev.generatedAt
      ? prev.generatedAt
      : new Date().toISOString(),
  registry: REGISTRY,
  // 宿主清单以矩阵为准：prev 里可能还留着已经从 hosts.json 删掉的版本。
  hosts: matrix.versions.map((v) => v.host).sort((a, b) => a.localeCompare(b, "en")),
  owner: OWNER,
  core: CORE,
  optional: OPTIONAL,
  versions,
};
if (JSON.stringify(prev) !== JSON.stringify(doc)) {
  writeFileSync(PROBE, JSON.stringify(doc, null, 2) + "\n", "utf8");
}

if (argv.includes("--update-matrix")) {
  if (registryFailures.length) {
    console.error(
      "\n拒绝 --update-matrix：" + registryFailures.join(", ") + " 因为 registry/网络没探成。" +
        "这条命令会按探测结果改 hosts.json 的 verified，拿半成品表改矩阵等于让网络抖动改写兼容声明。",
    );
    process.exit(1);
  }
  let changed = 0;
  for (const v of matrix.versions) {
    const p = doc.versions.find((x) => x.host === v.host);
    const next = v.verified === "run" ? "run" : p && p.ok ? "static" : "declared";
    if (next !== v.verified) {
      v.verified = next;
      changed += 1;
    }
  }
  writeFileSync(MATRIX, JSON.stringify(matrix, null, 2) + "\n", "utf8");
  console.log("hosts.json 更新 " + changed + " 条 verified");
}

console.log("");
const bad = results.filter((r) => !r.ok);
console.log("probe.json → matrix/probe.json（累计 " + doc.versions.length + " 版）");
if (bad.length) {
  console.log("HOST-PROBE-FAIL " + bad.length + " 版");
  process.exit(1);
}
console.log("HOST-PROBE-OK（必需标识在各自归属包里全部出现；可选标识的逐版差异见 probe.json 的 caps）");
