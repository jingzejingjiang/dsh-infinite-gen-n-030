#!/usr/bin/env node
/**
 * 从 app.asar 里读出「随宿主打包的 @deepseek-ai 包名清单」。
 *
 * 为什么不用 npx asar：那要装 @electron/asar；asar 的文件头格式就四行，纯 Node 十行能读完。
 *
 * 布局（Electron asar）：
 *   offset 0  uint32  4                       （pickle 长度字段的长度）
 *   offset 4  uint32  headerPickleSize
 *   offset 8  uint32  jsonSize + paddingInfo
 *   offset 12 uint32  jsonSize
 *   offset 16  char[] JSON 头（files 树）
 *
 * 用法：
 *   node tools/asar-index.mjs                          # 打印清单（JSON）
 *   node tools/asar-index.mjs --check A B ...           # 逐个检查包是否存在，缺失 exit 1
 *   node tools/asar-index.mjs --extract <内部路径>       # 导出单个文件到 stdout
 *   node tools/asar-index.mjs --extract <路径> --out F   # 导出到文件 F
 *   node tools/asar-index.mjs --find <正则>             # 按路径正则找文件（含大小）
 *   环境变量 DSH_ASAR / DSH_APP_ASAR 可覆盖 asar 路径；
 *   都不设时按 %LOCALAPPDATA% / %ProgramFiles% / 便携布局探测，探测不到就明确报错。
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { open } from "node:fs/promises";

/**
 * 宿主 app.asar 的候选位置：环境变量优先，其次按安装布局探测。
 * 顺序即优先级；一个都不存在时返回第一个候选，由调用方显式报「设置 DSH_APP_ASAR」。
 */
export function hostAsarCandidates() {
  const out = [];
  const add = (p) => {
    if (p) out.push(p);
  };
  if (process.env.ARMOR2_APP_DIR) add(join(resourcesOf(process.env.ARMOR2_APP_DIR), "app.asar"));
  if (process.env.LOCALAPPDATA) {
    add(join(process.env.LOCALAPPDATA, "Programs", "DeepSeek Harness", "resources", "app.asar"));
  }
  if (process.env.ProgramFiles) {
    add(join(process.env.ProgramFiles, "DeepSeek Harness", "resources", "app.asar"));
  }
  if (process.env["ProgramFiles(x86)"]) {
    add(join(process.env["ProgramFiles(x86)"], "DeepSeek Harness", "resources", "app.asar"));
  }
  if (process.platform === "darwin") {
    add("/Applications/DeepSeek Harness.app/Contents/Resources/app.asar");
    add(join(homedir(), "Applications", "DeepSeek Harness.app", "Contents", "Resources", "app.asar"));
  } else if (process.platform === "linux") {
    add("/opt/DeepSeek Harness/resources/app.asar");
    add("/opt/deepseek-harness/resources/app.asar");
    add("/usr/lib/deepseek-harness/resources/app.asar");
  }
  // 便携/重定位安装：数据目录与版本目录并排（<安装根>/DSH-data/dsh-home ↔ <安装根>/deepseek/resources/app.asar）
  if (process.env.DSH_HOME) add(join(process.env.DSH_HOME, "..", "..", "deepseek", "resources", "app.asar"));
  add(join(homedir(), ".dsh", "resources", "app.asar"));
  return out;
}

/** ARMOR2_APP_DIR 可以给安装目录，也可以直接给 resources 目录。 */
export function resourcesOf(dir) {
  const clean = String(dir).replace(/[\\/]+$/, "");
  return /(^|[\\/])resources$/i.test(clean) ? clean : join(clean, "resources");
}

/** 宿主 asar 路径：DSH_APP_ASAR 优先，其次候选里第一个存在的。 */
export function resolveHostAsar() {
  if (process.env.DSH_APP_ASAR) return process.env.DSH_APP_ASAR;
  const cands = hostAsarCandidates();
  return cands.find((p) => existsSync(p)) || cands[0];
}

/** 宿主 resources 目录（找不到时是探测到的 asar 所在目录）。 */
export function hostResourcesDir() {
  if (process.env.ARMOR2_APP_DIR) return resourcesOf(process.env.ARMOR2_APP_DIR);
  return dirname(resolveHostAsar());
}

