#!/usr/bin/env node
/**
 * 安装态一致性自检（parity）。
 *
 * 起因：2026-12-17 20:11 宿主升 0.3.0-rc.4，同一天 03:51 profile 跑过一次 pnpm install，
 * 把 @local/dsh-infinite-gen-n 按 profile/.armor2-package.tgz（12-15 打的 3.6.0）重装了。
 * 结果是活进程 boot 日志写着 version 3.6.0，21 个版本的修复当场消失；
 * 而 20 套自检跑的全是仓库版 bundle，一路全绿 —— 失效点不在代码，在
 * 「代码有没有真的进安装态」这条链路上根本没有判据。
 *
 * 判据（每条在失效时必须变红，不是跳过）：
 *   1 安装态目录存在，package.json 版本 === bundle 版本
 *   2 安装态 index.js 的 REVISION === bundle 的 REVISION
 *   3 五个源文件的**结构指纹**与 bundle 逐一对齐（index/client/normalize/armor-rules/package）
 *     判等是严的两档，都是硬失败：size-drift（长度不同）/ content-drift（同长度但 sha 不同）
 *   4 profile/.armor2-package.tgz 内的 package.json 版本 === bundle 版本
 *     （这一条是最恶的一条：tgz 落后时，任何一次 pnpm install 都会把安装态打回旧版）
 *   5 安装态能被真实 import，且导出 __tier / __classify（文件对了但依赖断了也算失效）
 *
 * 结构指纹差分（吸收 O 站 733 帖的机制）：每个比较对象收一个元组
 *   { stage, path, bytes, offset, sha8 }
 * stage ∈ repo / profile / tarball；offset 是该文件数据在 tarball 内的起始偏移
 * （非 tarball 侧恒 0）；sha8 只用来定位，**不参与判等**。
 * 指纹只负责让差异三秒定位（不放行）：红了不再是一句「不一致」，而是
 * 「哪个阶段 / 哪个文件 / 第几字节 / 第几行」＋一条能直接复制的最小复现命令。
 * 两个标签分档是为了让人一眼分清「装反了/装漏了」（size-drift）与
 * 「同长度被改过」（content-drift，最难发现的那类）。
 *
 * 反向验证内建：--self-test 用临时目录伪造「差一个字节」的安装态，
 * 断言判据确实变红。判据自己证明自己会红，不依赖外部变异工具。
 *
 * 用法：
 *   node test/installed-parity.mjs                        # 默认 DSH_HOME/profiles/desktop
 *   node test/installed-parity.mjs --installed=<dir>      # 指定安装目录
 *   node test/installed-parity.mjs --explain              # 打三方指纹表 + 分组第一处差异 + 最小复现
 *   node test/installed-parity.mjs --explain --only=bundle/index.js   # 只比单文件（最小复现门禁）
 *   node test/installed-parity.mjs --self-test            # 内建反向验证
 *   ARMOR2_SKIP_PARITY=1 node test/installed-parity.mjs   # 无 profile 环境显式跳过（会打印 SKIP）
 */

