/**
 * 结构指纹（structural fingerprint）—— installed-parity 的「定位层」。
 *
 * 由来：installed-parity 原来比内容（sha256 全等），红了只给一句「不一致」，
 * 人要自己去二分哪个文件、哪一段 —— 于是实际使用中它被当成「环境问题」跳过。
 * 这里只收结构性元数据，让「不一致」变成「哪个阶段 / 哪个文件 / 第几字节」：
 *
 *   tuple = { stage, path, bytes, offset, sha8 }
 *     stage   repo / profile / tarball
 *     path    bundle 内的相对路径（tarball 侧是 package/ 之后的相对路径）
 *     bytes   长度（目录侧 = 文件大小；tarball 侧 = tar 头里声明的 size）
 *     offset  该文件数据在 tarball 内的起始偏移（非 tarball 侧恒 0）
 *     sha8    sha256 前 8 位，**仅用于定位与「同长不同内容」的提示**，不参与判等
 *
 * 判等是严的，分两档、都是硬失败（不许降级成警告）：
 *   size-drift     path + bytes 不等        —— 长度不同的漂移
 *   content-drift  bytes 相等但 sha256 不等 —— 同长度改写，最难发现的那一类
 * 结构指纹的职责是「让差异三秒定位」（阶段 / 路径 / 长度 / tar 内偏移 / 首差字节与行号）
 * 并给一条最小复现命令，不是用来放行。
 *
 * 这个文件不是判据：它在 test/lib/ 下，tools/test-all.mjs 的 readdirSync(TEST_DIR)
 * 不递归，所以既不会被当成一项判据跑，也不会进 test/ 的 43 个判据计数。
 * 只被 test/installed-parity.mjs 直接引用。
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import path from "node:path";

export const STAGES = ["repo", "profile", "tarball"];

const hex = (b) => "0x" + b.toString(16).padStart(2, "0");
const signed = (n) => (n > 0 ? "+" + n : String(n));

/** sha256 前 8 位：只用来目测「是不是同一份」，不参与判等。 */
export function sha8(buf) {
  if (!Buffer.isBuffer(buf)) return "-";
  return createHash("sha256").update(buf).digest("hex").slice(0, 8);
}

