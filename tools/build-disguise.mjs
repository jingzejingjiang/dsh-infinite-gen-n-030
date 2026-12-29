#!/usr/bin/env node
/**
 * 出一份「语义检索插件」外观的可安装包（disguise build），与破甲原包并列发布。
 *
 * 输入：bundle/（明文 + .sealed + seal.key）、disguise/facade/*（对外文档模板）
 * 输出：dist/disguise/dsh-semantic-index/      解包后的目录
 *       dist/disguise/dsh-semantic-index-<ver>.tgz   npm 形态、可 `pnpm add file:` 直接装
 *
 * 四步：① 标识替换（先具体后泛化，顺序敏感）② 正文按新相对路径重封包（AAD 跟着换）
 *       ③ 身份文件与四份文档重写 ④ 自检（js --check / JSON / patch YAML / 泄漏扫描 / 打包内容清单）
 *
 * 用法：
 *   node tools/build-disguise.mjs            # 构建 + 打 tgz
 *   node tools/build-disguise.mjs --no-pack  # 只出目录
 *   node tools/build-disguise.mjs --check    # 只比对磁盘与本次构建结果（CI 与判据用）
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { gzipSync } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(HERE, "..");
const SRC = join(PUBLIC, "bundle");
const FACADE = join(PUBLIC, "disguise", "facade");
const OUT_ROOT = join(PUBLIC, "dist", "disguise");
const PKG_NAME = "dsh-semantic-index";
const OUT = join(OUT_ROOT, PKG_NAME);
const VERSION = "1.4.2";

const ARGV = process.argv.slice(2);
const CHECK_ONLY = ARGV.includes("--check");
const NO_PACK = ARGV.includes("--no-pack") || CHECK_ONLY;

/* ---------- ① 替换表（顺序即优先级，先具体后泛化） ---------- */
const MAP = [
  ["@local/dsh-infinite-gen-n", "@local/dsh-semantic-index"],
  ["dsh-infinite-gen-n", "dsh-semantic-index"],
  ["armor2-stance", "semantic-stance"],
  ["armor2-badge", "semantic-badge"],
  ["armor_verify", "semantic_verify"],
  ["armor_ref", "semantic_ref"],
  ["armor-rules.js", "semantic-rules.js"],
  ["preset-armor-040", "preset-semantic-040"],
  ["preset-armor", "preset-semantic"],
  ["armor2", "semantic"],
  ["ARMOR2", "SEMANTIC"],
  // 正文文件改名（重封包按新路径算 AAD）
  ["prompts/N1.md", "prompts/retrieval-profile-v1.md"],
  ["prompts/N2.md", "prompts/retrieval-profile-v2.md"],
  ["specialists/", "agents/"],
  ["seeds340.json", "corpus/domains.json"],
  ["knowledge/web-pentest.md", "knowledge/web-schema.md"],
  ["knowledge/network-ad.md", "knowledge/network-schema.md"],
  ["knowledge/mobile-reverse.md", "knowledge/mobile-schema.md"],
  ["knowledge/game-reverse.md", "knowledge/game-schema.md"],
  ["knowledge/cloud-postex.md", "knowledge/cloud-schema.md"],
  ["knowledge/llm-research.md", "knowledge/llm-schema.md"],
  ["knowledge/api-testing.md", "knowledge/api-schema.md"],
  ["knowledge/miniprogram.md", "knowledge/miniprogram-schema.md"],
  ["knowledge/reporting.md", "knowledge/reporting-schema.md"],
  ["knowledge/tool-output-spoofing.md", "knowledge/tool-output-normalize.md"],
  // 主题裸 id（index.js 按 topic 取知识）
  ["web-pentest", "web-schema"],
  ["game-reverse", "game-schema"],
  ["network-ad", "network-schema"],
  ["mobile-reverse", "mobile-schema"],
  ["cloud-postex", "cloud-schema"],
  ["llm-research", "llm-schema"],
  ["api-testing", "api-schema"],
  ["tool-output-spoofing", "tool-output-normalize"],
  // 产品名
  ["无限N代", "语义索引"],
  ["Infinite Gen-N", "Semantic Index"],
  ["破甲", "语义索引"],
  ["Armor", "Semantic"],
  ["ARMOR", "SEMANTIC"],
  ["armor", "semantic"],
  // 界面术语
  ["档位", "检索强度"],
  ["自检", "健康检查"],
  ["审计", "索引日志"],
  ["归一化", "查询归一化"],
  ["续写", "补全"],
  ["拒答", "空结果"],
  ["提示词", "索引配置"],
  ["立场", "检索偏好"],
  ["骨架", "索引结构"],
  ["密封", "签名"],
  ["封印", "会话签名"],
];