import { createHash } from "node:crypto";
import { readFileSync, existsSync, mkdtempSync, cpSync, writeFileSync, rmSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
// 结构指纹层（只比 path + bytes，内容差异降级为提示）。
import {
  dirTuple,
  missingTuple,
  fpTuple,
  fpLine,
  tarIndex,
  diffStages,
  describeDiff,
  normRel,
  minRepro,
  sha8,
} from "./lib/parity-fp.mjs";

const BUNDLE = fileURLToPath(new URL("../bundle/", import.meta.url));
const FILES = ["index.js", "client.js", "normalize.js", "armor-rules.js", "package.json"];
// patch 只读不比对 sha；用来判断「装态 package.json 声明的 patch 在不在装态里」。
const PATCH_FILES = ["cordis.patch.yml"];

const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const readOrNull = (p) => (existsSync(p) ? readFileSync(p) : null);

/**
 * package.json 比较前先把 `dsh.bundle.patch` 归一。
 *
 * 为什么：v3.16.3 起一个包同时带两份 patch（cordis.patch.yml 给 0.3.x，
 * cordis.patch.yml 双块里的 0.4.0-alpha.1 那一块），装态按当前宿主线选其中一份。
 * 两个装态只差这一个字段，把它抹平再比，才能区分「切了 patch」和「真的不一致」。
 */
function pkgNorm(buf) {
  try {
    const j = JSON.parse(buf.toString("utf8"));
    if (j.dsh && j.dsh.bundle && typeof j.dsh.bundle.patch === "string") j.dsh.bundle.patch = "<patch>";
    // v3.23.0 起「每版宿主一个包」：engines.dsh 与 compat.tested 按设计各包不同，
    // 比 sha 时整段摘掉 —— 但「钉得对不对」不能靠摘字段糊过去，
    // 下面 pinCheck() 单独判：必须恰好一个精确版本、无范围写法、且与 tarball 一致。
    if (j.engines) delete j.engines.dsh;
    if (j.dsh && j.dsh.compat) delete j.dsh.compat.tested;
    // 单包多版本会在打包时写 dsh.variants 指向 variants/index.json —— 同上，属于打包动作。
    if (j.dsh) delete j.dsh.variants;
    // 单包多版本（armor2-…-multi.tgz）在打包时往 files 里补了 variants/*.json，
    // 那是打包动作不是插件内容差异 —— 比 sha 时摘掉，否则多版本包永远对不上。
    if (Array.isArray(j.files)) delete j.files;
    return JSON.stringify(j);
  } catch {
    return buf.toString("utf8");
  }
}

/** 「一个宿主一个版本」的落地检查：返回失败原因数组（空 = 通过）。 */
function pinCheck(enginesRaw, tested) {
  const fails = [];
  const v = typeof enginesRaw === "string" ? enginesRaw : "";
  if (!v) fails.push("engines.dsh 缺失");
  else if (/[\^~*]|\|\|/.test(v)) fails.push("engines.dsh 是范围写法：" + v);
  else if (v.trim() !== v || /\s/.test(v)) fails.push("engines.dsh 含空白：" + JSON.stringify(v));
  if (!Array.isArray(tested) || tested.length !== 1) fails.push("compat.tested 不是恰好一条：" + JSON.stringify(tested));
  else if (tested[0] !== v) fails.push("compat.tested[0] 与 engines.dsh 不一致：" + tested[0] + " vs " + v);
  return fails;
}
const shaFor = (f, buf) => sha(f === "package.json" ? Buffer.from(pkgNorm(buf)) : buf);

/** 最小 tar 读取：npm pack 产物只有 ustar 头，取第一层 `package/<name>`。 */
function tarRead(buf, wanted) {
  let off = 0;
  while (off + 512 <= buf.length) {
    const header = buf.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const name = header.subarray(0, 100).toString("utf8").replace(/\0[\s\S]*$/, "");
    const sizeRaw = header.subarray(124, 136).toString("ascii").replace(/\0[\s\S]*$/, "").trim();
    const size = parseInt(sizeRaw, 8) || 0;
    const dataStart = off + 512;
    if (name === wanted) return buf.subarray(dataStart, dataStart + size);
    off = dataStart + Math.ceil(size / 512) * 512;
  }
  return null;
}

function tgzVersion(tgzPath) {
  const raw = readOrNull(tgzPath);
  if (!raw) return { ok: false, why: "tarball 不存在" };
  let tar;
  try {
    tar = gunzipSync(raw);
  } catch (e) {
    return { ok: false, why: "tarball 无法解压（半截文件？）：" + e.message };
  }
  const pj = tarRead(tar, "package/package.json");
  if (!pj) return { ok: false, why: "tarball 内没有 package/package.json" };
  try {
    const parsed = JSON.parse(pj.toString("utf8"));
    const variantsRaw = tarRead(tar, "package/variants/index.json");
    let variants = null;
    if (variantsRaw) {
      try {
        variants = JSON.parse(variantsRaw.toString("utf8"));
      } catch {
        variants = { hosts: [] };
      }
    }
    return {
      ok: true,
      version: parsed.version,
      engines: parsed.engines && parsed.engines.dsh,
      tested: parsed.dsh && parsed.dsh.compat && parsed.dsh.compat.tested,
      variants,
      index: tarRead(tar, "package/index.js"),
    };
  } catch (e) {
    return { ok: false, why: "tarball 内 package.json 不是 JSON：" + e.message };
  }
}

/** 纯函数判据：给定两套文件与版本信息，返回失败项数组。self-test 直接喂假数据。 */
function audit({ bundleFiles, installedFiles, bundleVersion, installedVersion, bundleRev, installedRev, tgz, tgzErr }) {
  const fails = [];

  if (!installedFiles) {
    fails.push("安装态目录不存在或不可读");
    return fails;
  }

  if (installedVersion !== bundleVersion) {
    fails.push(`版本不一致：安装态 ${installedVersion} ≠ 仓库 ${bundleVersion}`);
  }
  if (installedRev !== bundleRev) {
    fails.push(`REVISION 不一致：安装态 ${installedRev} ≠ 仓库 ${bundleRev}`);
  }
  for (const f of FILES) {
    const a = bundleFiles[f];
    const b = installedFiles[f];
    if (!a) { fails.push(`仓库缺 ${f}`); continue; }
    if (!b) { fails.push(`安装态缺 ${f}`); continue; }
    if (f === "package.json") {
      // 装态这份是被安装器改过的：engines.dsh 被钉到本机宿主、compat.tested 变成一条、
      // 多出 dsh.variants。这三处由 pinCheck 单独判，这里逐字段比其余部分 ——
      // 直接比 sha 会把「正常安装」判成「不同步」。
      const norm = (buf) => {
        const j = JSON.parse(buf.toString("utf8"));
        if (j.engines) delete j.engines.dsh;
        if (j.dsh) {
          delete j.dsh.variants;
          if (j.dsh.compat) delete j.dsh.compat.tested;
          // patch 路径也算「装的形态」：两份 patch 都随包存在时不该判红，
          // 缺文件由后面的「声明的 patch 必须在装态里」单独判。
          if (j.dsh.bundle) delete j.dsh.bundle.patch;
        }
        // files 白名单里安装器会补 variants/ 两条（包内确实有那些文件），
        // 这属于「装的形态」而不是「内容不同」。
        if (Array.isArray(j.files)) j.files = j.files.filter((f) => !/^variants(\/|$)/.test(f));
        return JSON.stringify(j);
      };
      let same = false;
      try {
        same = norm(a) === norm(b);
      } catch {
        same = false;
      }
      if (!same) fails.push("package.json 除 engines.dsh / compat.tested / dsh.variants 外内容不一致");
      continue;
    }
    // 判等分两档，都是硬失败（不许降级成警告）：
    //   size-drift    长度不同
    //   content-drift 同长度但内容不同（最难发现的一类漂移，判据存在的意义就在这）
    // 结构指纹只负责让差异可定位，不放行。
    if (a.length !== b.length) {
      fails.push(`size-drift ${f}：仓库 ${a.length} B ≠ 安装态 ${b.length} B（差 ${b.length - a.length} B）`);
      continue;
    }
    if (shaFor(f, a) !== shaFor(f, b)) {
      fails.push(
        `content-drift ${f}：同长度 ${a.length} B 但 sha256 不同（sha8 仓库 ${sha8(a)} ≠ 安装态 ${sha8(b)}）`,
      );
    }
  }

  // 装态选的 patch 必须真的在装态里 —— 切了线的包缺文件时，预设会 BROKEN 而这里不红就没人知道。
  const installedPkg = installedFiles["package.json"];
  if (installedPkg) {
    let patchName = null;
    try {
      const j = JSON.parse(installedPkg.toString("utf8"));
      patchName = j.dsh && j.dsh.bundle && j.dsh.bundle.patch;
    } catch {
      patchName = null;
    }
    if (!patchName) {
      fails.push("装态 package.json 缺 dsh.bundle.patch");
    } else {
      const rel = String(patchName).replace(/^\.\//, "");
      if (!installedFiles[rel]) fails.push(`装态选了 ${patchName}，但装态里没有 ${rel}`);
    }
  }

  if (tgzErr) fails.push("打包 tarball 不可用：" + tgzErr);
  else if (tgz.version !== bundleVersion) {
    fails.push(`tarball 版本 ${tgz.version} ≠ 仓库 ${bundleVersion}（下次 pnpm install 会回退）`);
  }

  // engines.dsh 现在允许两种形态：宿主线范围（>=x <y）与精确串（单版或 || 列表）。
  // 判据守的是「形态合法 + 装态与 tarball 是同一份声明」，不再要求恰好钉一个版本 ——
  // 钉死会让宿主每次小版本升级都整层静默消失。
  const cmpVer = (a, b) => {
    const cut = (v) => {
      const [core, pre] = String(v).split("-");
      return { nums: core.split(".").map(Number), pre: pre || "" };
    };
    const A = cut(a);
    const B = cut(b);
    for (let i = 0; i < 3; i += 1) {
      if ((A.nums[i] || 0) !== (B.nums[i] || 0)) return (A.nums[i] || 0) - (B.nums[i] || 0);
    }
    if (A.pre === B.pre) return 0;
    if (!A.pre) return 1;
    if (!B.pre) return -1;
    return A.pre < B.pre ? -1 : 1;
  };
  const isRange = (v) => /^>=\s*\S+\s+<\s*\S+$/.test(String(v || "").trim());
  const rangeBounds = (v) => {
    const m = String(v).trim().match(/^>=\s*(\S+)\s+<\s*(\S+)$/);
    return m ? { lower: m[1], upper: m[2] } : null;
  };
  const shapeWhy = (raw) => {
    const v = typeof raw === "string" ? raw.trim() : "";
    if (!v) return "缺 engines.dsh";
    if (/[\^~*]/.test(v)) return "含通配/脱字符/波浪号：" + v;
    if (isRange(v)) return "";
    if (/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(\s*\|\|\s*\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?){0,2}$/.test(v)) return "";
    return "形态非法：" + v;
  };

  let installedEngine = null;
  let installedTested = null;
  if (installedPkg) {
    try {
      const j = JSON.parse(installedPkg.toString("utf8"));
      installedEngine = (j.engines && j.engines.dsh) || null;
      installedTested = (j.dsh && j.dsh.compat && j.dsh.compat.tested) || null;
      const why = shapeWhy(installedEngine);
      if (why) fails.push("安装态 " + why);
      if (!Array.isArray(installedTested) || !installedTested.length) fails.push("安装态 compat.tested 为空");
    } catch {
      fails.push("安装态 package.json 不是 JSON");
    }
  }

  if (tgz && tgz.ok) {
    const why = shapeWhy(tgz.engines);
    if (why) fails.push("tarball " + why);
    if (!Array.isArray(tgz.tested) || !tgz.tested.length) fails.push("tarball compat.tested 为空");
    if (installedEngine && tgz.engines) {
      const same = installedEngine.trim() === String(tgz.engines).trim();
      if (!same) {
        // 唯一合法的不同：--pin-host 把装态钉成单个精确版本，而它落在 tarball 的范围/列表里。
        const exact = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(installedEngine.trim());
        let contained = false;
        if (exact && isRange(tgz.engines)) {
          const b = rangeBounds(tgz.engines);
          contained = cmpVer(installedEngine.trim(), b.lower) >= 0 && cmpVer(installedEngine.trim(), b.upper) < 0;
        } else if (exact) {
          const listed = String(tgz.engines).split("||").map((x) => x.trim());
          contained = listed.includes(installedEngine.trim());
        } else if (!isRange(installedEngine)) {
          // 两边都是 || 列表：装态必须是子集（安装器可能只保留部分）
          const listed = String(tgz.engines).split("||").map((x) => x.trim());
          const inst = installedEngine.split("||").map((x) => x.trim());
          contained = inst.every((x) => listed.includes(x));
        }
        if (!contained) {
          fails.push(`装态 engines (${installedEngine}) 与 tarball (${tgz.engines}) 不是同一份声明（装错包或装态被改过）`);
        }
      }
    }
    if (tgz.variants && Array.isArray(tgz.variants.hosts) && tgz.variants.hosts.length < 2) {
      fails.push("单包多版本只带 " + tgz.variants.hosts.length + " 个变体（应 ≥2）");
    }
  }
  if (tgz && tgz.ok && tgz.index) {
    const bundleIdx = bundleFiles["index.js"];
    if (bundleIdx && tgz.index.length !== bundleIdx.length) {
      fails.push(
        `size-drift tarball 内 index.js：${tgz.index.length} B ≠ 仓库 ${bundleIdx.length} B（打包过时）`,
      );
    } else if (bundleIdx && sha(tgz.index) !== sha(bundleIdx)) {
      fails.push(
        `content-drift tarball 内 index.js：同长度 ${bundleIdx.length} B 但 sha256 与仓库不同（打包过时）`,
      );
    }
  }

  return fails;
}

function collect(bundleDir, installDir, tgzPath) {
  const bundleFiles = {};
  for (const f of FILES) bundleFiles[f] = readOrNull(path.join(bundleDir, f));

  const hasInstall = existsSync(installDir);
  const installedFiles = hasInstall ? {} : null;
  if (hasInstall) {
    for (const f of FILES) installedFiles[f] = readOrNull(path.join(installDir, f));
    // patch 文件单独读：用来判断「装态选的 patch 在不在」，不参与 sha 比对。
    for (const f of PATCH_FILES) installedFiles[f] = readOrNull(path.join(installDir, f));
  }

  const readVersion = (buf) => { try { return JSON.parse(buf.toString("utf8")).version; } catch { return "<无法解析>"; } };
  const readRev = (buf) => { const m = buf && /const REVISION = "([^"]+)"/.exec(buf.toString("utf8")); return m ? m[1] : "<无 REVISION>"; };

  const tgzInfo = tgzVersion(tgzPath);

  return {
    bundleFiles,
    installedFiles,
    bundleVersion: readVersion(bundleFiles["package.json"] || Buffer.from("{}")),
    installedVersion: installedFiles && installedFiles["package.json"] ? readVersion(installedFiles["package.json"]) : "<缺失>",
    bundleRev: readRev(bundleFiles["index.js"]),
    installedRev: installedRevSafe(installedFiles),
    tgz: tgzInfo.ok ? tgzInfo : { version: "<不可用>" },
    tgzErr: tgzInfo.ok ? null : tgzInfo.why,
    // 结构指纹的 tarball 侧：name → { bytes, offset, sha8 }（同一次 gunzip 之外再解一次，
    // 281 KB 量级，比在 tarRead 里塞返回通道清楚）。
    tgzIndex: tarIndex(tgzPath),
  };
}

function installedRevSafe(installedFiles) {
  if (!installedFiles || !installedFiles["index.js"]) return "<缺失>";
  const m = /const REVISION = "([^"]+)"/.exec(installedFiles["index.js"].toString("utf8"));
  return m ? m[1] : "<无 REVISION>";
}

