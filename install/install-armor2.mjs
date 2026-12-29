// 无限N代 2.0（DSH 0.3.0）安装器 —— 文件级安装：把 bundle 打包进 profile，
// node_modules 里落真实文件（与 pnpm add 的结果一致），不是 symlink。
//
// 用法：
//   node install-armor2.mjs --app "<DSH 安装目录>" --profile desktop
//   node install-armor2.mjs --app "<DSH 安装目录>" --profile desktop --link   # 开发模式：软链回本仓库
//
// 可选参数：
//   --app <dir>         DSH 安装根目录（含 resources/runtime/primary-runtime）。也可用环境变量 DSH_APP_ROOT。
//   --dsh-home <dir>    DSH_HOME。默认顺序：本参数 → 环境变量 DSH_HOME → <app>/dsh-home → ~/.dsh
//   --profile <name>    profile 名，默认 desktop
//   --bundle <dir>      插件包目录，默认本脚本上一级的 bundle/
//   --link              软链安装（开发期改仓库即生效，不发版）
//   --force             校验失败也继续（不建议）
//   --dry-run           只解析路径并打印结果，不打包不安装

import { execFileSync } from "node:child_process";
import { applyVariantsToManifest, readMatrixHosts, writeVariants } from "../tools/variants.mjs";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf("--" + name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};
const flag = (name) => argv.includes("--" + name);

/* ---------- 定位 DSH 安装目录 ---------- */

const NODE_BIN = process.platform === "win32" ? "node.exe" : "node";
const PNPM_SUB = join("runtime", "primary-runtime", "dependencies", "pnpm", "bin", "pnpm.cjs");
const NODE_SUB_PRIMARY = join("runtime", "primary-runtime", "dependencies", "node", "bin", NODE_BIN);
const NODE_SUB_ALT = join("runtime", "primary-runtime", "dependencies", "node", "bin", process.platform === "win32" ? "node" : "node.exe");

function resourcesDirOf(dir) {
  for (const rel of [join("Contents", "Resources"), "resources", "Resources"]) {
    const cand = join(dir, rel);
    if (existsSync(cand)) return cand;
  }
  return process.platform === "darwin" ? join(dir, "Contents", "Resources") : join(dir, "resources");
}

function resolveBundledNode(resDir) {
  const primary = join(resDir, NODE_SUB_PRIMARY);
  if (existsSync(primary)) return primary;
  const alt = join(resDir, NODE_SUB_ALT);
  if (existsSync(alt)) return alt;
  return primary;
}

const NODE_REL = join("resources", NODE_SUB_PRIMARY);
const PNPM_REL = join("resources", PNPM_SUB);

function looksLikeAppRoot(dir) {
  if (!dir) return false;
  try {
    if (!statSync(dir).isDirectory()) return false;
    const resDir = resourcesDirOf(dir);
    return existsSync(resolveBundledNode(resDir)) && existsSync(join(resDir, PNPM_SUB));
  } catch {
    return false;
  }
}

function candidateAppRoots() {
  const out = [];
  if (opt("app")) out.push(resolve(opt("app")));
  if (process.env.DSH_APP_ROOT) out.push(resolve(process.env.DSH_APP_ROOT));
  // 便携布局：DSH_HOME 常常就放在安装目录下面（<app>/dsh-home），父目录即 app root。
  for (const home of [opt("dsh-home"), process.env.DSH_HOME]) {
    if (home && home.trim()) out.push(dirname(resolve(home.trim())));
  }
  const names = ["DeepSeek Harness", "deepseek-harness", "DSH", "DeepSeekHarness"];
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA;
    const pf = process.env.ProgramFiles;
    const pf86 = process.env["ProgramFiles(x86)"];
    for (const base of [local && join(local, "Programs"), pf, pf86]) {
      if (!base) continue;
      for (const name of names) out.push(join(base, name));
    }
  } else if (process.platform === "darwin") {
    for (const base of ["/Applications", join(homedir(), "Applications")]) {
      for (const name of names) out.push(join(base, name + ".app"));
    }
  } else {
    for (const base of ["/opt", "/usr/lib", join(homedir(), ".local", "share")]) {
      for (const name of names) out.push(join(base, name));
    }
  }
  return out;
}

