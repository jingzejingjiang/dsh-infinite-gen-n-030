#!/usr/bin/env node
/**
 * engines.dsh 一宿主一版本判据。
 *
 * 约定（v3.13.0 起）：**一个 DSH 版本对应一个插件版本**。
 * engines.dsh 写精确版本串（如 "0.3.0-rc.4"），不是区间、不是通配。
 * 宿主换版本时装载器直接以 incompatible-version 拒绝，而不是「装上了但功能少一块」。
 * 不再维护跨版本兼容声明，多余版本一律删除。
 *
 * 判据：
 *   1 engines.dsh 是精确版本串（无 * / > < = ^ ~ x || 空格）
 *   2 该串自满足（semver.satisfies(engines, engines, {includePrerelease:true})）
 *   3 除它自己以外，所有探测版本都**不**满足 —— 证明范围没有漏宽
 *   4 dsh.compat.policy === "one-dsh-version"
 *   5 dsh.compat.tested 恰好 1 条，且等于 engines.dsh
 *   6 engines.dsh 等于宿主实物版本（从 app.asar 的 dsh-base 读），声明钉在实测上
 *   7 非空串（宿主 satisfies 前置 range.trim() !== ""）
 *
 * 反向验证内建：--self-test 用 6 组假 manifest 断言判据两个方向都会响
 * （该红的红：通配 / 区间 / tested 多条 / policy 旧值 / 与宿主不符）。
 *
 * 用法：
 *   node test/engines-all.mjs
 *   node test/engines-all.mjs --self-test
 *   ARMOR2_DSH_ASAR=<path> node test/engines-all.mjs     （或 DSH_APP_ASAR=<path>）
 */

import { readFileSync, existsSync, mkdirSync, writeFileSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveAsar } from "../tools/asar-index.mjs";

const BUNDLE = fileURLToPath(new URL("../bundle/", import.meta.url));
// 宿主 asar：ARMOR2_DSH_ASAR 覆盖本判据，其余情况走宿主探测（DSH_APP_ASAR → 常见安装位置）。
const ASAR = process.env.ARMOR2_DSH_ASAR || resolveAsar();

/** 探测版本：低于目标线的、rc 线全体、正式版、未来版。 */
const PROBE_VERSIONS = [
  "0.1.0",
  "0.2.9",
  "0.3.0-alpha.1",
  "0.3.0-rc.1",
  "0.3.0-rc.2",
  "0.3.0-rc.3",
  "0.3.0-rc.4",
  "0.3.0-rc.5",
  "0.3.0",
  "0.4.0-alpha.1",
  "0.4.0-alpha.2",
  "0.4.0-alpha.3",
  "0.4.0-rc.1",
  "0.4.0-rc.2",
  "0.4.1-alpha.1",
  "0.4.1",
  "0.4.0",
  "1.0.0",
];

/** 精确版本串：x.y.z 或 x.y.z-<prerelease>，不含任何范围语法。 */
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * 许可的 engines.dsh 形态（v3.16.3 起）：
 *   "0.3.0-rc.5"                                  单版本
 *   "0.3.0-rc.4 || 0.3.0-rc.5"                    同一条宿主线内的两个版本
 *   "0.3.0-rc.4 || 0.3.0-rc.5 || 0.4.0-alpha.1"   两线三版本（现状）
 *
 * 仍禁止 * / ^ / ~ / 开区间 / 四版本以上。上限提到 3 是因为 0.4.0-alpha.1 引入了
 * 第二条宿主线（cordis 跨 minor + roster 变化），它不是「再堆一个 rc」而是独立一条，
 * 用同一份 cordis.patch.yml 的双块（`!!js` 探针在运行期按宿主版本二选一）承载。三版本都必须实测过。
 *
 * 返回拆出来的版本数组；不合法返回 null。
 */
// 注意：这个上限只约束 bundle/package.json 的**源声明**（一宿主一线、最多三版、都得真跑过）。
// 多版本单包与安装器打出来的包不受它限制：它们的 engines.dsh 必须覆盖全部变体（当前 10 个），
// 因为装载器在变体合并之前就判 engines —— 少写一条，那个宿主的变体就永远用不上。
export const MAX_ENGINES_VERSIONS = 3;