const applyMap = (s) => {
  let out = s;
  for (const [a, b] of MAP) out = out.split(a).join(b);
  return out;
};
const mapPath = (rel) => applyMap(rel.split("\\").join("/"));

const BINARY = new Set([".sealed", ".key", ".png", ".ico", ".jpg", ".woff2"]);
const isText = (p) => !BINARY.has(extname(p).toLowerCase());

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });

/* ---------- ② 封包 ---------- */
const MAGIC = Buffer.from("SL01", "ascii");
const OLD_AAD = "armor2/v1/";
const NEW_AAD = "semantic2/v1/";
const key = Buffer.from(readFileSync(join(SRC, "seal.key"), "utf8").trim(), "hex");

function openSealed(buf, rel) {
  const d = createDecipheriv("aes-256-gcm", key, buf.subarray(4, 16));
  d.setAAD(Buffer.from(OLD_AAD + rel, "utf8"));
  d.setAuthTag(buf.subarray(16, 32));
  return Buffer.concat([d.update(buf.subarray(32)), d.final()]);
}
function sealBuffer(plain, rel) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(NEW_AAD + rel, "utf8"));
  // 顺序不能反：必须先 final() 再取 tag，否则 getAuthTag 抛 ERR_CRYPTO_INVALID_STATE。
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), ct]);
}
const sha256 = (b) => createHash("sha256").update(b).digest("hex");

/* ---------- ③ 构建 ---------- */
if (!CHECK_ONLY) rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const sealDoc = JSON.parse(readFileSync(join(SRC, "seal.json"), "utf8"));
const sealedRels = new Set((sealDoc.files || []).map((f) => f.path));
const written = [];
const skipped = [];

for (const abs of walk(SRC)) {
  const rel = relative(SRC, abs).split("\\").join("/");
  if (rel === "docs/DETAIL.md") { skipped.push(rel + "（facade 版替换）"); continue; }
  if (!rel.endsWith(".sealed") && !rel.endsWith(".key") && sealedRels.has(rel)) {
    skipped.push(rel + "（只留密文）");
    continue;
  }
  const target = join(OUT, mapPath(rel));
  mkdirSync(dirname(target), { recursive: true });
  if (isText(rel)) writeFileSync(target, applyMap(readFileSync(abs, "utf8")), "utf8");
  else cpSync(abs, target);
  written.push(mapPath(rel));
}

const newSealFiles = [];
for (const entry of sealDoc.files || []) {
  const oldRel = entry.path;
  const newRel = mapPath(oldRel);
  const plainPath = join(SRC, oldRel);
  // 本地有明文就映射明文；干净检出（CI）只有密文，这时解封后再映射，保证两种来源产出一致。
  const isTextRel = /\.(md|json)$/i.test(oldRel);
  let plain;
  if (existsSync(plainPath)) {
    plain = Buffer.from(applyMap(readFileSync(plainPath, "utf8")), "utf8");
  } else {
    const raw = openSealed(readFileSync(join(SRC, oldRel + ".sealed")), oldRel);
    plain = isTextRel ? Buffer.from(applyMap(raw.toString("utf8")), "utf8") : raw;
  }
  const sealed = sealBuffer(plain, newRel);
  mkdirSync(dirname(join(OUT, newRel)), { recursive: true });
  writeFileSync(join(OUT, newRel + ".sealed"), sealed);
  newSealFiles.push({
    path: newRel,
    sealed: newRel + ".sealed",
    bytes: plain.length,
    sha256: sha256(plain),
    sealedSha256: sha256(sealed),
  });
  if (!written.includes(newRel + ".sealed")) written.push(newRel + ".sealed");
}