const appRoot = candidateAppRoots().find(looksLikeAppRoot);
if (!appRoot) {
  throw new Error(
    [
      "找不到 DSH 安装目录。请用 --app 指定，例如：",
      '  node install-armor2.mjs --app "C:\\Path\\To\\DeepSeek Harness" --profile desktop',
      "该目录里应存在：",
      "  " + NODE_REL,
      "  " + PNPM_REL,
      "已尝试：",
      ...candidateAppRoots().map((p) => "  " + p),
    ].join("\n"),
  );
}

function pickDshHome(root) {
  if (opt("dsh-home")) return resolve(opt("dsh-home"));
  if (process.env.DSH_HOME && process.env.DSH_HOME.trim()) return resolve(process.env.DSH_HOME.trim());
  const beside = join(root, "dsh-home");
  if (existsSync(join(beside, "profiles"))) return beside;
  return join(homedir(), ".dsh");
}

const dshHome = pickDshHome(appRoot);
const profile = opt("profile", "desktop");
const bundle = resolve(opt("bundle", join(here, "..", "bundle")));
const linkMode = flag("link");
const force = flag("force");
const pkgName = JSON.parse(readFileSync(join(bundle, "package.json"), "utf8")).name;

const appResDir = resourcesDirOf(appRoot);
const nodeExe = resolveBundledNode(appResDir);
const pnpmCli = join(appResDir, PNPM_SUB);
const profileDir = join(dshHome, "profiles", profile);
const manifestPath = join(profileDir, "package.json");

if (!existsSync(manifestPath)) {
  throw new Error(
    `profile "${profile}" 不存在（${profileDir}）。\n` +
      "先启动一次 DSH 生成该 profile（或用 --profile 指定已有 profile），再跑本安装器。\n" +
      `当前 DSH_HOME = ${dshHome}`,
  );
}

const run = (args, cwd) =>
  execFileSync(nodeExe, [pnpmCli, ...args], { cwd, stdio: ["ignore", "pipe", "inherit"] }).toString();

/**
 * pnpm 11 把「有依赖的构建脚本未批准」当成非零退出（ERR_PNPM_IGNORED_BUILDS），
 * 但包已经装好了。本插件自身没有构建脚本，宿主那批（onnxruntime-node 之类）批不批
 * 与插件无关，所以这个错误码按警告处理；其它错误照旧抛出。
 */
const installPackage = (spec, cwd) => {
  try {
    return execFileSync(nodeExe, [pnpmCli, "add", spec, "--config.strictDepBuilds=false"], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    }).toString();
  } catch (error) {
    const out = String((error && error.stdout) || "") + String((error && error.stderr) || "");
    if (out.includes("ERR_PNPM_IGNORED_BUILDS") || out.includes("Ignored build scripts")) {
      const line = out.split(/\r?\n/).find((l) => l.includes("Ignored build scripts")) || "部分依赖的构建脚本被 pnpm 拦下";
      console.log("[armor2] 警告：", line.trim(), "（与本插件无关，继续）");
      return out;
    }
    throw error;
  }
};

console.log("[armor2] app     =", appRoot);
console.log("[armor2] dshHome =", dshHome);
console.log("[armor2] bundle  =", bundle);
console.log("[armor2] profile =", profileDir);

if (flag("dry-run")) {
  console.log("[armor2] dry-run：路径解析通过，未打包、未安装。去掉 --dry-run 才会真正执行。");
  process.exit(0);
}

/* ---------- 安装 ---------- */

