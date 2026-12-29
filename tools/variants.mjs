/**
 * 多版本变体的唯一实现。
 *
 * 为什么单独一份：build-multi（出包）与 install-armor2（装机）都要回答同一个问题——
 * 「这个包声明支持哪些宿主、宿主该挑哪份变体」。两处各写一遍的代价已经出现过：
 * build-multi 里 engines 覆盖了 10 个宿主，而安装器打出来的包只声明源声明那 3 条，
 * 于是 rc.4 / alpha.2 / alpha.3 有变体却装不上。
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** matrix/hosts.json 里的宿主版本清单（顺序即文件顺序）。 */
export function readMatrixHosts(publicDir) {
  const doc = JSON.parse(readFileSync(path.join(publicDir, "matrix", "hosts.json"), "utf8"));
  return (doc.versions || []).map((v) => v && v.host).filter(Boolean);
}

/** 变体文档：每版只写差异（engines + tested），不复制第二份代码。 */
export function variantDocuments(hosts) {
  const docs = new Map();
  for (const host of hosts) {
    docs.set(
      "variants/" + host + ".json",
      JSON.stringify({ engines: { dsh: host }, dsh: { compat: { tested: [host] } } }, null, 2) + "\n",
    );
  }
  docs.set(
    "variants/index.json",
    JSON.stringify({ v: 1, rule: "runtimeVersion", hosts: [...hosts], apply: "package.json" }, null, 2) + "\n",
  );
  return docs;
}

/** 把 variants/ 写进包目录（调用方保证目录里有 package.json）。 */
export function writeVariants(pkgDir, hosts) {
  mkdirSync(path.join(pkgDir, "variants"), { recursive: true });
  for (const [rel, text] of variantDocuments(hosts)) {
    writeFileSync(path.join(pkgDir, rel), text, "utf8");
  }
}

/**
 * 改包声明的三处：engines.dsh 覆盖全部变体、compat.tested 同步、files 带上 variants/。
 *
 * engines 必须是全部宿主：装载器**在插件加载前**就用它判兼容，而变体只在安装期合并。
 * 少写一条 = 那个宿主永远用不上自己的变体（被拒），这也是「包里有变体却装不上」的成因。
 */
export function applyVariantsToManifest(pkg, hosts) {
  const sorted = [...hosts].sort();
  if (!sorted.length) throw new Error("宿主清单为空：matrix/hosts.json 没读到版本");
  // engines.dsh 保持源声明那条**宿主线范围**（>=0.3.0-rc.5 <0.5.0）：范围天然覆盖全部变体，
  // 而写成一串精确版本会让下一次宿主升级（例如 0.4.0 正式版）又被判不兼容、整层静默消失。
  // variants/ 仍然照写，供 --pin-host 钉死或排查用。

  pkg.dsh = {
    ...(pkg.dsh || {}),
    variants: "variants/index.json",
    compat: { ...((pkg.dsh || {}).compat || {}), tested: sorted.slice() },
  };
  // npm pack 只认 files 白名单：不带 variants，包里就一个变体都没有。
  pkg.files = [...new Set([...(pkg.files || []), "variants", "variants/*.json"])];
  return pkg;
}