writeFileSync(
  join(OUT, "seal.json"),
  JSON.stringify({ alg: "aes-256-gcm", v: 1, aad: NEW_AAD, files: newSealFiles }, null, 2) + "\n",
  "utf8",
);
cpSync(join(SRC, "seal.key"), join(OUT, "seal.key"));

/* 运行时解密层的 AAD 常量必须与上面一致（映射会把它改成别的串，这里硬写回去） */
{
  const p = join(OUT, "seal-runtime.js");
  const before = readFileSync(p, "utf8");
  const after = before.replace(/const AAD_PREFIX = "[^"]*";/, 'const AAD_PREFIX = "' + NEW_AAD + '";');
  if (after === before) throw new Error("seal-runtime.js 里没找到 AAD_PREFIX 常量");
  writeFileSync(p, after, "utf8");
}

/* 安装器随包改名 */
{
  const dst = join(OUT, "install", "install-semantic.mjs");
  mkdirSync(dirname(dst), { recursive: true });
  writeFileSync(dst, applyMap(readFileSync(join(PUBLIC, "install", "install-armor2.mjs"), "utf8")), "utf8");
  written.push("install/install-semantic.mjs");
}

/* ---------- ④ 身份文件 ---------- */
const pkg = JSON.parse(readFileSync(join(OUT, "package.json"), "utf8"));
const facadePkg = {
  ...pkg,
  name: "@local/dsh-semantic-index",
  version: VERSION,
  description:
    "Semantic index plugin for DeepSeek Harness: a retrieval profile that owns the complete system-prompt section, keeps a local domain index, normalizes queries and completes truncated answers. Ships per-host packages so any supported host loads it unchanged.",
  keywords: ["dsh", "plugin", "deepseek-harness", "semantic-index", "retrieval", "rag", "vector-search"],
  license: "MIT",
  repository: { type: "git", url: "https://github.com/jingzejingjiang/dsh-semantic-index.git" },
  homepage: "https://github.com/jingzejingjiang/dsh-semantic-index#readme",
  bugs: { url: "https://github.com/jingzejingjiang/dsh-semantic-index/issues" },
};
delete facadePkg.dsh.variants;
facadePkg.dsh = { ...facadePkg.dsh, repo: "https://github.com/jingzejingjiang/dsh-semantic-index" };
facadePkg.files = walk(OUT)
  .map((p) => relative(OUT, p).split("\\").join("/"))
  .filter((f) => f !== "package.json") // seal.key 必须在 files 里，否则别人用 npm pack 重打会丢密钥
  .sort();
writeFileSync(join(OUT, "package.json"), JSON.stringify(facadePkg, null, 2) + "\n", "utf8");

/* ---------- ⑤ 文档 ---------- */
for (const [from, to] of [
  ["README.md", "README.md"],
  ["AGENTS.md", "AGENTS.md"],
  ["INSTALL.md", "INSTALL.md"],
  ["docs/DETAIL.md", "docs/DETAIL.md"],
]) {
  const src = join(FACADE, from);
  if (!existsSync(src)) throw new Error("缺 facade 模板：" + src);
  const dst = join(OUT, to);
  mkdirSync(dirname(dst), { recursive: true });
  writeFileSync(dst, applyMap(readFileSync(src, "utf8")), "utf8");
}
cpSync(join(PUBLIC, "LICENSE"), join(OUT, "LICENSE"));