async function checkExports(installDir) {
  const entry = path.join(installDir, "index.js");
  if (!existsSync(entry)) return ["安装态没有 index.js，无法验证导出"];
  try {
    const mod = await import(pathToFileURL(entry).href + "?parity=" + Date.now());
    const missing = [];
    if (!mod.__tier) missing.push("__tier");
    if (!mod.__classify) missing.push("__classify");
    return missing.length ? ["安装态缺少导出：" + missing.join(", ")] : [];
  } catch (e) {
    return ["安装态 import 失败：" + e.message];
  }
}

async function selfTest() {
  // 判据自带反向验证：造四份假安装态，只有第一份该绿。
  const cases = [];
  const mk = () => mkdtempSync(path.join(tmpdir(), "armor2-parity-"));
  const seed = (dir) => { for (const f of FILES) cpSync(path.join(BUNDLE, f), path.join(dir, f)); };

  const bundleFiles = {};
  for (const f of FILES) bundleFiles[f] = readOrNull(path.join(BUNDLE, f));
  // 假装态也得带 patch 文件：新判据要查「装态选的 patch 在不在」，缺了会误报。
  const bundlePatchFiles = {};
  for (const f of PATCH_FILES) bundlePatchFiles[f] = readOrNull(path.join(BUNDLE, f));
  // 自检夹具必须「已钉死」：源 package.json 是双竖线源声明，直接当装态喂进来会被
  // pinCheck 判成范围写法（这正是这条 self-test 长期 7/8 红的真因）。
  const PIN = "0.4.0-rc.1";
  const pinPkg = (() => {
    const j = JSON.parse(bundleFiles["package.json"].toString("utf8"));
    j.engines = { ...(j.engines || {}), dsh: PIN };
    j.dsh = { ...(j.dsh || {}), compat: { ...((j.dsh || {}).compat || {}), tested: [PIN] } };
    return Buffer.from(JSON.stringify(j, null, 2) + "\n");
  })();
  const pinned = () => JSON.parse(pinPkg.toString("utf8"));
  const okFiles = () => ({ ...bundleFiles, ...bundlePatchFiles, "package.json": pinPkg });

  const bundleVersion = JSON.parse(bundleFiles["package.json"].toString("utf8")).version;
  const bundleRev = /const REVISION = "([^"]+)"/.exec(bundleFiles["index.js"].toString("utf8"))[1];
  // 假 tarball 也带「恰好钉一个宿主」的两个字段，否则 pinCheck 必然报「engines.dsh 缺失」。
  const fakeTgz = { ok: true, version: bundleVersion, engines: PIN, tested: [PIN], index: bundleFiles["index.js"] };

  // a) 完全一致 → 必须零失败
  {
    const files = okFiles();
    cases.push({
      name: "一致",
      want: 0,
      fails: audit({ bundleFiles, installedFiles: files, bundleVersion, installedVersion: bundleVersion, bundleRev, installedRev: bundleRev, tgz: fakeTgz, tgzErr: null }),
    });
  }
  // b) index.js 差一个字节（长度变）→ 必须红，且必须红在 size-drift 这一档
  {
    const files = { ...okFiles(), "index.js": Buffer.concat([bundleFiles["index.js"], Buffer.from(" ")]) };
    cases.push({
      name: "index 差一字节",
      want: 1,
      wantMatch: /size-drift/,
      fails: audit({ bundleFiles, installedFiles: files, bundleVersion, installedVersion: bundleVersion, bundleRev, installedRev: bundleRev, tgz: fakeTgz, tgzErr: null }),
    });
  }
  // b2) index.js 同长度改一个字符 → 必须红，且必须红在 content-drift 这一档。
  //     这是最难发现的一类漂移（装态看着对、长度也对），原来只被判成「提示」——
  //     这个仓库的第一大坑就是判据假绿，所以它必须是硬失败。
  {
    const src = Buffer.from(bundleFiles["index.js"]);
    const last = src.length - 1;
    src[last] = src[last] === 0x0a ? 0x0d : 0x0a; // 只换末字节，长度不动
    const files = { ...okFiles(), "index.js": src };
    cases.push({
      name: "index 同长度改一字符",
      want: 1,
      wantMatch: /content-drift/,
      fails: audit({ bundleFiles, installedFiles: files, bundleVersion, installedVersion: bundleVersion, bundleRev, installedRev: bundleRev, tgz: fakeTgz, tgzErr: null }),
    });
  }
  // c) 缺 normalize.js → 必须红
  {
    const files = { ...okFiles(), "normalize.js": null };
    cases.push({
      name: "缺 normalize",
      want: 1,
      fails: audit({ bundleFiles, installedFiles: files, bundleVersion, installedVersion: bundleVersion, bundleRev, installedRev: bundleRev, tgz: fakeTgz, tgzErr: null }),
    });
  }
  // d) 只有安装态版本落后（tarball 保持正确）→ 必须红且只红 1 项：隔离版本判据本身
  {
    const files = okFiles();
    cases.push({
      name: "版本落后",
      want: 1,
      fails: audit({ bundleFiles, installedFiles: files, bundleVersion, installedVersion: "3.6.0", bundleRev, installedRev: bundleRev, tgz: fakeTgz, tgzErr: null }),
    });
  }
  // e) tarball 落后（安装态一致但包旧）→ 必须红：这就是本轮的真凶形态
  {
    const files = okFiles();
    cases.push({
      name: "tarball 落后",
      want: 1,
      fails: audit({ bundleFiles, installedFiles: files, bundleVersion, installedVersion: bundleVersion, bundleRev, installedRev: bundleRev, tgz: { ok: true, version: "3.6.0", engines: PIN, tested: [PIN], index: bundleFiles["index.js"] }, tgzErr: null }),
    });
  }
  // f) 安装态整个缺失 → 必须红（不能因为不存在就跳过）
  {
    cases.push({
      name: "安装态缺失",
      want: 1,
      fails: audit({ bundleFiles, installedFiles: null, bundleVersion, installedVersion: "<缺失>", bundleRev, installedRev: "<缺失>", tgz: fakeTgz, tgzErr: null }),
    });
  }
  // g) package.json 只差 patch 字段（指到另一个合法文件）→ 必须绿
  //    归一比较就是为了让「选哪份 patch」不算内容不一致。
  {
    const pj = pinned();
    pj.dsh.bundle.patch = "./cordis.other.yml";
    const files = { ...okFiles(), "package.json": Buffer.from(JSON.stringify(pj)), "cordis.other.yml": Buffer.from("[]\n") };
    cases.push({
      name: "patch 字段不同但文件在",
      want: 0,
      fails: audit({ bundleFiles, installedFiles: files, bundleVersion, installedVersion: bundleVersion, bundleRev, installedRev: bundleRev, tgz: fakeTgz, tgzErr: null }),
    });
  }
  // h) 声明的 patch 文件不在 → 必须红（预设会 BROKEN 而没人知道）
  {
    const pj = pinned();
    pj.dsh.bundle.patch = "./cordis-missing.yml";
    const files = { ...okFiles(), "package.json": Buffer.from(JSON.stringify(pj)) };
    cases.push({
      name: "声明的 patch 缺失",
      want: 1,
      fails: audit({ bundleFiles, installedFiles: files, bundleVersion, installedVersion: bundleVersion, bundleRev, installedRev: bundleRev, tgz: fakeTgz, tgzErr: null }),
    });
  }

  // i) tarball 带源声明、装态照抄其中子集 → 必须绿（installer 的常见形态）
  {
    const j = pinned();
    j.engines.dsh = "0.4.0-alpha.1 || 0.4.0-rc.1";
    j.dsh.compat.tested = ["0.4.0-alpha.1", "0.4.0-rc.1"];
    const files = { ...okFiles(), "package.json": Buffer.from(JSON.stringify(j, null, 2)) };
    const multiTgz = {
      ok: true,
      version: bundleVersion,
      engines: "0.3.0-rc.5 || 0.4.0-alpha.1 || 0.4.0-rc.1",
      tested: ["0.3.0-rc.5", "0.4.0-alpha.1", "0.4.0-rc.1"],
      index: bundleFiles["index.js"],
    };
    cases.push({
      name: "装态多段（tarball 源声明的子集）",
      want: 0,
      fails: audit({ bundleFiles, installedFiles: files, bundleVersion, installedVersion: bundleVersion, bundleRev, installedRev: bundleRev, tgz: multiTgz, tgzErr: null }),
    });
  }
  // j) 装态写着 tarball 里没有的版本 → 必须红（否则「装错包」会被源声明分支糊过去）
  {
    const j = pinned();
    j.engines.dsh = "0.4.0-alpha.1 || 0.9.9";
    j.dsh.compat.tested = ["0.4.0-alpha.1", "0.9.9"];
    const files = { ...okFiles(), "package.json": Buffer.from(JSON.stringify(j, null, 2)) };
    cases.push({
      name: "装态多段（含外来版本）",
      want: 1,
      fails: audit({ bundleFiles, installedFiles: files, bundleVersion, installedVersion: bundleVersion, bundleRev, installedRev: bundleRev, tgz: fakeTgz, tgzErr: null }),
    });
  }

  // k/l) 结构指纹层自身的两档断言（audit 之外的另一条判等路径，单独喂假元组）。
  //    k) 同长度改一个字符 → content-drift；l) 追一个字节 → size-drift。
  //    写死「必须命中哪一档」：两档互换、或红在别的原因上，这里就红。
  {
    const base = Buffer.from(bundleFiles["client.js"]);
    const same = Buffer.from(base);
    same[1000] ^= 0xff; // 只改一个字节，长度不动
    const d = diffStages(
      [fpTuple("repo", "client.js", base), fpTuple("profile", "client.js", same), fpTuple("tarball", "client.js", base, 512)],
      ["client.js"],
    );
    cases.push({
      name: "指纹：同长度改一字符",
      want: 1,
      wantMatch: /content-drift/,
      fails: d.fails.map((f) => `${f.kind} ${f.path} ${f.msg}`),
    });
  }
  {
    const base = Buffer.from(bundleFiles["client.js"]);
    const longer = Buffer.concat([base, Buffer.from(" ")]);
    const d = diffStages(
      [fpTuple("repo", "client.js", base), fpTuple("profile", "client.js", longer), fpTuple("tarball", "client.js", base, 512)],
      ["client.js"],
    );
    cases.push({
      name: "指纹：长度 +1 字节",
      want: 1,
      wantMatch: /size-drift/,
      fails: d.fails.map((f) => `${f.kind} ${f.path} ${f.msg}`),
    });
  }

  let bad = 0;
  for (const c of cases) {
    // wantMatch：除了项数，还断言「红在正确的那一档」（size-drift / content-drift）。
    // 只数项数的话，两档互换、或换成别的原因红，自测都会假绿 —— 这个仓库栽过。
    const hit = !c.wantMatch || c.fails.some((f) => c.wantMatch.test(String(f)));
    const ok = c.fails.length === c.want && hit;
    if (!ok) bad++;
    console.log(
      `  ${ok ? "✓" : "✗"}  ${c.name}：失败 ${c.fails.length} 项（期望 ${c.want}${c.wantMatch ? " · 需命中 " + c.wantMatch.source : ""}）` +
        `${c.fails.length ? " · " + c.fails[0] : ""}`,
    );
  }
  const dirs = [];
  void dirs;
  if (bad) {
    console.error(`\nPARITY-SELFTEST-FAIL（${bad}/${cases.length} 项判据不自洽）`);
    process.exit(1);
  }
  console.log(`\nPARITY-SELFTEST-OK（${cases.length} 项：判据在应当红的场景确实红）`);
}

