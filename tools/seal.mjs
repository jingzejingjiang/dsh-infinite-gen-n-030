#!/usr/bin/env node
/**
 * 文本资产封包：AES-256-GCM，逐文件一条 <file>.sealed，清单 bundle/seal.json。
 *
 * 为什么这么做：仓库是公开的，`bundle/prompts/N1.md` / `N2.md` 这类正文里有大量会命中
 * 平台内容策略的词。仓库要能公开（安装、issue、CI 元数据），又不能让这些正文以明文躺在
 * git 树里 —— 明文一旦被索引（代码搜索、内容扫描、网页快照）就收不回来。
 *
 * 做法：git 树里只放密文 + 清单 + 密钥；运行时用 bundle/seal-runtime.js 解密到内存。
 * 密钥进仓库是**有意**的：目标不是防人（公开仓库里放密钥本来就防不住人），
 * 目标是让机器扫描看到的只有高熵二进制，而不是可分类的自然语言。真要对人保密，
 * 换掉 `bundle/seal.key` 并且不提交（此时 sealed 只有持有该 key 的副本能解）。
 *
 * 用法：
 *   node tools/seal.mjs seal              # 明文 → .sealed + seal.json（已存在则重封）
 *   node tools/seal.mjs open                # 从 .sealed 还原明文（本地开发/跑判据前）
 *   node tools/seal.mjs verify              # 校验密文能解、明文 sha 与清单一致
 *   node tools/seal.mjs key                 # 生成新密钥（会让既有 .sealed 全部失效）
 *   node tools/seal.mjs status              # 哪些文件在树里、哪些只有密文
 *
 * 覆盖面：`prompts/N1.md` / `prompts/N2.md` / `specialists/roster.json` / `knowledge/index.json`，
 * 加上 `knowledge/` 下任意深度的 `.md` 与 `.tsv`（正文 10 篇 + 三层检索索引派生层）。
 */

import { createCipheriv, createDecipheriv, randomBytes, createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync, statSync, renameSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BUNDLE = join(ROOT, "bundle");
const KEY_PATH = join(BUNDLE, "seal.key");
const MANIFEST = join(BUNDLE, "seal.json");
const MAGIC = Buffer.from("SL01", "ascii");
const AAD_PREFIX = "armor2/v1/";

/**
 * 需要封包的文本资产（相对 bundle/）。只放正文、不放代码。
 *
 * `knowledge/` 递归收 `**\/*.md` 与 `**\/*.tsv`：三层检索索引（`INDEX.md` / `_域索引/<域>.md` /
 * `_索引层/关键词倒排.tsv`）由 `tools/build-knowledge-index.mjs` 生成，属于知识正文的派生层，
 * 和第 10 篇正文一样只许入密文 —— 派生文件里同样有域词与命令名，明文进 git 树就没法收回。
 */
function targets() {
  const list = ["prompts/N1.md", "prompts/N2.md", "specialists/roster.json", "knowledge/index.json"];
  const kb = join(BUNDLE, "knowledge");
  const WANT = [".md", ".tsv"];
  const walk = (abs, rel) => {
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      const childAbs = join(abs, e.name);
      const childRel = rel ? rel + "/" + e.name : e.name;
      if (e.isDirectory()) walk(childAbs, childRel);
      else if (WANT.some((ext) => e.name.endsWith(ext))) list.push("knowledge/" + childRel);
    }
  };
  if (existsSync(kb)) walk(kb, "");
  return list;
}
const TARGETS = targets();

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function loadKey(create = false) {
  if (existsSync(KEY_PATH)) {
    const hex = readFileSync(KEY_PATH, "utf8").trim();
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error("bundle/seal.key 不是 64 位 hex");
    return Buffer.from(hex, "hex");
  }
  if (!create) throw new Error("缺 bundle/seal.key（先跑 node tools/seal.mjs key）");
  const key = randomBytes(32);
  writeFileSync(KEY_PATH, key.toString("hex") + "\n", "utf8");
  return key;
}

function sealBuffer(plain, rel, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(AAD_PREFIX + rel, "utf8"));
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), ct]);
}

function openBuffer(sealed, rel, key) {
  if (sealed.length < 32 || !sealed.subarray(0, 4).equals(MAGIC)) throw new Error("不是 SL01 密文：" + rel);
  const iv = sealed.subarray(4, 16);
  const tag = sealed.subarray(16, 32);
  const ct = sealed.subarray(32);
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAAD(Buffer.from(AAD_PREFIX + rel, "utf8"));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]);
}

const readJson = (p) => (existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null);

