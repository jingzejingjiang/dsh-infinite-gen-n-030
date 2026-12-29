#!/usr/bin/env node
/**
 * 「装上 ≠ 跑上」这条判据必须 fail-closed。
 *
 * 背景：memory-vs-disk 是唯一能区分「磁盘上有新包」与「内存里跑的是新包」的检查 ——
 * 面板显示的一切都来自模块顶层常量，装了没重启时那些常量还是旧的。
 * 但它的实现原来是 `pass: (!disk || disk === state.version)`：磁盘读不到就放行。
 * 实测给 package.json 加一个 UTF-8 BOM，或把 version 清成空串，这条仍然 pass。
 * 也就是说：恰恰在「包坏了」的时候，唯一能发现包坏了的判据失声。
 *
 * 判据：
 *   1 正常 package.json → ok:true 且版本等于文件里的值
 *   2 带 BOM → ok:false（不是 ok:true + 空版本）
 *   3 version 为空串 / 非语义化 → ok:false
 *   4 version 是数字（不是字符串）→ ok:false
 *   5 package.json 缺失 → ok:false
 *   6 源码里 memory-vs-disk 与 audit 两条判据必须是 fail-closed 形状
 *   7 audit 写盘失败时 state.audit.failed 必须 > 0（否则面板上 audit 项照样绿）
 *
 * 用法：node test/disk-version.mjs
 */

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const BUNDLE = fileURLToPath(new URL("../bundle/", import.meta.url));
const results = [];
const check = (name, fn) => {
  try {
    fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, detail: String((error && error.message) || error) });
  }
};
const assert = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

/** 把 bundle 复制到临时目录并按需改 package.json，然后导入那份副本。 */
async function loadWith(mutate) {
  const dir = mkdtempSync(join(tmpdir(), "armor2-diskver-"));
  const sub = join(dir, "pkg");
  cpSync(BUNDLE, sub, { recursive: true });
  const pkg = join(sub, "package.json");
  const before = readFileSync(pkg, "utf8");
  const after = mutate(before, pkg);
  if (after === null) {
    // 删掉 pkg/package.json 后，Node 需要祖先目录声明 "type":"module" 才能把 pkg/index.js 当 ESM 载入；
    // diskVersion() 只读 import.meta.url 同级 ./package.json，所以依然命中“文件缺失”。
    writeFileSync(join(dir, "package.json"), '{"type":"module"}\n', "utf8");
    rmSync(pkg, { force: true });
  } else if (after !== undefined) {
    writeFileSync(pkg, after, "utf8");
  }
  const mod = await import(pathToFileURL(join(sub, "index.js")).href + "?dv=" + Date.now() + Math.random());
  return { mod, dir, before };
}

/* 1 正常 */
{
  const { mod, dir, before } = await loadWith(() => undefined);
  const want = String(JSON.parse(before).version);
  const got = mod.__diag.diskVersion();
  check("1 正常 package.json → ok:true 且版本一致", () => {
    assert(got.ok === true, "ok 不是 true：" + JSON.stringify(got));
    assert(got.version === want, "版本不一致：" + got.version + " ≠ " + want);
  });
  rmSync(dir, { recursive: true, force: true });
}

/* 2 BOM */
{
  const { mod, dir } = await loadWith((raw) => "\ufeff" + raw);
  const got = mod.__diag.diskVersion();
  check("2 带 BOM → ok:false（不许当成通过）", () => {
    assert(got.ok === false, "带 BOM 竟然 ok:true：" + JSON.stringify(got));
    assert(/BOM|解析失败/.test(String(got.error)), "错误原因没写清楚：" + got.error);
  });
  rmSync(dir, { recursive: true, force: true });
}

/* 3 version 为空 */
{
  const { mod, dir } = await loadWith((raw) => {
    const o = JSON.parse(raw);
    o.version = "";
    return JSON.stringify(o, null, 2);
  });
  const got = mod.__diag.diskVersion();
  check("3 version 为空串 → ok:false", () => {
    assert(got.ok === false, "空版本竟然 ok:true：" + JSON.stringify(got));
  });
  rmSync(dir, { recursive: true, force: true });
}

/* 4 version 不是语义化字符串 */
{
  const { mod, dir } = await loadWith((raw) => {
    const o = JSON.parse(raw);
    o.version = 3216;
    return JSON.stringify(o, null, 2);
  });
  const got = mod.__diag.diskVersion();
  check("4 version 是数字 → ok:false", () => {
    assert(got.ok === false, "数字版本竟然 ok:true：" + JSON.stringify(got));
  });
  rmSync(dir, { recursive: true, force: true });
}

/* 5 文件缺失 */
{
  const { mod, dir } = await loadWith(() => null);
  const got = mod.__diag.diskVersion();
  check("5 package.json 缺失 → ok:false", () => {
    assert(got.ok === false, "缺文件竟然 ok:true：" + JSON.stringify(got));
  });
  rmSync(dir, { recursive: true, force: true });
}

/* 6 源码形状：两条判据都必须是 fail-closed */
{
  const src = readFileSync(join(BUNDLE, "index.js"), "utf8");
  check("6 memory-vs-disk 与 audit 判据是 fail-closed 形状", () => {
    assert(!/return !disk \|\| disk === state\.version/.test(src), "memory-vs-disk 又退回 fail-open（!disk || …）");
    assert(src.includes("return d.ok ? d.version === state.version : false;"), "memory-vs-disk 不是 fail-closed");
    assert(!/name: "audit",\n\s+pass: true,/.test(src), "audit 判据又退回 pass:true");
    assert(src.includes("pass: state.audit.on ? !(state.audit.failed > 0) : true,"), "audit 判据没按 failed 判红");
  });
}

/* 7 audit 写盘失败要留痕（把 DSH_HOME 指到不可创建的位置） */
{
  const badHome = join(tmpdir(), "armor2-nope-" + Date.now() + ".file");
  writeFileSync(badHome, "x", "utf8");
  process.env.DSH_HOME = badHome;
  const dir = mkdtempSync(join(tmpdir(), "armor2-auditfail-"));
  cpSync(BUNDLE, dir, { recursive: true });
  const mod = await import(pathToFileURL(join(dir, "index.js")).href + "?af=" + Date.now());
  // 直接用档位切换触发一次审计：它一定会调 audit("tier", …)，不依赖 webServer 等宿主服务。
  mod.__tier.applyTierRuntime("extreme");
  check("7 audit 写盘失败 → state.audit.failed > 0", () => {
    const st = mod.__diag.state.audit;
    assert(st.failed > 0, "failed 没累加（" + JSON.stringify(st) + "）");
    assert(typeof st.error === "string" && st.error.length > 0, "error 没落：" + st.error);
  });
  rmSync(dir, { recursive: true, force: true });
  rmSync(badHome, { force: true });
}

const failed = results.filter((r) => !r.ok);
for (const r of results) {
  if (r.ok) console.log("  ok   " + r.name);
  else console.log("  FAIL " + r.name + " :: " + r.detail);
}
console.log("");
if (failed.length) {
  console.log("DISK-VERSION-FAIL " + failed.length + " 项未过");
  process.exit(1);
}
console.log("DISK-VERSION-OK（" + results.length + " 项：版本读不到 / 空 / 非语义化 / 缺文件 都判红，audit 失败留痕）");