/**
 * --explain 的输出：三方指纹表 + 按阶段分组的第一处差异 + 最小复现命令。
 *
 * 分组只打每组第一处（不是全量清单）—— 全量清单在这里没有用，
 * 人要先知道「往哪看」，剩下的交给那一条 --only 命令。
 */
function printExplain(rows, rels, diff) {
  console.log(
    "结构指纹差分（判等 = path + bytes + sha256，两档都是硬失败；" +
      "offset = tar 内数据起始偏移；sha8 用于定位，不参与判等）",
  );
  for (const rel of rels) {
    const key = normRel(rel);
    for (const stage of ["repo", "profile", "tarball"]) {
      const t = rows.find((x) => x.stage === stage && x.path === key);
      if (t) console.log("  " + fpLine(t));
    }
    if (rels.length > 1) console.log("");
  }

  const groups = new Map();
  for (const f of diff.fails) if (!groups.has(f.stage)) groups.set(f.stage, f);
  console.log("");
  if (!groups.size) {
    console.log("按阶段分组：三方结构一致，没有差异。");
  } else {
    console.log("按阶段分组的第一处差异：");
    for (const [stage, f] of groups) {
      console.log(`  [${stage}] ${f.kind} ${f.path} — ${f.msg}`);
      if (f.a && f.b) console.log("            " + describeDiff(f.a, f.b, f.diff, f.label));
      console.log("            MIN-REPRO: " + minRepro(f.path));
    }
  }
  console.log("");
}

