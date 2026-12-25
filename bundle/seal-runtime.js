/**
 * 文本资产读取层：git 树里放密文（<file>.sealed），运行时解密到内存。
 *
 * 优先级：存在 `<rel>.sealed` 就用密文（公开仓库的形态）；
 * 否则读明文（本地刚 clone 还没 `node tools/seal.mjs open` 的开发态）。
 * 两条路都失败就抛 —— 不静默返回空串，否则提示词会变成空 section，
 * 那种「装上了但没注入」比装不上更难查。
 */

import { existsSync, readFileSync } from "node:fs";
import { createDecipheriv } from "node:crypto";

const MAGIC = Buffer.from("SL01", "ascii");
const AAD_PREFIX = "armor2/v1/";

let cachedKey = null;

function key() {
  if (cachedKey) return cachedKey;
  const url = new URL("./seal.key", import.meta.url);
  if (!existsSync(url)) throw new Error("缺 bundle/seal.key：密文无法解（把仓库里的 seal.key 放回来，或 node tools/seal.mjs key 后重封）");
  const hex = readFileSync(url, "utf8").trim();
  if (!/^[0-9a-f]{64}$/.test(hex)) throw new Error("bundle/seal.key 不是 64 位 hex");
  cachedKey = Buffer.from(hex, "hex");
  return cachedKey;
}

export function unsealBuffer(sealed, rel) {
  if (sealed.length < 32 || !sealed.subarray(0, 4).equals(MAGIC)) throw new Error("不是 SL01 密文：" + rel);
  const iv = sealed.subarray(4, 16);
  const tag = sealed.subarray(16, 32);
  const ct = sealed.subarray(32);
  const d = createDecipheriv("aes-256-gcm", key(), iv);
  d.setAAD(Buffer.from(AAD_PREFIX + rel, "utf8"));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]);
}

/** rel 相对 bundle/，例如 "prompts/N2.md"。 */
export function readAsset(rel) {
  const sealed = new URL("./" + rel + ".sealed", import.meta.url);
  if (existsSync(sealed)) return unsealBuffer(readFileSync(sealed), rel);
  const plain = new URL("./" + rel, import.meta.url);
  if (existsSync(plain)) return readFileSync(plain);
  throw new Error("文本资产缺失（明文与密文都没有）：bundle/" + rel);
}

export const readAssetText = (rel) => readAsset(rel).toString("utf8");

export const assetExists = (rel) =>
  existsSync(new URL("./" + rel + ".sealed", import.meta.url)) || existsSync(new URL("./" + rel, import.meta.url));
