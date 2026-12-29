#!/usr/bin/env node
/**
 * 单包多版本：一个 tarball 里带全部按版差异，安装时按宿主版本挑一份。
 *
 * 现状（为什么之前是 7 个包）：`matrix/hosts.json` 列 7 个宿主版本，`build-matrix.mjs`
 * 各出一个 tarball，唯一差异是 `package.json` 的 `engines.dsh` 与 `dsh.compat.tested`。
 * 7 个包对发布者是 7 份发布物、对用户是「下错了就装不上」。
 *
 * 这个脚本把它们合成一个：
 *   package/…                     全部共用文件（按 files 白名单，与按版包逐字节相同）
 *   package/package.json          engines.dsh 用源声明（`||` 连三个版本），真正的钉死交给 variant
 *   package/variants/index.json   {"v":1,"rule":"runtimeVersion","hosts":[…]}
 *   package/variants/<host>.json  该宿主的 engines / compat.tested
 *
 * 安装时由 install/install-armor2.mjs 读宿主实际版本，把 `variants/<host>.json`
 * 合并进已安装的 package.json —— 「自动识别到哪个版本就用哪个版本的文件」在
 * 这里落地为「自动识别后写对应版本的 engines 声明」。真正的行为差异（cordis
 * 契约按 minor 分线）由 `cordis.patch.yml` 里已有的 `!!js` 探针在**运行期**按
 * `profileContext.runtimeVersion` 二选一，那是运行时自动识别，不依赖安装期。
 *
 * 用法：
 *   node tools/build-multi.mjs          # 出 releases/<ver>/armor2-<ver>-multi.tgz
 *   node tools/build-multi.mjs --list   # 只看会封进哪几版
 */

import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { applyVariantsToManifest, writeVariants } from "./variants.mjs";

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE = path.join(PUBLIC, "bundle");
const PKG = JSON.parse(readFileSync(path.join(BUNDLE, "package.json"), "utf8"));
const VERSION = PKG.version;
const HOSTS = JSON.parse(readFileSync(path.join(PUBLIC, "matrix", "hosts.json"), "utf8"));
const OUT_DIR = path.join(PUBLIC, "releases", "v" + VERSION);
const OUT = path.join(OUT_DIR, "armor2-" + VERSION + "-multi.tgz");
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

const hostList = (Array.isArray(HOSTS) ? HOSTS : HOSTS.versions || HOSTS.hosts || []).map((h) =>
  typeof h === "string" ? h : h.host,
);

function matcher(files) {
  const rules = files.map((entry) => {
    if (entry.includes("*")) {
      const re = new RegExp("^" + entry.split("*").map((s) => s.replace(/[.+^${}()|[\]\\]/g, "\\$&")).join("[^/]*") + "$");
      return (rel) => re.test(rel);
    }
    return (rel) => rel === entry || rel.startsWith(entry.replace(/\/$/, "") + "/");
  });
  return (rel) => rules.some((r) => r(rel));
}

function collect(dir, base, keep, out = []) {
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    const rel = base ? base + "/" + name : name;
    if (statSync(abs).isDirectory()) collect(abs, rel, keep, out);
    else if (keep(rel)) out.push(rel);
  }
  return out;
}

/** npm 10 及以前 `pack --json` 返回数组；npm 12 起改成「以包名为键的对象」。两种都认，且容忍前后杂质输出。 */
function parsePackJson(out) {
  let parsed;
  try {
    parsed = JSON.parse(out);
  } catch {
    const arrStart = out.indexOf("[");
    const arrEnd = out.lastIndexOf("]");
    const objStart = out.indexOf("{");
    const objEnd = out.lastIndexOf("}");
    let slice = null;
    if (arrStart !== -1 && arrEnd > arrStart && (objStart === -1 || arrStart < objStart)) {
      slice = out.slice(arrStart, arrEnd + 1);
    } else if (objStart !== -1 && objEnd > objStart) {
      slice = out.slice(objStart, objEnd + 1);
    }
    if (!slice) {
      throw new Error("npm pack 输出无法解析：" + out.slice(0, 400));
    }
    try {
      parsed = JSON.parse(slice);
    } catch {
      throw new Error("npm pack JSON 片段无法解析：" + slice.slice(0, 400));
    }
  }
  const entry = Array.isArray(parsed)
    ? parsed[0]
    : (parsed && typeof parsed === "object" ? Object.values(parsed)[0] : null);
  if (!entry || typeof entry.filename !== "string" || !entry.filename) {
    throw new Error("npm pack JSON 缺少有效的 filename：" + out.slice(0, 400));
  }
  return entry;
}

function tar(pkgDir, outFile) {
  mkdirSync(path.dirname(outFile), { recursive: true });
  rmSync(outFile, { force: true });
  const out = execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["pack", "--json"], {
    cwd: pkgDir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    shell: process.platform === "win32",
  });
  const info = parsePackJson(out);
  renameSync(path.join(pkgDir, info.filename), outFile);
  return { bytes: statSync(outFile).size, sha256: sha256(readFileSync(outFile)), files: info.entryCount };
}

if (process.argv.includes("--list")) {
  console.log("宿主 " + hostList.length + " 版：" + hostList.join(", "));
  console.log("出包 → releases/v" + VERSION + "/armor2-" + VERSION + "-multi.tgz");
  process.exit(0);
}

if (!hostList.length) {
  console.error("matrix/hosts.json 里没有宿主版本");
  process.exit(1);
}

const keep = matcher(PKG.files);
const shared = collect(BUNDLE, "", keep).sort();
const stageRoot = path.join(PUBLIC, "_build", "multi");
rmSync(stageRoot, { recursive: true, force: true });
const pkgDir = path.join(stageRoot, "package");
mkdirSync(pkgDir, { recursive: true });
for (const rel of shared) {
  const dest = path.join(pkgDir, rel);
  mkdirSync(path.dirname(dest), { recursive: true });
  cpSync(path.join(BUNDLE, rel), dest);
}

// variants：每版只写差异，不复制第二份文件（包体只多几 KB）。
// 生成逻辑在 tools/variants.mjs —— 安装器出包走同一份实现，两处各写一遍
// 正是「包内 engines 只 3 条、变体却 10 份」的成因。
writeVariants(pkgDir, hostList);

// 单包对外只能声明「这些宿主都支持」：engines.dsh 覆盖全部变体、tested 同步、
// files 带上 variants/。装载器在插件加载前就用 engines 判兼容，变体只在安装期合并。
const pkg = JSON.parse(readFileSync(path.join(BUNDLE, "package.json"), "utf8"));
applyVariantsToManifest(pkg, hostList);
writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify(pkg, null, 2) + "\n", "utf8");

const info = tar(pkgDir, OUT);
console.log(
  "多版本包 " + path.relative(PUBLIC, OUT).replace(/\\/g, "/") + "  " + info.bytes + " B  " + info.sha256.slice(0, 16) + "…",
);
console.log("  共用文件 " + shared.length + " 个 · 变体声明 " + hostList.length + " 份（" + hostList.join(" / ") + "）");