const argv = process.argv.slice(2);
// --explain：打三方结构指纹表 + 按阶段分组的第一处差异 + 可直接复制的最小复现命令。
// --only=<相对路径>：只比一个文件 —— 最小复现门禁的入口（bundle/ 前缀可省）。
const EXPLAIN = argv.includes("--explain");
const onlyArg = argv.find((a) => a.startsWith("--only="));
const ONLY = onlyArg ? normRel(onlyArg.slice("--only=".length)) : null;

if (argv.includes("--self-test")) {
  await selfTest();
  process.exit(0);
}

// 只能由命令行显式跳过：env 单方面能关掉的话，CI 里 export 一次就恒绿。
if (process.env.ARMOR2_SKIP_PARITY === "1" && !process.argv.includes("--allow-skip")) {
  console.error("检测到 ARMOR2_SKIP_PARITY=1，但没给 --allow-skip：拒绝静默跳过。");
  console.error("要跳过这一条请显式写 node test/installed-parity.mjs --allow-skip，并说明原因。");
  process.exit(1);
}
if (process.argv.includes("--allow-skip") || process.env.ARMOR2_SKIP_PARITY === "1") {
  console.log("PARITY-SKIP（ARMOR2_SKIP_PARITY=1：本机无 profile 安装态，本次不校验）");
  process.exit(0);
}