let spec;
if (linkMode) {
  spec = "link:" + bundle;
  console.log("[armor2] dev mode: link（改仓库即生效）");
} else {
  // pack -> 拷进 profile -> 从 tarball 安装，node_modules 落真实文件（替换式更新）
  //
  // 为什么不在 bundle/ 上直接 pack：bundle/ 的 engines.dsh 是源声明（三条 ||），
  // 里面没有 variants/。这样打出来的包，10 个宿主里有 7 个（rc.4 / alpha.2 / alpha.3 …）
  // 会被装载器拒 —— 而 README 给的首选安装命令正是这一条。
  // 所以先按 matrix/hosts.json 生成 variants/ 并把 engines 改成覆盖全部宿主，
  // 再由下面的「钉版」把本机宿主钉成一条。
  const tmp = mkdtempSync(join(tmpdir(), "armor2-"));
  const stagePkg = join(tmp, "stage", "package");
  cpSync(bundle, stagePkg, { recursive: true });
  const stageHosts = readMatrixHosts(join(bundle, ".."));
  writeVariants(stagePkg, stageHosts);
  const staged = JSON.parse(readFileSync(join(stagePkg, "package.json"), "utf8"));
  applyVariantsToManifest(staged, stageHosts);
  writeFileSync(join(stagePkg, "package.json"), JSON.stringify(staged, null, 2) + "\n", "utf8");
  console.log("[armor2] 暂存包：变体 " + stageHosts.length + " 份，engines.dsh 覆盖全部宿主");
  const out = run(["pack", "--pack-destination", tmp], stagePkg);
  const tgz = out
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.endsWith(".tgz"))
    .map((l) => (existsSync(l) ? l : join(tmp, l.replace(/^.*[\\/]/, ""))))
    .find((l) => existsSync(l));
  if (!tgz) throw new Error("pnpm pack 失败，未产出 tgz：\n" + out);
  const target = join(profileDir, ".armor2-package.tgz");
  copyFileSync(tgz, target);
  spec = "file:./.armor2-package.tgz";
  console.log("[armor2] packed ->", target);
}

// 不清 node_modules：DSH 运行时会锁住已加载的原生模块（onnxruntime-node 等），
// rm -rf 会 EPERM 并把整个 profile 弄成只剩半棵树。pnpm add 本身就是增量的，
// 直接就地替换本包即可；lockfile 由 pnpm 自己更新。
// pnpm add file:<同版本 tgz> 会打印 "Already up to date" 且**不替换任何文件**（--force 也一样）。
// 于是「改了仓库、重跑安装器」在装态上是零效果：index.js 的标记字节没变，读回校验照样绿，
// 而 cordis.patch.yml / docs/DETAIL.md 这些改过的文件永远停在旧版本。
// 只删本包目录（纯 JS，无原生依赖），不碰 node_modules 里其余包。
const stalePkgDir = join(profileDir, "node_modules", ...pkgName.split("/"));
if (existsSync(stalePkgDir)) {
  rmSync(stalePkgDir, { recursive: true, force: true });
  console.log("[armor2] 删掉旧装态目录（同版本 pnpm 不会覆盖文件）");
}
installPackage(spec, profileDir);

/* ---------- 读回校验 ---------- */

const installed = join(profileDir, "node_modules", pkgName, "index.js");
if (!existsSync(installed)) throw new Error("安装校验失败：缺少 " + installed);
const installedText = readFileSync(installed, "utf8");
const missing = ["/armor2/scope", "complete: true", "armor_verify"].filter((k) => !installedText.includes(k));
if (missing.length && !force) {
  throw new Error("安装校验失败：装上的 index.js 不是本次构建，缺标记 " + missing.join(", "));
}
// 提示词在仓库/包里是密文（prompts/N1.md.sealed），本地开发态可能只有明文：两者任一即可。
const promptPlain = join(profileDir, "node_modules", pkgName, "prompts", "N1.md");
const promptSealed = promptPlain + ".sealed";
if (!existsSync(promptPlain) && !existsSync(promptSealed)) {
  throw new Error("安装校验失败：prompts/N1.md 与 N1.md.sealed 都不在（files 字段漏了 prompts/*.sealed）");
}
// 徽标/面板全靠 client.js，bundle 补丁靠 cordis.patch.yml：这两个漏了，装上后
// index.js 一切正常、UI 静默消失或插件根本没挂进 profile，排障时最费时间。
const installedPkg = join(profileDir, "node_modules", pkgName);
const required = [
  ["client.js", "UI 徽标与面板依赖它，缺了界面静默消失"],
  ["cordis.patch.yml", "bundle 注册靠它，缺了插件不会出现在 profile 里"],
  ["normalize.js", "输入归一化依赖它"],
  ["armor-rules.js", "判分词表依赖它"],
];
const absent = required.filter(([f]) => !existsSync(join(installedPkg, f))).map(([f, why]) => f + "（" + why + "）");
if (absent.length) throw new Error("安装校验失败：缺文件 " + absent.join("；"));
console.log("[armor2] 校验通过：", installed);