/** 把 --only 的值与指纹路径一起归一成 bundle 内的相对文件名。 */
export function normRel(p) {
  return String(p || "")
    .replace(/\\/g, "/")
    .trim()
    .replace(/^\.\//, "")
    .replace(/^bundle\//, "")
    .replace(/^package\//, "")
    .replace(/^\/+/, "");
}

/** 五元组。data 为 null 表示该阶段没有这个文件（bytes=null / sha8="-"）。 */
export function fpTuple(stage, rel, data, offset = 0) {
  const present = Buffer.isBuffer(data);
  return {
    stage,
    path: normRel(rel),
    bytes: present ? data.length : null,
    offset: present ? offset : 0,
    sha8: present ? sha8(data) : "-",
    present,
    data: present ? data : null,
  };
}

export const missingTuple = (stage, rel) => fpTuple(stage, rel, null);

/** 目录侧（repo / profile）取指纹：读不到就记「缺项」，不抛。 */
export function dirTuple(stage, dir, rel) {
  const abs = path.join(dir, rel);
  if (!existsSync(abs)) return missingTuple(stage, rel);
  try {
    return fpTuple(stage, rel, readFileSync(abs), 0);
  } catch {
    return missingTuple(stage, rel);
  }
}

/** 一行指纹，列宽固定，方便人眼对三行。 */
export function fpLine(t) {
  const b = t.bytes === null ? "MISSING" : String(t.bytes);
  return (
    `${String(t.stage).padEnd(7)} ${String(t.path).padEnd(16)} ` +
    `bytes=${b.padEnd(7)} offset=${String(t.offset).padEnd(7)} sha8=${t.sha8}`
  );
}

/**
 * tarball 索引：name → { stage, path, bytes, offset, sha8, data }。
 * 就是 npm pack 的 ustar 布局：512 头 + 数据 + 512 对齐，不解析 pax 扩展头
 * （本仓库的包由 npm pack 产出，长路径走 ustar 的 prefix 字段，够用）。
 */
export function tarIndex(tgzPath) {
  const entries = new Map();
  if (!existsSync(tgzPath)) return { ok: false, why: "tarball 不存在", entries };
  let tar;
  try {
    tar = gunzipSync(readFileSync(tgzPath));
  } catch (e) {
    return { ok: false, why: "tarball 无法解压（半截文件？）：" + e.message, entries };
  }
  let off = 0;
  while (off + 512 <= tar.length) {
    const header = tar.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const name = header.subarray(0, 100).toString("utf8").replace(/\0[\s\S]*$/, "");
    const sizeRaw = header.subarray(124, 136).toString("ascii").replace(/\0[\s\S]*$/, "").trim();
    const size = parseInt(sizeRaw, 8) || 0;
    const dataStart = off + 512;
    if (name.startsWith("package/")) {
      const rel = normRel(name.slice("package/".length));
      entries.set(rel, fpTuple("tarball", rel, tar.subarray(dataStart, dataStart + size), dataStart));
    }
    off = dataStart + Math.ceil(size / 512) * 512;
  }
  return { ok: true, why: null, entries };
}

/** 首个不同的字节；一方先结束记 null（EOF）。完全相同返回 null。 */
export function firstDiff(left, right) {
  if (!Buffer.isBuffer(left) || !Buffer.isBuffer(right)) return null;
  const n = Math.min(left.length, right.length);
  for (let i = 0; i < n; i += 1) if (left[i] !== right[i]) return { at: i, a: left[i], b: right[i] };
  if (left.length === right.length) return null;
  return { at: n, a: n < left.length ? left[n] : null, b: n < right.length ? right[n] : null };
}

const lineAt = (buf, off) => {
  if (!Buffer.isBuffer(buf)) return 0;
  let n = 1;
  const end = Math.min(off, buf.length);
  for (let i = 0; i < end; i += 1) if (buf[i] === 0x0a) n += 1;
  return n;
};

/** 一行人类可读的「差在哪一段」：偏移 + 行号 + 两侧首差字节。 */
export function describeDiff(left, right, d, label = "repo/profile") {
  if (!d) return "同长度同内容";
  const line = lineAt(Buffer.isBuffer(left) ? left : right, d.at);
  const A = d.a === null ? "<EOF>" : hex(d.a);
  const B = d.b === null ? "<EOF>" : hex(d.b);
  return `首差 @ 字节 ${d.at}（第 ${line} 行）· ${label} 左 ${A} / 右 ${B}`;
}

/** 最小复现命令：可以直接复制运行，只比这一个文件。 */
export function minRepro(rel) {
  return rel
    ? `node test/installed-parity.mjs --explain --only=bundle/${normRel(rel)}`
    : "node test/installed-parity.mjs --explain";
}

/**
 * 三方结构差分。
 *
 * rows   每条 fpTuple（每个文件 3 条：repo / profile / tarball）
 * rels   要比的文件（相对 bundle 的路径）
 * opts.shape  只查存在性、不判字节的文件集合（package.json 这种「安装形态」产物）
 *
 * 返回 { fails }：每条带 stage / path / kind / msg（有 data 时再带 a/b/diff/label，
 * --explain 用它算首差字节与行号）。kind ∈ missing / size-drift / content-drift。
 */
export function diffStages(rows, rels, opts = {}) {
  const shape = opts.shape || new Set();
  const byStage = new Map();
  for (const t of rows) {
    if (!byStage.has(t.stage)) byStage.set(t.stage, new Map());
    byStage.get(t.stage).set(t.path, t);
  }
  const get = (stage, rel) =>
    (byStage.get(stage) || new Map()).get(normRel(rel)) || missingTuple(stage, rel);

  const fails = [];

  for (const rel of rels) {
    const key = normRel(rel);
    const repo = get("repo", key);
    const prof = get("profile", key);
    const tar = get("tarball", key);

    if (!repo.present) {
      fails.push({ stage: "repo", path: key, kind: "missing", msg: `仓库缺 bundle/${key}（判据无从比）` });
      continue;
    }

    // 安装形态文件（package.json）字节数天然三方不同：安装器 / build-matrix 会改写
    // engines.dsh / compat.tested / dsh.variants。只查存在性，内容交给 audit() 的字段级比较。
    const isShape = shape.has(key);

    // repo ↔ profile。
    if (!prof.present) {
      fails.push({ stage: "profile", path: key, kind: "missing", msg: `安装态缺 ${key}` });
    } else if (isShape) {
      // 形态文件不判字节、也不给同长提示（长度差异是设计内的）。
    } else if (prof.bytes !== repo.bytes) {
      fails.push({
        stage: "profile",
        path: key,
        kind: "size-drift",
        msg: `安装态 ${prof.bytes} B ≠ 仓库 ${repo.bytes} B（差 ${signed(prof.bytes - repo.bytes)} B）`,
        a: repo.data,
        b: prof.data,
        diff: firstDiff(repo.data, prof.data),
        label: "repo/profile",
      });
    } else if (prof.sha8 !== repo.sha8) {
      // 同长度但内容不同：最难发现的一类漂移，硬失败。
      fails.push({
        stage: "profile",
        path: key,
        kind: "content-drift",
        msg: `安装态与仓库同长 ${prof.bytes} B 但 sha256 不同（sha8 ${repo.sha8} ≠ ${prof.sha8}）`,
        a: repo.data,
        b: prof.data,
        diff: firstDiff(repo.data, prof.data),
        label: "repo/profile",
      });
    }

    if (!tar.present) {
      fails.push({
        stage: "tarball",
        path: key,
        kind: "missing",
        msg: `tarball 内没有 package/${key}（打包过时或缺项）`,
      });
      continue;
    }
    if (isShape) continue;

    if (tar.bytes !== repo.bytes) {
      fails.push({
        stage: "tarball",
        path: key,
        kind: "size-drift",
        msg:
          `tarball ${tar.bytes} B ≠ 仓库 ${repo.bytes} B（差 ${signed(tar.bytes - repo.bytes)} B）` +
          ` · tar 内偏移 ${tar.offset}`,
        a: repo.data,
        b: tar.data,
        diff: firstDiff(repo.data, tar.data),
        label: "repo/tarball",
      });
    } else if (tar.sha8 !== repo.sha8) {
      fails.push({
        stage: "tarball",
        path: key,
        kind: "content-drift",
        msg:
          `tarball 与仓库同长 ${tar.bytes} B 但 sha256 不同（sha8 ${repo.sha8} ≠ ${tar.sha8}）` +
          ` · tar 内偏移 ${tar.offset}`,
        a: repo.data,
        b: tar.data,
        diff: firstDiff(repo.data, tar.data),
        label: "repo/tarball",
      });
    }
  }

  return { fails };
}