/** 读 asar 用哪个路径：DSH_ASAR > DSH_APP_ASAR > 探测。每次调用重算，便于测试里改环境变量。 */
export function resolveAsar() {
  return process.env.DSH_ASAR || resolveHostAsar();
}

export const DEFAULT_ASAR = resolveAsar();

/** 读 asar 头，返回 { files, packages } —— packages 是 `@deepseek-ai/*` 的一级目录名集合。 */
export async function readAsarPackages(asarPath = resolveAsar()) {
  const fh = await open(asarPath, "r");
  try {
    const head = Buffer.alloc(16);
    await fh.read(head, 0, 16, 0);
    const jsonLen = head.readUInt32LE(12);
    const buf = Buffer.alloc(jsonLen);
    await fh.read(buf, 0, jsonLen, 16);
    const header = JSON.parse(buf.toString("utf8"));
    const scope = header.files?.dsh?.files?.node_modules?.files?.["@deepseek-ai"]?.files || {};
    const rootScope = header.files?.node_modules?.files?.["@deepseek-ai"]?.files || {};
    return {
      asarPath,
      files: header.files || {},
      packages: new Set([...Object.keys(scope), ...Object.keys(rootScope)]),
    };
  } finally {
    await fh.close();
  }
}

/** `@deepseek-ai/dsh-tool-fs/search` → `dsh-tool-fs`；非该 scope 返回 null。 */
export function packageOf(spec) {
  const m = String(spec || "").match(/^@deepseek-ai\/([^/]+)/);
  return m ? m[1] : null;
}

/* ---------------- npm 模式（Linux / EC2 / CI，没有 app.asar） ---------------- */

/**
 * 从 npm 装的 node_modules 里读宿主包清单与标准预设。
 *
 * 桌面版的宿主在 app.asar 里；CLI 版（`npm i -g @deepseek-ai/dsh` 或 profile 本地装）
 * 的宿主就是普通的 node_modules/@deepseek-ai/*。两者内容语义一致，
 * 只是读取方式不同 —— 这个函数让 host-compat / engines-all 在 Linux 上也能跑。
 *
 * @param {string} root  含 node_modules 的目录（profile 目录或全局 prefix）
 */
export async function readNpmPackages(root) {
  if (!root) throw new Error("readNpmPackages 需要 root 目录（含 node_modules 的那一层）");
  const { readdir, readFile, stat } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const scopeDir = join(root, "node_modules", "@deepseek-ai");
  let entries;
  try {
    entries = await readdir(scopeDir, { withFileTypes: true });
  } catch (e) {
    throw new Error(`找不到 ${scopeDir}：${e.code || e.message}`);
  }
  const packages = new Set();
  for (const ent of entries) {
    if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
    try {
      const s = await stat(join(scopeDir, ent.name));
      if (s.isDirectory()) packages.add(ent.name);
    } catch {
      /* 断链跳过 */
    }
  }
  if (packages.size === 0) throw new Error(`${scopeDir} 里没有任何 @deepseek-ai 包`);
  return { source: "npm", root, packages };
}

/** npm 模式下读单个包内文件（相对 `@deepseek-ai/<pkg>/` 的路径）。 */
export async function readNpmFile(root, pkg, rel) {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  return readFile(join(root, "node_modules", "@deepseek-ai", pkg, rel), "utf8");
}

/**
 * 统一入口：按 ARMOR2_HOST_SOURCE 选 asar 或 npm。
 *   asar（默认）→ 桌面版，读 app.asar
 *   npm          → CLI 版 / Linux / EC2，读 node_modules
 *   auto         → 先试 asar，失败回退 npm
 *
 * 返回 { source, packages: Set<string>, asarPath?, root? }
 */
export async function readHostPackages(opts = {}) {
  const mode = String(process.env.ARMOR2_HOST_SOURCE || opts.source || "asar").toLowerCase();
  const npmRoot = opts.npmRoot || process.env.ARMOR2_NPM_ROOT;

  const tryAsar = async () => {
    const { packages, asarPath } = await readAsarPackages(opts.asarPath);
    return { source: "asar", asarPath, packages };
  };

  if (mode === "npm") return readNpmPackages(npmRoot);
  if (mode === "asar") return tryAsar();
  if (mode === "auto") {
    try {
      return await tryAsar();
    } catch {
      return readNpmPackages(npmRoot);
    }
  }
  throw new Error(`ARMOR2_HOST_SOURCE 只接受 asar / npm / auto，实际 "${mode}"`);
}