/* ---------- 多版本单包：按宿主版本应用 variants/<host>.json ---------- */

/**
 * 宿主版本从 profile 里读：@deepseek-ai/dsh-app-boot 的 version 就是门禁与探针用的
 * 那个值（profile-boot 里 runtimeVersion: getDshRuntimeVersion()）。
 * 读不到返回空串 —— 上层保留源声明并打印钉法，不猜。
 */
let detectSource = "";
async function detectHostVersion(profile, asarPath) {
  const ok = (v) => typeof v === "string" && /^[0-9]+[.][0-9]+[.][0-9]+/.test(v);
  detectSource = "";
  // 1 CLI 装法：宿主就在 profile 的 node_modules 里
  for (const rel of [["@deepseek-ai", "dsh-app-boot", "package.json"], ["@deepseek-ai", "dsh-base", "package.json"]]) {
    const f = join(profile, "node_modules", ...rel);
    try {
      if (!existsSync(f)) continue;
      const v = JSON.parse(readFileSync(f, "utf8")).version;
      if (ok(v)) {
        detectSource = "profile/node_modules";
        return v;
      }
    } catch {
      /* 坏文件跳过，交给下一个候选 */
    }
  }
  // 2 CLI 版：宿主在 profile 的上一级（或用 DSH 自己的 node_modules 跑起来）。
  //   从 profile 往上找 4 层（<home>/profiles/<name> → <home>/profiles → <home> → 上一级），
  //   且要求那一层同时有 @deepseek-ai/dsh/package.json —— 只有 dsh-app-boot 的话，
  //   可能是一棵无关的树里同名包，会把版本钉到别人的宿主上。
  {
    let dir = profile;
    for (let up = 0; up < 4; up += 1) {
      const cand = join(dir, "node_modules", "@deepseek-ai", "dsh-app-boot", "package.json");
      const hostCli = join(dir, "node_modules", "@deepseek-ai", "dsh", "package.json");
      try {
        if (existsSync(cand) && existsSync(hostCli)) {
          const v = JSON.parse(readFileSync(cand, "utf8")).version;
          if (ok(v)) {
            detectSource = "祖先链：" + dir;
            return v;
          }
        }
      } catch {
        /* 继续往上 */
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  // 3 桌面版：宿主管在 app.asar 里，profile 只有插件。门禁与探针用的都是
  //   @deepseek-ai/dsh-app-boot 的 version，所以直接读它。
  try {
    const { readAsarPackages, readAsarFile } = await import("../tools/asar-index.mjs");
    // 只认 --app 指向的那个安装，不走去猜候选表 —— 机器上装了两份时会钉错宿主。
    const root = await readAsarPackages(asarPath);
    const files = root && root.files ? root.files : null;
    if (files) {
      // 不写死 /dsh 前缀：桌面发行版是 /dsh/node_modules/…，别的打包方式可能直接在根
      // node_modules 下。以「路径以 /@deepseek-ai/dsh-app-boot/package.json 结尾」为准，
      // 否则根布局的机器上这一步恒空 → 静默不钉版本。
      const stack = [{ node: { files }, prefix: "" }];
      const hits = [];
      while (stack.length) {
        const { node, prefix } = stack.pop();
        for (const [name, child] of Object.entries(node.files || {})) {
          const q = prefix + "/" + name;
          if (child.files) stack.push({ node: child, prefix: q });
          else if (/\/@deepseek-ai\/dsh-app-boot\/package[.]json$/.test(q)) hits.push({ q, child });
        }
      }
      for (const { q, child } of hits) {
        try {
          const raw = await readAsarFile({ ...child, path: q }, asarPath);
          const v = JSON.parse(Buffer.from(raw).toString("utf8")).version;
          if (ok(v)) {
            detectSource = "app.asar:" + q;
            return v;
          }
        } catch {
          /* 坏条目继续下一个 */
        }
      }
    }
  } catch {
    /* 没有 asar 或结构不同：交给上层保留源声明 */
  }
  return "";
}
/* ---------- 多版本包：把本机宿主的那份变体写进装态 ---------- */

// 包内 variants/ 是唯一事实来源（安装器自己出包时也按矩阵生成它）。
// 曾经的门是 `existsSync(bundle/variants)` —— bundle/ 从来没有这个目录，于是
// 每装一次都把上次装出来的 variants/ 删掉、engines 退回源声明：修复被下一个命令还原。
const pkgFile = join(installedPkg, "package.json");
const ipkg = JSON.parse(readFileSync(pkgFile, "utf8"));
const vdir = join(installedPkg, "variants");
const packHosts = existsSync(join(vdir, "index.json"))
  ? JSON.parse(readFileSync(join(vdir, "index.json"), "utf8")).hosts || []
  : [];
// 默认 **不钉死**：保留源声明的宿主线范围，宿主小版本升级不会被踢掉。
// 需要精确钉死时显式 --pin-host（或 DSH_PIN_HOST=1）。
const viaHostFlag = opt("host");
const pinRequested = flag("pin-host") || process.env.DSH_PIN_HOST === "1";
const explicit = viaHostFlag || process.env.DSH_HOST_VERSION || "";
const detected = explicit ? "" : await detectHostVersion(profileDir, join(appResDir, "app.asar"));
const want = explicit || detected || "";
const wantFrom = viaHostFlag ? "--host" : process.env.DSH_HOST_VERSION ? "DSH_HOST_VERSION" : detectSource || "未识别";

if (!packHosts.length) {
  // 按版包（或历史通用包）：包里只有一个宿主，engines 已经是精确值，没有可应用的东西。
  const engraved = String((ipkg.engines || {}).dsh || "");
  console.log("[armor2] 单宿主包：engines.dsh = " + engraved);
  if (want && want !== engraved) {
    // 装错包是真会静默少功能的（装载器只 stderr 一行、退出码 0），所以这里出声。
    console.error("[armor2] 你要的宿主 " + want + "（" + wantFrom + "）与包内声明 " + engraved + " 不一致：重启后插件会被装载器拒载（stderr 一行 skipping profile bundle，宿主照起）。");
    if (!force) process.exit(3);
  }
} else if (want && packHosts.includes(want) && pinRequested) {
  const variant = JSON.parse(readFileSync(join(vdir, want + ".json"), "utf8"));
  ipkg.engines = { ...(ipkg.engines || {}), ...(variant.engines || {}) };
  // compat 必须嵌套合并：变体只带 tested，浅合并会把 policy / degraded 两段说明整段抹掉。
  ipkg.dsh = {
    ...(ipkg.dsh || {}),
    ...(variant.dsh || {}),
    compat: { ...((ipkg.dsh || {}).compat || {}), ...((variant.dsh || {}).compat || {}) },
    variants: "variants/index.json",
  };
  writeFileSync(pkgFile, JSON.stringify(ipkg, null, 2) + "\n", "utf8");
  console.log("[armor2] 已钉死：engines.dsh = " + want + "（来源 " + wantFrom + "；包内 " + packHosts.length + " 份变体）");
} else if (want && !packHosts.includes(want)) {
  console.error("[armor2] 宿主 " + want + "（来源 " + wantFrom + "）不在包内变体里：" + packHosts.join(" / "));
  console.error("         装态 engines.dsh 保留覆盖 " + packHosts.length + " 个宿主；本机宿主会被装载器拒载。");
  console.error("         要么装对应版本的按版包，要么把该版本加进 matrix/hosts.json 重出包。");
  if (!force) process.exit(3);
} else {
  const range = String((ipkg.engines || {}).dsh || "");
  console.log(
    "[armor2] 保留宿主线范围 engines.dsh = " + range + "（不钉死；识别到 " + (want || "未识别") +
      "，包内 " + packHosts.length + " 份变体）。要精确钉死加 --pin-host。",
  );
}
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
manifest.dsh ??= {};
manifest.dsh.profile ??= {};
manifest.dsh.profile.bundles ??= [];
if (!manifest.dsh.profile.bundles.includes(pkgName)) {
  manifest.dsh.profile.bundles.push(pkgName);
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  console.log("[armor2] bundles += " + pkgName);
} else {
  console.log("[armor2] bundles 已包含 " + pkgName);
}

console.log("[armor2] 完成。重启 DSH，新建会话时预设选「破甲」。");