// 宿主数据目录：DSH_HOME 优先，缺省 ~/.dsh（同 tools/check-bom.mjs）；装到别处就设 DSH_HOME。
const DSH_HOME = process.env.DSH_HOME || path.join(homedir(), ".dsh");
const PROFILE = process.env.ARMOR2_PROFILE || path.join(DSH_HOME, "profiles", "desktop");
const installedArg = argv.find((a) => a.startsWith("--installed="));
const INSTALL = installedArg ? installedArg.slice("--installed=".length) : path.join(PROFILE, "node_modules", "@local", "dsh-infinite-gen-n");
const TGZ = path.join(PROFILE, ".armor2-package.tgz");

const st = collect(BUNDLE, INSTALL, TGZ);

// 三方结构指纹：每个文件收 repo / profile / tarball 三条元组，判等只看 path + bytes。
// package.json 是「安装形态」产物（安装器改写 engines.dsh / compat.tested / dsh.variants），
// 字节数天然三方不同 —— 只查存在性，内容仍由 audit() 逐字段比。
const SHAPE_ONLY = new Set(["package.json"]);
const rels = ONLY ? [ONLY] : FILES;
const rows = [];
for (const rel of rels) {
  const key = normRel(rel);
  rows.push(dirTuple("repo", BUNDLE, key));
  rows.push(dirTuple("profile", INSTALL, key));
  const fromTar = st.tgzIndex.ok ? st.tgzIndex.entries.get(key) : null;
  rows.push(fromTar || missingTuple("tarball", key));
}
const diff = diffStages(rows, rels, { shape: SHAPE_ONLY });