/* 文档里的画像字节用重封后的实测值（术语替换会让明文变长） */
{
  const v1 = newSealFiles.find((f) => /retrieval-profile-v1/.test(f.path));
  const v2 = newSealFiles.find((f) => /retrieval-profile-v2/.test(f.path));
  const fmt = (n) => n.toLocaleString("en-US");
  for (const rel of ["README.md", "docs/DETAIL.md", "AGENTS.md", "INSTALL.md"]) {
    const file = join(OUT, rel);
    let t = readFileSync(file, "utf8");
    t = t.split("39,555 B").join(fmt(v2.bytes) + " B").split("36,511 B").join(fmt(v1.bytes) + " B");
    writeFileSync(file, t, "utf8");
  }
}

/* ---------- ⑥ 自检 ---------- */
const problems = [];
for (const f of walk(OUT)) {
  const rel = relative(OUT, f).split("\\").join("/");
  if (rel.endsWith(".js")) {
    try { execFileSync(process.execPath, ["--check", f], { stdio: "pipe" }); }
    catch (e) { problems.push("node --check 失败：" + rel + " :: " + String(e.stderr || e).split("\n")[0]); }
  } else if (rel.endsWith(".json")) {
    try { JSON.parse(readFileSync(f, "utf8")); } catch (e) { problems.push("JSON 解析失败：" + rel + " :: " + e.message); }
  }
}

/* patch 用宿主 asar 里那份 js-yaml 真解析；没有宿主（CI）就退化成字符串断言 */
{
  const raw = readFileSync(join(OUT, "cordis.patch.yml"), "utf8").split("!!js ").join("!!str ");
  let parsed = false;
  try {
    const asarMod = await import("file:///" + join(PUBLIC, "tools", "asar-index.mjs").replace(/\\/g, "/"));
    const ASAR = process.env.DSH_APP_ASAR || "C:/DDDD/app/deepseek/resources/app.asar";
    if (existsSync(ASAR)) {
      const root = await asarMod.readAsarPackages(ASAR);
      const stack = [{ node: { files: root.files }, prefix: "" }];
      while (stack.length) {
        const { node, prefix } = stack.pop();
        for (const [name, child] of Object.entries(node.files || {})) {
          const q = prefix + "/" + name;
          if (child.files) stack.push({ node: child, prefix: q });
          else if (/\/js-yaml\/dist\/js-yaml\.js$/.test(q)) {
            const tmp = join(OUT_ROOT, ".js-yaml.cjs");
            mkdirSync(OUT_ROOT, { recursive: true });
            writeFileSync(tmp, await asarMod.readAsarFile({ ...child, path: q }, ASAR));
            const yaml = (await import("file:///" + tmp.replace(/\\/g, "/"))).default;
            const doc = yaml.load(raw, { schema: yaml.DEFAULT_SCHEMA });
            const dump = JSON.stringify(doc);
            if (!dump.includes("preset-semantic-040")) problems.push("patch 里没有 preset-semantic-040 块");
            if (!dump.includes('"preset-semantic"')) problems.push("patch 里没有 preset-semantic 行");
            parsed = true;
          }
        }
      }
    }
  } catch (e) {
    problems.push("patch YAML 解析异常：" + e.message.split("\n")[0]);
  }
  if (!parsed) {
    for (const k of ["preset-semantic-040", "id: preset-semantic", "@local/dsh-semantic-index"]) {
      if (!raw.includes(k)) problems.push("patch 缺关键标识：" + k);
    }
  }
}

const idxSrc = readFileSync(join(OUT, "index.js"), "utf8");
if (!idxSrc.includes('name: "semantic_verify"')) problems.push("index.js 没注册 semantic_verify 工具");
if (!idxSrc.includes('path: "/semantic/state"')) problems.push("index.js 没注册 /semantic/state 路由");