/**
 * 两种合法形态：
 *   宿主线范围  ">=0.3.0-rc.5 <0.5.0"      上下端点都必须是精确版本
 *   精确串      "0.3.0-rc.5 || 0.4.0-rc.1"  （不超过 MAX_ENGINES_VERSIONS 条）
 * 通配星号、脱字符、波浪号、单边开区间一律拒。
 */
const RANGE = /^>=\s*(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\s+<\s*(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

function parseDeclared(engines) {
  const raw = String(engines).trim();
  const r = raw.match(RANGE);
  if (r) return { kind: "range", text: raw, lower: r[1], upper: r[2] };
  const parts = raw
    .split("||")
    .map((x) => x.trim())
    .filter(Boolean);
  if (parts.length === 0 || parts.length > MAX_ENGINES_VERSIONS) return null;
  for (const p of parts) if (!EXACT_VERSION.test(p)) return null;
  return { kind: "exact", text: raw, listed: parts };
}

/** 宿主实物版本：app.asar 里 dsh-base 的 package.json。每次真读，不走缓存。 */
async function readHostVersion() {
  try {
    const { readAsarPackages, readAsarFile } = await import(
      pathToFileURL(path.join(BUNDLE, "..", "tools", "asar-index.mjs")).href
    );
    const { files } = await readAsarPackages(ASAR);
    const stack = [{ node: { files }, prefix: "" }];
    let hit = null;
    while (stack.length && !hit) {
      const { node, prefix } = stack.pop();
      for (const [k, c] of Object.entries(node.files || {})) {
        const q = prefix + "/" + k;
        if (c.files) stack.push({ node: c, prefix: q });
        else if (q === "/dsh/node_modules/@deepseek-ai/dsh-base/package.json") hit = { path: q, size: c.size, offset: c.offset };
      }
    }
    if (!hit) return null;
    const raw = await readAsarFile(hit, ASAR);
    const text = Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw);
    return JSON.parse(text).version || null;
  } catch {
    return null;
  }
}

/** 从宿主 asar 里提取 semver 与宿主版本（带 mtime 缓存）。 */
async function loadHostSemver() {
  if (!existsSync(ASAR)) return { ok: false, why: "宿主 asar 不存在：" + ASAR };
  const cacheKey = String(statSync(ASAR).mtimeMs).replace(/\D/g, "");
  const cacheDir = path.join(tmpdir(), "armor2-semver-" + cacheKey);
  const entry = path.join(cacheDir, "index.js");
  if (existsSync(entry)) {
    try {
      const req = createRequire(entry);
      return { ok: true, semver: req(entry), hostVersion: await readHostVersion() };
    } catch (e) {
      return { ok: false, why: "缓存 semver require 失败：" + e.message };
    }
  }
  try {
    const { readAsarPackages, readAsarFile } = await import(
      pathToFileURL(path.join(BUNDLE, "..", "tools", "asar-index.mjs")).href
    );
    const { files } = await readAsarPackages(ASAR);
    const list = [];
    const walk = (n, p) => {
      for (const [k, c] of Object.entries(n.files || {})) {
        const q = p + "/" + k;
        if (c.files) walk(c, q);
        else list.push({ path: q, size: c.size, offset: c.offset });
      }
    };
    walk({ files }, "");
    const prefix = "/dsh/node_modules/semver/";
    const entries = list.filter((e) => e.path.startsWith(prefix));
    if (!entries.length) return { ok: false, why: "宿主 asar 里没有 /dsh/node_modules/semver" };
    mkdirSync(cacheDir, { recursive: true });
    for (const e of entries) {
      const rel = e.path.slice(prefix.length);
      if (rel.startsWith("node_modules/")) continue;
      const dest = path.join(cacheDir, rel);
      mkdirSync(path.dirname(dest), { recursive: true });
      writeFileSync(dest, await readAsarFile(e, ASAR));
    }
    const req = createRequire(entry);
    return { ok: true, semver: req(entry), hostVersion: await readHostVersion() };
  } catch (e) {
    return { ok: false, why: "提取 semver 失败：" + e.message };
  }
}

/**
 * 纯函数判据：给 manifest、semver、宿主版本、矩阵宿主清单，返回失败项。
 * self-test 直接喂假 manifest / 假宿主清单。
 */
function audit(manifest, semver, hostVersion, hosts = []) {
  const fails = [];
  const engines = manifest.engines && manifest.engines.dsh;

  if (typeof engines !== "string") {
    fails.push("engines.dsh 不是字符串（宿主会抛 Plugin manifest engines.dsh must be a string）");
    return fails;
  }
  if (engines.trim() === "") {
    fails.push('engines.dsh 是空串：宿主前置 range.trim() !== "" 判 unmet，等于全部拒绝');
    return fails;
  }
  const decl = parseDeclared(engines);
  if (!decl) {
    fails.push(
      `engines.dsh = "${engines}" 形态非法：只接受「>=x.y.z[-pre] <a.b.c」（宿主线范围，两端都精确版）` +
        `或「x.y.z[-pre] || x.y.z[-pre]」（不超过 ${MAX_ENGINES_VERSIONS} 条精确版）；不写星号/脱字符/波浪号/单边开区间`,
    );
    return fails;
  }
  const compat = manifest.dsh && manifest.dsh.compat;
  const sat = (v) => {
    try {
      return semver.satisfies(v, engines, { includePrerelease: true });
    } catch (e) {
      fails.push(`semver.satisfies("${v}", "${engines}") 抛错：${e.message}`);
      return false;
    }
  };

  if (decl.kind === "range") {
    // 范围形态：宿主实物、矩阵每一版都必须落在范围内；下一条宿主线必须被拒。
    if (!compat || compat.policy !== "host-line") fails.push('宿主线范围形态下 dsh.compat.policy 必须是 "host-line"');
    if (hostVersion && !sat(hostVersion)) {
      fails.push(`宿主实物 ${hostVersion} 不满足 "${engines}"：装上去会被装载器 disable`);
    }
    for (const h of hosts) if (!sat(h)) fails.push(`matrix 里的 ${h} 不满足 "${engines}"（按版包/变体会装不上）`);
    for (const v of ["0.5.0", "1.0.0"]) {
      if (sat(v)) fails.push(`"${engines}" 漏宽到下一线：${v} 也满足（跨 minor 的 cordis 契约面没验证过）`);
    }
    if (!Array.isArray(compat && compat.tested) || !compat.tested.length) {
      fails.push("dsh.compat.tested 必须是数组且至少一条（实测清单是范围的依据）");
    } else {
      const outside = compat.tested.filter((v) => !sat(v));
      if (outside.length) fails.push(`compat.tested 里有不满足范围的版本：${outside.join(", ")}`);
      const phantom = compat.tested.filter((v) => hosts.length && !hosts.includes(v));
      if (phantom.length) fails.push(`compat.tested 里有矩阵外版本：${phantom.join(", ")}`);
    }
    return fails;
  }

  const listed = decl.listed;

  // 自满足：逐个列出的版本去 satisfy 整条 range。
  // 注意不能写 satisfies(engines, engines) —— semver 的 || 是 OR，把整串当版本号喂进
  // satisfies 必然 false（"0.3.0-rc.4 || 0.3.0-rc.5" 不是合法版本号）。
  for (const v of listed) {
    let ok;
    try {
      ok = semver.satisfies(v, engines, { includePrerelease: true });
    } catch (e) {
      fails.push(`semver.satisfies("${v}", "${engines}") 抛错：${e.message}`);
      continue;
    }
    if (!ok) fails.push(`engines.dsh = "${engines}" 里列出的 "${v}" 自己都不满足（宿主会拒绝加载）`);
  }

  // 幽灵版本：声明里写一个从不存在的宿主（如 0.4.0-rc.99），探针表里没有它 → 上面那圈
  // 「其余探测版本全被拒」照样全绿，而装机时永远不会有人命中这一项。
  // 所以声明必须与 matrix/hosts.json 对表 —— 那才是「这台机器上真能装上」的集合。
  for (const v of listed) {
    if (!hosts.length) {
      fails.push("读不到 matrix/hosts.json 的宿主清单：无法核对 engines.dsh 声明的版本是否真实存在");
      break;
    }
    if (!hosts.includes(v)) {
      fails.push(
        'engines.dsh 声明的 "' + v + '" 不在 matrix/hosts.json 里（幽灵版本：' +
          "探针永远拒绝它，装机时也不会有人命中）",
      );
    }
  }

  for (const v of PROBE_VERSIONS) {
    if (listed.includes(v)) continue;
    let ok;
    try {
      ok = semver.satisfies(v, engines, { includePrerelease: true });
    } catch (e) {
      fails.push(`semver.satisfies("${v}", "${engines}") 抛错：${e.message}`);
      continue;
    }
    if (ok) fails.push(`DSH ${v} 也满足 "${engines}"：范围漏宽，做不到一宿主一版本`);
  }

  if (!compat || compat.policy !== "one-dsh-version") {
    fails.push('精确串形态下 dsh.compat.policy 必须是 "one-dsh-version"');
  }
  if (!compat || !Array.isArray(compat.tested)) {
    fails.push("dsh.compat.tested 不是数组");
  } else if (compat.tested.length !== listed.length) {
    fails.push(
      "dsh.compat.tested 必须与 engines.dsh 列出的版本一一对应（" +
        listed.length +
        " 条），实际 " +
        compat.tested.length +
        " 条：" +
        compat.tested.join(",")
    );
  } else {
    const sortedTested = [...compat.tested].sort();
    const sortedListed = [...listed].sort();
    if (sortedTested.join(",") !== sortedListed.join(",")) {
      fails.push(
        "dsh.compat.tested = [" +
          compat.tested.join(",") +
          "] 与 engines.dsh 拆出的 [" +
          listed.join(",") +
          "] 不一致"
      );
    }
  }

  if (!hostVersion) {
    fails.push("读不到宿主实物版本（app.asar 里的 dsh-base），声明无法钉到实测");
  } else if (!listed.includes(hostVersion)) {
    fails.push(
      `宿主实物 ${hostVersion} 不在 engines.dsh 列出的 [${listed.join(",")}] 里：要么补测这个版本并加进声明，要么别装`
    );
  }
  return fails;
}

const argv = process.argv.slice(2);

if (argv.includes("--self-test")) {
  const hostSemver = await loadHostSemver();
  if (!hostSemver.ok) {
    console.error("SELF-TEST 无法进行：" + hostSemver.why);
    process.exit(1);
  }
  const semver = hostSemver.semver;
  const base = JSON.parse(readFileSync(path.join(BUNDLE, "package.json"), "utf8"));
  const target = base.engines.dsh;
  const decl = parseDeclared(target);
  const matrixHostsForSelfTest = (() => {
    try {
      const doc = JSON.parse(readFileSync(path.join(BUNDLE, "..", "matrix", "hosts.json"), "utf8"));
      return (doc.versions || []).map((v) => v && v.host).filter(Boolean);
    } catch {
      return [];
    }
  })();
  const targetList = decl
    ? decl.kind === "range"
      ? PROBE_VERSIONS.filter((v) => { try { return semver.satisfies(v, target, { includePrerelease: true }); } catch { return false; } }).filter((v) => matrixHostsForSelfTest.includes(v))
      : decl.listed
    : matrixHostsForSelfTest;
  const hostNow = targetList[targetList.length - 1];
  const policyNow = decl && decl.kind === "range" ? "host-line" : "one-dsh-version";
  const mk = (engines, policy, tested) => ({
    ...base,
    engines: { dsh: engines },
    dsh: { ...base.dsh, compat: { policy, tested } },
  });
  const extra = decl && decl.kind === "range"
    ? { name: "范围漏宽到下一线（上界 0.6.0）", want: 1, m: mk(">=0.3.0-alpha.1 <0.6.0", "host-line", targetList), host: hostNow }
    : { name: "声明里有幽灵宿主（矩阵里不存在）", want: 1, m: mk(hostNow + " || 0.4.0-rc.99", "one-dsh-version", [hostNow, "0.4.0-rc.99"]), host: hostNow };
  const cases = [
    { name: `当前声明 ${target} + tested ${targetList.length} 条 + policy ${policyNow}`, want: 0, m: mk(target, policyNow, targetList), host: hostNow },
    { name: '"*" 通配', want: 1, m: mk("*", policyNow, targetList), host: hostNow },
    { name: '">=0.3.0-rc.2" 单边开区间', want: 1, m: mk(">=0.3.0-rc.2", policyNow, targetList), host: hostNow },
    { name: '"^0.3.0-rc.4" 脱字符', want: 1, m: mk("^0.3.0-rc.4", policyNow, targetList), host: hostNow },
    { name: "四版本 || 串联", want: 1, m: mk("0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5 || 0.4.0-alpha.1", "one-dsh-version", ["0.3.0-rc.3", "0.3.0-rc.4", "0.3.0-rc.5", "0.4.0-alpha.1"]), host: hostNow },
    { name: "tested 与声明不符", want: 1, m: mk(target, policyNow, ["0.2.9"]), host: hostNow },
    { name: "policy 写错", want: 1, m: mk(target, "all-dsh-versions", targetList), host: hostNow },
    { name: "宿主实物超出声明", want: 1, m: mk(target, policyNow, targetList), host: "0.5.0" },
    extra,
  ];
  let bad = 0;
  for (const c of cases) {
    const fails = audit(c.m, semver, c.host, matrixHostsForSelfTest);
    const ok = c.want === 0 ? fails.length === 0 : fails.length > 0;
    if (!ok) bad++;
    console.log(`  ${ok ? "✓" : "✗"}  ${c.name}：失败 ${fails.length} 项（期望${c.want === 0 ? "零失败" : "非零"}）${fails.length ? " · " + fails[0] : ""}`);
  }
  if (bad) {
    console.error(`\nENGINES-SELFTEST-FAIL（${bad}/${cases.length} 项判据不自洽）`);
    process.exit(1);
  }
  console.log(`\nENGINES-SELFTEST-OK（${cases.length} 项：该红的红，该绿的绿）`);
  process.exit(0);
}

const manifest = JSON.parse(readFileSync(path.join(BUNDLE, "package.json"), "utf8"));
const hostSemver = await loadHostSemver();
if (!hostSemver.ok) {
  console.error("  ✗  " + hostSemver.why);
  console.error("\nENGINES-FAIL（拿不到宿主 semver，无法验证一宿主一版本）");
  process.exit(1);
}

const matrixHosts = (() => {
  try {
    const doc = JSON.parse(readFileSync(path.join(BUNDLE, "..", "matrix", "hosts.json"), "utf8"));
    return (doc.versions || []).map((v) => v && v.host).filter(Boolean);
  } catch {
    return [];
  }
})();
const fails = audit(manifest, hostSemver.semver, hostSemver.hostVersion, matrixHosts);
console.log(`engines.dsh = "${manifest.engines && manifest.engines.dsh}"`);
console.log(`宿主实物    ${hostSemver.hostVersion || "（读不到）"}`);
console.log(`探测版本    ${PROBE_VERSIONS.join(" ")}\n`);

if (fails.length) {
  for (const f of fails) console.error("  ✗  " + f);
  console.error(`\nENGINES-FAIL（${fails.length} 项）`);
  process.exit(1);
}

// 绿行里的数必须是真算的：逐条数「范围内接受 / 范围外拒绝」。
const accepted = PROBE_VERSIONS.filter((v) => {
  try {
    return hostSemver.semver.satisfies(v, manifest.engines.dsh, { includePrerelease: true });
  } catch {
    return false;
  }
});
const rejected = PROBE_VERSIONS.filter((v) => !accepted.includes(v));
console.log(
  `ENGINES-OK（${manifest.engines.dsh}：接受 ${accepted.length} 个探测版本（${accepted.join(", ")}），拒绝 ${rejected.length} 个；matrix 全部落在范围内、下一条宿主线被拒）`,
);