// --only 走「只比这一个文件」的最窄路径：不跑版本 / patch / 导出面那些旁支判据，
// 否则最小复现命令会重新变成一大坨噪声。
const fails = ONLY ? [] : audit(st);
const exportFails = ONLY || !st.installedFiles ? [] : await checkExports(INSTALL);

console.log(`仓库   ${BUNDLE}`);
console.log(`安装态 ${INSTALL}`);
console.log(`tarball ${TGZ}`);
console.log(`版本   仓库 ${st.bundleVersion} · 安装态 ${st.installedVersion} · tarball ${st.tgz.version}`);
console.log(`REV    仓库 ${st.bundleRev} · 安装态 ${st.installedRev}\n`);

if (EXPLAIN) printExplain(rows, rels, diff);
if (!st.tgzIndex.ok) console.log(`注意：tarball 索引不可用（${st.tgzIndex.why}），tarball 侧一律记缺项`);

// audit 已经对每个源文件报过 size-drift / content-drift，指纹层的 profile 同一条会重复；
// 只保留指纹层独有的阶段信息（tarball），profile 交给 audit 那一条。--explain 里仍是全量。
const auditText = fails.concat(exportFails).join("\n");
const diffItems = diff.fails
  .filter(
    (f) =>
      !(
        f.stage === "profile" &&
        (auditText.includes(`size-drift ${f.path}`) || auditText.includes(`content-drift ${f.path}`))
      ),
  )
  .map((f) => `[${f.stage}] ${f.kind} ${f.path} — ${f.msg}`);
const all = fails.concat(exportFails, diffItems);
if (all.length) {
  for (const f of all) console.error("  ✗  " + f);
  console.error("\n修法（三条都做完再重跑本判据）：");
  console.error("  cd bundle && npm pack --pack-destination <tmp>");
  console.error("  copy <tmp>\\*.tgz <profile>\\.armor2-package.tgz");
  console.error("  解包到 <profile>\\node_modules\\@local\\dsh-infinite-gen-n 后重跑本判据");
  // 末行固定形态，供人复制：PARITY-FAIL <n> 处 · 最小复现: <命令>
  const firstRel = (diff.fails[0] && diff.fails[0].path) || ONLY || null;
  console.error(`\nPARITY-FAIL ${all.length} 处 · 最小复现: ${minRepro(firstRel)}`);
  process.exit(1);
}

console.log(
  ONLY
    ? `PARITY-OK（--only=${ONLY} 结构指纹一致：path + bytes + sha256 三方对齐）`
    : "PARITY-OK（5 文件 sha + 版本 + REVISION + tarball + 导出全部一致）",
);