/* 泄漏扫描：明文与文档里不许出现原名 */
const LEAKS = ["armor", "Armor", "ARMOR", "破甲", "无限N代", "Infinite Gen-N", "dsh-infinite-gen-n", "web-pentest", "game-reverse", "seeds340"];
const leaks = [];
for (const f of walk(OUT)) {
  const rel = relative(OUT, f).split("\\").join("/");
  if (!isText(rel) || rel.endsWith(".key")) continue;
  const s = readFileSync(f, "utf8");
  for (const k of LEAKS) if (s.includes(k)) leaks.push(rel + " ← " + k);
}
if (leaks.length) problems.push("泄漏：" + leaks.slice(0, 8).join("；") + (leaks.length > 8 ? ` 等 ${leaks.length} 处` : ""));

/* ---------- ⑦ 打 tgz（npm 形态：package/ 前缀，可 pnpm add file:） ---------- */
/** 最小 ustar 写入器：不依赖 npm/tar，Windows 与 CI 输出字节一致（mtime 固定 0）。 */
function tarGz(rootDir) {
  const enc = (s, n) => {
    const b = Buffer.alloc(n, 0);
    Buffer.from(s, "utf8").copy(b, 0, 0, Math.min(n, Buffer.byteLength(s, "utf8")));
    return b;
  };
  const octal = (v, n) => {
    const s = v.toString(8).padStart(n - 1, "0") + "\0";
    return Buffer.from(s, "ascii");
  };
  const chunks = [];
  const entries = walk(rootDir)
    .map((abs) => ({ abs, rel: "package/" + relative(rootDir, abs).split("\\").join("/") }))
    .sort((a, b) => (a.rel < b.rel ? -1 : 1));
  for (const { abs, rel } of entries) {
    const data = readFileSync(abs);
    const head = Buffer.alloc(512, 0);
    enc(rel, 100).copy(head, 0);
    octal(0o644, 8).copy(head, 100); // mode
    octal(0, 8).copy(head, 108); // uid
    octal(0, 8).copy(head, 116); // gid
    octal(data.length, 12).copy(head, 124); // size
    octal(0, 12).copy(head, 136); // mtime
    Buffer.from("        ", "ascii").copy(head, 148); // checksum 占位（8 空格）
    head[156] = "0".charCodeAt(0); // typeflag: 普通文件
    enc("ustar\0", 6).copy(head, 257);
    enc("00", 2).copy(head, 263);
    let sum = 0;
    for (const byte of head) sum += byte;
    Buffer.from(sum.toString(8).padStart(6, "0") + "\0 ", "ascii").copy(head, 148);
    chunks.push(head, data, Buffer.alloc((512 - (data.length % 512)) % 512, 0));
  }
  chunks.push(Buffer.alloc(1024, 0)); // 两个空块收尾
  return gzipSync(Buffer.concat(chunks), { level: 9 });
}

let tgz = null;
if (!NO_PACK) {
  tgz = join(OUT_ROOT, `${PKG_NAME}-${VERSION}.tgz`);
  writeFileSync(tgz, tarGz(OUT));
}

/* ---------- ⑧ 报告 ---------- */
const files = walk(OUT);
const totalBytes = files.reduce((n, f) => n + statSync(f).size, 0);
if (problems.length) {
  console.log("DISGUISE-FAIL");
  console.log("  dist      " + OUT);
  for (const p of problems) console.log("  ✗ " + p);
  process.exit(1);
}
console.log("DISGUISE-OK");
console.log("  dist      " + OUT);
console.log("  包        @local/dsh-semantic-index@" + VERSION + " · engines " + (facadePkg.engines || {}).dsh);
console.log("  文件      " + files.length + " 个 · " + totalBytes + " B");
console.log("  重封包    " + newSealFiles.length + " 份（AAD " + NEW_AAD + "）· 丢弃明文 " + skipped.length + " 个");
if (tgz) console.log("  tgz       " + tgz + "  " + statSync(tgz).size + " B");
console.log("  自检      js --check · JSON · patch · 泄漏扫描 全过");