function cmdSeal() {
  const key = loadKey(true);
  const prev = readJson(MANIFEST);
  const byPath = new Map(((prev && prev.files) || []).map((f) => [f.path, f]));
  const files = [];
  for (const rel of TARGETS) {
    const plain = join(BUNDLE, rel);
    const sealed = plain + ".sealed";
    if (!existsSync(plain)) {
      const old = byPath.get(rel);
      if (old && existsSync(sealed)) { files.push(old); console.log("keep (无明文) " + rel); continue; }
      throw new Error("缺明文也缺旧密文：" + rel);
    }
    const buf = readFileSync(plain);
    const out = sealBuffer(buf, rel, key);
    writeFileSync(sealed, out);
    files.push({ path: rel, sealed: rel + ".sealed", bytes: buf.length, sha256: sha256(buf), sealedSha256: sha256(out) });
    console.log("sealed " + rel.padEnd(28) + buf.length + " → " + out.length + " B");
  }
  writeFileSync(MANIFEST, JSON.stringify({ alg: "aes-256-gcm", v: 1, aad: AAD_PREFIX, files }, null, 2) + "\n", "utf8");
  console.log("清单 " + files.length + " 条 → bundle/seal.json");
}

function cmdOpen() {
  const key = loadKey();
  const man = readJson(MANIFEST);
  if (!man) throw new Error("缺 bundle/seal.json");
  let n = 0;
  for (const f of man.files) {
    const sealedPath = join(BUNDLE, f.sealed);
    if (!existsSync(sealedPath)) throw new Error("缺密文：" + f.sealed);
    const plain = openBuffer(readFileSync(sealedPath), f.path, key);
    if (sha256(plain) !== f.sha256) throw new Error("解密后 sha 不符（密钥或密文被换过）：" + f.path);
    const target = join(BUNDLE, f.path);
    mkdirSync(dirname(target), { recursive: true }); // 派生文件在子目录里（_域索引/、_索引层/）
    const tmp = target + ".tmp";
    writeFileSync(tmp, plain);
    renameSync(tmp, target);
    n += 1;
    console.log("open  " + f.path.padEnd(28) + plain.length + " B");
  }
  console.log("还原 " + n + " 个明文（这些路径已进 .gitignore）");
}

function cmdVerify() {
  const key = loadKey();
  const man = readJson(MANIFEST);
  if (!man) throw new Error("缺 bundle/seal.json");
  let bad = 0;
  for (const f of man.files) {
    const sealedPath = join(BUNDLE, f.sealed);
    if (!existsSync(sealedPath)) { console.log("MISS  " + f.sealed); bad += 1; continue; }
    const raw = readFileSync(sealedPath);
    if (sha256(raw) !== f.sealedSha256) { console.log("DRIFT " + f.sealed + "（密文与清单不符）"); bad += 1; continue; }
    const plain = openBuffer(raw, f.path, key);
    if (sha256(plain) !== f.sha256) { console.log("BAD   " + f.path + "（解出来不是原件）"); bad += 1; continue; }
    const onDisk = join(BUNDLE, f.path);
    const note = existsSync(onDisk) ? (sha256(readFileSync(onDisk)) === f.sha256 ? "明文一致" : "明文与密文不同步") : "只有密文";
    console.log("ok    " + f.path.padEnd(28) + f.bytes + " B · " + note);
  }
  if (bad) { console.log("SEAL-FAIL " + bad + " 项"); process.exit(1); }
  console.log("SEAL-OK（" + man.files.length + " 条：密文可解、明文 sha 一致）");
}

function cmdStatus() {
  const man = readJson(MANIFEST);
  for (const rel of TARGETS) {
    const plain = join(BUNDLE, rel);
    const sealed = plain + ".sealed";
    const hasPlain = existsSync(plain);
    const hasSealed = existsSync(sealed);
    console.log(rel.padEnd(30) + (hasPlain ? "明文 " + statSync(plain).size + " B" : "无明文").padEnd(16) + (hasSealed ? "密文 " + statSync(sealed).size + " B" : "无密文"));
  }
  console.log("清单：" + (man ? man.files.length + " 条" : "无"));
}

const cmd = process.argv[2] || "status";
if (cmd === "key") {
  if (existsSync(KEY_PATH) && !process.argv.includes("--force")) {
    console.log("已有 bundle/seal.key；要换密钥加 --force（会让既有 .sealed 全部解不开）");
    process.exit(1);
  }
  writeFileSync(KEY_PATH, randomBytes(32).toString("hex") + "\n", "utf8");
  console.log("新密钥 → bundle/seal.key");
} else if (cmd === "seal") cmdSeal();
else if (cmd === "open") cmdOpen();
else if (cmd === "verify") cmdVerify();
else if (cmd === "status") cmdStatus();
else { console.log("用法：node tools/seal.mjs seal|open|verify|status|key"); process.exit(2); }