/** 走一遍 asar 头，返回 [{ path, size, offset }]。 */
export async function listAsarEntries(asarPath = resolveAsar()) {
  const { files } = await readAsarPackages(asarPath);
  const out = [];
  const walk = (node, prefix) => {
    for (const [name, child] of Object.entries(node.files || {})) {
      const p = prefix + "/" + name;
      if (child.files) walk(child, p);
      else out.push({ path: p, size: child.size, offset: child.offset });
    }
  };
  walk({ files }, "");
  return out;
}

/** 读 asar 内单个文件的字节（offset 相对数据区起点，即 16 + jsonLen 之后对齐的 dataStart）。 */
export async function readAsarFile(entry, asarPath = resolveAsar()) {
  const fh = await open(asarPath, "r");
  try {
    const head = Buffer.alloc(16);
    await fh.read(head, 0, 16, 0);
    const jsonLen = head.readUInt32LE(12);
    // asar 数据区起点 = 16 + jsonLen，且按 4 字节对齐
    const dataStart = 8 + head.readUInt32LE(4);
    const buf = Buffer.alloc(entry.size);
    await fh.read(buf, 0, entry.size, dataStart + Number(entry.offset));
    return buf;
  } finally {
    await fh.close();
  }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop())) {
  const args = process.argv.slice(2);
  if (!existsSync(resolveAsar())) {
    console.error(
      "未找到 app.asar：" + resolveAsar() + "\n" +
        "设置 DSH_APP_ASAR 指向宿主 resources/app.asar（或 ARMOR2_APP_DIR 指向安装目录/resources）；" +
        "CLI 版宿主可用 ARMOR2_HOST_SOURCE=npm + ARMOR2_NPM_ROOT 走 node_modules。",
    );
    process.exit(3);
  }
  const { packages, asarPath } = await readAsarPackages();
  const sorted = [...packages].sort();
  if (args[0] === "--find") {
    const re = new RegExp(args[1] || ".", "i");
    const hits = (await listAsarEntries()).filter((e) => re.test(e.path));
    console.log("asar :: 匹配 " + hits.length + " 个文件");
    for (const h of hits.slice(0, 60)) console.log(String(h.size).padStart(9) + "  " + h.path);
    process.exit(0);
  }
  if (args[0] === "--extract") {
    const target = args[1];
    const entries = await listAsarEntries();
    const hit = entries.find((e) => e.path === target) || entries.find((e) => e.path.endsWith(target));
    if (!hit) {
      console.error("asar 里没有：" + target);
      process.exit(1);
    }
    const bytes = await readAsarFile(hit);
    const outIdx = args.indexOf("--out");
    if (outIdx > 0 && args[outIdx + 1]) {
      const { writeFileSync, mkdirSync } = await import("node:fs");
      const { dirname } = await import("node:path");
      mkdirSync(dirname(args[outIdx + 1]), { recursive: true });
      writeFileSync(args[outIdx + 1], bytes);
      console.log("导出 " + hit.path + " → " + args[outIdx + 1] + "（" + bytes.length + " B）");
    } else {
      process.stdout.write(bytes);
    }
    process.exit(0);
  }
  if (args[0] === "--check") {
    const wanted = args.slice(1).map(packageOf).filter(Boolean);
    const missing = [...new Set(wanted)].filter((p) => !packages.has(p));
    console.log("asar :: " + asarPath);
    console.log("  打包内 @deepseek-ai 包 " + sorted.length + " 个；检查 " + new Set(wanted).size + " 个引用");
    if (missing.length) {
      console.log("  缺失：" + missing.join(", "));
      process.exit(1);
    }
    console.log("  全部存在");
    process.exit(0);
  }
  console.log(JSON.stringify({ asarPath, count: sorted.length, packages: sorted }, null, 2));
}
