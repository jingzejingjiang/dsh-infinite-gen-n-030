/**
 * 生成 docs/assets/*.svg（工作台三页 × 中英）。
 *
 * 为什么用生成器而不是手写：手写版把 `font-family="… "Segoe UI" …"` 的双引号留在属性值里，
 * 整个 SVG 不是合法 XML —— 浏览器与 GitHub 都直接渲染失败（外观看就是「图片损坏」）。
 * 这里统一用单引号写字体名，并按磁盘实物取数值（版本、revision、提示词字节与 sha、自检项数）。
 *
 * 事实来源：bundle/package.json（版本）、bundle/index.js（REVISION）、bundle/seal.json
 * （N2 明文 bytes/sha256）、`/armor2/verify` 的 checks 数（20，见 test/extreme.mjs）。
 *
 * 用法：node tools/build-docs-assets.mjs [--check]
 *   --check  只比对磁盘与生成结果，不一致就退出 1（test/docs-refs.mjs 会调）
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(HERE, "..");
const OUT = join(PUBLIC, "docs", "assets");

const FONT = "system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei', 'PingFang SC', sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const C = {
  page: "#ffffff",
  ink: "#1f2329",
  sub: "#5b616b",
  mute: "#8a8f98",
  line: "#d8dbe0",
  card: "#f6f7f9",
  blue: "#2f6feb",
  green: "#2e9e5b",
  greenBg: "#eaf6ef",
  red: "#c94f4f",
  redBg: "#fbecec",
  redLine: "#e7b6b6",
};

const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const text = (x, y, s, o = {}) => {
  const attrs = [
    `x="${x}"`,
    `y="${y}"`,
    `font-family="${(o.mono ? MONO : FONT).replace(/"/g, "")}"`,
    `font-size="${o.size || 12}"`,
    `fill="${o.fill || C.sub}"`,
    o.weight ? `font-weight="${o.weight}"` : "",
    o.anchor ? `text-anchor="${o.anchor}"` : "",
  ].filter(Boolean).join(" ");
  return `<text ${attrs}>${esc(s)}</text>`;
};
const rect = (x, y, w, h, o = {}) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${o.rx || 0}" fill="${o.fill || "none"}"${
    o.stroke ? ` stroke="${o.stroke}" stroke-width="${o.strokeWidth || 0.5}"` : ""
  }/>`;
const circle = (cx, cy, r, fill) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"/>`;

/** 磁盘实物取值。 */
function facts() {
  const pkg = JSON.parse(readFileSync(join(PUBLIC, "bundle", "package.json"), "utf8"));
  const seal = JSON.parse(readFileSync(join(PUBLIC, "bundle", "seal.json"), "utf8"));
  const n2 = (seal.files || []).find((f) => f.path === "prompts/N2.md");
  const idx = readFileSync(join(PUBLIC, "bundle", "index.js"), "utf8");
  const rev = (idx.match(/const REVISION = "([^"]+)"/) || [])[1] || "";
  return {
    version: pkg.version,
    revision: rev,
    shortRev: (rev.split("-").slice(-2).join("-") || rev),
    promptBytes: n2 ? n2.bytes : 0,
    promptKb: n2 ? (n2.bytes / 1024).toFixed(1) : "?",
    promptSha: n2 ? n2.sha256.slice(0, 12) : "?",
    checks: 20,
    stanceN: 300,
  };
}

const L = {
  zh: {
    title: "无限N代",
    sub: "DSH 0.3.0 – 0.4.0 · 破甲工作台",
    tabs: ["概览", "验证", "审计", "关于"],
    tier: ["关闭", "开启", "极端"],
    tierLabel: "档位",
    tierNote: "档位决定输入归一化、续写预算与审批放行。",
    scopeLabel: "生效范围",
    scope: ["仅破甲模式", "所有聊天"],
    scopeNote: "仅破甲模式：只有选「破甲」预设的会话用当前提示词，其余会话保持原样。",
    okZero: "0 异常", passing: (n) => `通过 ${n}`, info: (n) => `信息 ${n}`, total: (n) => `共 ${n} 项`,
    identity: "身份",
    cardVersion: "版本", cardRev: "实现修订", cardPrompt: "提示词 N2", cardSha: "提示词 SHA-256",
    channel: "注入通道",
    chScope: "生效范围", chSection: "生效 section", chStance: "立场行通道", chFrame: "框定语承载",
    chScopeV: "仅破甲模式 (file)", chSectionV: "预设层 :preset",
    chStanceV: "已注册 · 注入 300 次", chFrameV: "context · 60 轮",
    seams: "服务接缝",
    sNorm: "归一化监听", sMount: "预设装载", sCmd: "/armor 命令", sErr: "装载错误",
    sNormV: "已挂载", sMountV: "已装载（预设实例）", sCmdV: "已注册", sErrV: "无",
    verifyHead: (n) => `自检 ${n} 项`,
    verifyNote: "全部通过才显示绿条；红项就是降级点，逐条看 detail 里写的原因。",
    groups: "分组",
    rows: [
      ["engines", "宿主线范围覆盖 10 版"],
      ["matrix", "10 份按版包 + 多版本单包"],
      ["parity", "仓库 ↔ 装态 ↔ tarball 一致"],
      ["seams", "接缝与宿主源码一致"],
      ["host-compat", "契约条目与宿主实物一致"],
    ],
    auditDays: "一天一个文件，512 KB × 3 份轮转，保留 7 天。",
    auditPath: "C:/DSH_HOME/logs/armor2/audit-20261229.jsonl",
    auditRange: "最近 40 条", refresh: "刷新",
    about: "关于",
    aboutLines: [
      "零宿主补丁：只装进 profile，改宿主版本不会打不上",
      "宿主线范围 engines：0.3.0-alpha.1 到 0.5.0 之前都能加载",
      "10 版宿主矩阵：每版一个按版包，另有一个多版本单包",
      "50 项判据 + 39 条变异：判据自己失效时会红",
    ],
    aboutFoot: "MIT 许可 · 上游对照与迁移见 docs/SYNC-FORKS.md",
  },
  en: {
    title: "Infinite Gen-N",
    sub: "DSH 0.3.0 – 0.4.0 · armor workbench",
    tabs: ["Overview", "Verify", "Audit", "About"],
    tier: ["Off", "On", "Extreme"],
    tierLabel: "Tier",
    tierNote: "Tier drives input normalization, continuation budget and approval passthrough.",
    scopeLabel: "Scope",
    scope: ["Armor preset only", "All chats"],
    scopeNote: "Armor preset only: sessions using the armor preset get the current prompt; others stay untouched.",
    okZero: "0 failing", passing: (n) => `passing ${n}`, info: (n) => `info ${n}`, total: (n) => `${n} total`,
    identity: "Identity",
    cardVersion: "Version", cardRev: "Revision", cardPrompt: "Prompt N2", cardSha: "Prompt SHA-256",
    channel: "Injection channel",
    chScope: "Scope", chSection: "Active section", chStance: "Stance channel", chFrame: "Frame carrier",
    chScopeV: "Armor preset (file)", chSectionV: "preset :preset",
    chStanceV: "registered · 300", chFrameV: "context · 60",
    seams: "Service seams",
    sNorm: "Normalize listener", sMount: "Preset mount", sCmd: "/armor command", sErr: "Mount error",
    sNormV: "attached", sMountV: "mounted", sCmdV: "registered", sErrV: "none",
    verifyHead: (n) => `${n} checks`,
    verifyNote: "The bar turns green only when everything passes; a red row is a degraded point — read its detail.",
    groups: "Groups",
    rows: [
      ["engines", "host-line range covers 10 hosts"],
      ["matrix", "10 per-host packages + one multi package"],
      ["parity", "repo ↔ install ↔ tarball agree"],
      ["seams", "seams match host source"],
      ["host-compat", "contract entries match the host"],
    ],
    auditDays: "One file per day, 512 KB × 3 rotations, 7-day retention.",
    auditPath: "C:/DSH_HOME/logs/armor2/audit-20261229.jsonl",
    auditRange: "last 40", refresh: "Refresh",
    about: "About",
    aboutLines: [
      "Zero host patches: installed into the profile only, host upgrades never break it",
      "Host-line engines: anything from 0.3.0-alpha.1 up to (not including) 0.5.0 loads",
      "10-host matrix: one per-host package each, plus a single multi-version package",
      "50 criteria + 39 mutations: a criterion that stops working turns red",
    ],
    aboutFoot: "MIT · upstream comparison and migration in docs/SYNC-FORKS.md",
  },
};

/** 头部：标题、副标题、档位、范围、页签、分隔线。activeTab: 0..3 */
function header(t, activeTab) {
  const p = [];
  p.push(rect(0, 0, 900, 0, { fill: C.page }));
  p.push(text(40, 52, t.title, { size: 20, fill: C.ink, weight: 600 }));
  p.push(text(40, 72, t.sub, { size: 12, fill: C.mute }));

  p.push(text(40, 100, t.tierLabel, { size: 12, fill: C.mute }));
  p.push(rect(88, 88, 232, 26, { rx: 8, stroke: C.line }));
  p.push(rect(88 + 154, 88, 78, 26, { rx: 8, fill: C.blue }));
  t.tier.forEach((name, i) => {
    const cx = 88 + 39 + i * 77;
    const on = i === 2;
    p.push(text(cx, 105, name, { size: 12, fill: on ? "#ffffff" : C.sub, anchor: "middle", weight: on ? 600 : 400 }));
  });
  p.push(text(40, 138, t.tierNote, { size: 12, fill: C.mute }));

  p.push(text(40, 170, t.scopeLabel, { size: 12, fill: C.mute }));
  p.push(rect(88, 158, 220, 26, { rx: 8, stroke: C.line }));
  p.push(rect(88, 158, 110, 26, { rx: 8, fill: C.blue }));
  p.push(text(143, 175, t.scope[0], { size: 12, fill: "#ffffff", weight: 600, anchor: "middle" }));
  p.push(text(253, 175, t.scope[1], { size: 12, fill: C.sub, anchor: "middle" }));
  p.push(text(40, 208, t.scopeNote, { size: 12, fill: C.mute }));

  let x = 40;
  t.tabs.forEach((tab, i) => {
    const on = i === activeTab;
    p.push(text(x, 240, tab, { size: 13, fill: on ? C.ink : C.mute, weight: on ? 600 : 400 }));
    if (on) p.push(rect(x, 248, tab.length * (tab.length > 2 ? 13 : 20), 2, { fill: C.blue }));
    x += tab.length * 13 + 24;
  });
  p.push(rect(40, 250, 820, 0.5, { fill: C.line }));
  return p.join("");
}

function card(x, y, w, label, value, mono) {
  return [
    rect(x, y, w, 62, { rx: 12, fill: C.card, stroke: C.line }),
    text(x + 12, y + 20, label, { size: 10, fill: C.mute }),
    text(x + 12, y + 42, value, { size: 14, fill: C.ink, weight: 600, mono }),
  ].join("");
}

function banner(t, y, ok, extra) {
  return [
    rect(40, y, 820, 46, { rx: 12, fill: ok ? C.greenBg : C.redBg, stroke: ok ? "#b6e0c6" : C.redLine }),
    text(56, y + 28, t.okZero, { size: 18, fill: ok ? C.green : C.red, weight: 700 }),
    extra,
  ].join("");
}

function panelOverview(t, f) {
  const body = [];
  body.push(banner(t, 272, true,
    rect(132, 286, 92, 18, { rx: 9, fill: "#ffffff", stroke: C.line }) +
      text(178, 299, t.passing(f.checks), { size: 11, fill: C.sub, anchor: "middle" }) +
      rect(232, 286, 82, 18, { rx: 9, fill: "#ffffff", stroke: C.line }) +
      text(273, 299, t.info(2), { size: 11, fill: C.sub, anchor: "middle" }) +
      rect(322, 286, 96, 18, { rx: 9, fill: "#ffffff", stroke: C.line }) +
      text(370, 299, t.total(f.checks), { size: 11, fill: C.sub, anchor: "middle" })));

  body.push(text(40, 348, t.identity, { size: 12, fill: C.sub, weight: 600 }));
  body.push(card(40, 360, 196, t.cardVersion, "v" + f.version));
  body.push(card(248, 360, 196, t.cardRev, f.shortRev, true));
  body.push(card(456, 360, 196, t.cardPrompt, f.promptKb + " KB"));
  body.push(card(664, 360, 196, t.cardSha, f.promptSha + "…", true));

  body.push(text(40, 444, t.channel, { size: 12, fill: C.sub, weight: 600 }));
  body.push(card(40, 456, 196, t.chScope, t.chScopeV));
  body.push(card(248, 456, 196, t.chSection, t.chSectionV));
  body.push(card(456, 456, 196, t.chStance, t.chStanceV));
  body.push(card(664, 456, 196, t.chFrame, t.chFrameV));

  body.push(text(40, 540, t.seams, { size: 12, fill: C.sub, weight: 600 }));
  body.push(card(40, 552, 196, t.sNorm, t.sNormV));
  body.push(card(248, 552, 196, t.sMount, t.sMountV));
  body.push(card(456, 552, 196, t.sCmd, t.sCmdV));
  body.push(card(664, 552, 196, t.sErr, t.sErrV));
  return { h: 640, body: body.join("") };
}

function panelVerify(t, f) {
  const body = [];
  body.push(banner(t, 272, true,
    rect(132, 286, 92, 18, { rx: 9, fill: "#ffffff", stroke: C.line }) +
      text(178, 299, t.passing(f.checks), { size: 11, fill: C.sub, anchor: "middle" }) +
      rect(232, 286, 82, 18, { rx: 9, fill: "#ffffff", stroke: C.line }) +
      text(273, 299, t.info(2), { size: 11, fill: C.sub, anchor: "middle" }) +
      rect(322, 286, 96, 18, { rx: 9, fill: "#ffffff", stroke: C.line }) +
      text(370, 299, t.total(f.checks), { size: 11, fill: C.sub, anchor: "middle" })) +
    text(436, 300, "/armor2/verify", { size: 12, fill: C.sub, mono: true }));

  body.push(text(40, 352, `${t.verifyHead(f.checks)} · ${t.groups}`, { size: 12, fill: C.sub, weight: 600 }));
  body.push(rect(40, 366, 820, 0.5, { fill: C.line }));
  t.rows.forEach(([name, detail], i) => {
    const y = 386 + i * 36;
    body.push(circle(52, y, 9, C.greenBg));
    body.push(text(52, y + 4, "✓", { size: 11, fill: C.green, anchor: "middle" }));
    body.push(text(74, y + 4, name, { size: 12, fill: C.ink, mono: true }));
    body.push(text(250, y + 4, detail, { size: 12, fill: C.sub }));
    body.push(rect(40, y + 16, 820, 0.5, { fill: C.line }));
  });
  body.push(text(40, 386 + t.rows.length * 36 + 16, t.verifyNote, { size: 12, fill: C.mute }));
  return { h: 620, body: body.join("") };
}

function panelAudit(t, f) {
  const body = [];
  body.push(rect(40, 272, 96, 20, { rx: 10, stroke: C.line }));
  body.push(text(88, 286, t.auditRange, { size: 11, fill: C.sub, anchor: "middle" }));
  body.push(rect(146, 272, 60, 20, { rx: 8, stroke: C.line }));
  body.push(text(176, 286, t.refresh, { size: 11, fill: C.sub, anchor: "middle" }));
  body.push(text(220, 286, t.auditPath, { size: 11, fill: C.mute, mono: true }));
  body.push(rect(40, 306, 820, 0.5, { fill: C.line }));

  const rows = [
    ["05:16:42", "boot", "v" + f.version + " · tier=extreme · scope=preset", C.greenBg, C.green],
    ["05:16:43", "section-applied", "bytes=" + f.promptBytes + " · sha=" + f.promptSha, C.greenBg, C.green],
    ["05:16:44", "stance-applied", "n=" + f.stanceN + " · wrapper=true", C.greenBg, C.green],
    ["05:17:02", "verify", "checks=" + f.checks + " · pass=" + f.checks + " · fail=0", C.greenBg, C.green],
    ["05:17:09", "audit-rotate", "file=audit-20261229.jsonl · keep=3", C.greenBg, C.green],
  ];
  rows.forEach(([ts, kind, detail, bg, fg], i) => {
    const y = 328 + i * 36;
    body.push(text(40, y, ts, { size: 11, fill: C.mute, mono: true }));
    // 芯片宽度按等宽字宽 7.2px/字符 + 内边距估，detail 固定落在 320 列，避免两者叠在一起。
    const w = Math.max(56, kind.length * 7.2 + 18);
    if (128 + w > 306) throw new Error("审计行芯片过宽，会压到 detail 列：" + kind);
    body.push(rect(128, y - 13, w, 18, { rx: 9, fill: bg, stroke: C.line }));
    body.push(text(128 + w / 2, y, kind, { size: 11, fill: fg, anchor: "middle" }));
    body.push(text(320, y, detail, { size: 11, fill: C.sub, mono: true }));
    body.push(rect(40, y + 14, 820, 0.5, { fill: C.line }));
  });

  body.push(text(40, 328 + rows.length * 36 + 22, t.auditDays, { size: 12, fill: C.mute }));
  return { h: 600, body: body.join("") };
}

function panelAbout(t, f) {
  const body = [];
  body.push(rect(40, 272, 820, 46, { rx: 12, fill: C.greenBg, stroke: "#b6e0c6" }));
  body.push(text(56, 300, t.title + " · v" + f.version, { size: 18, fill: C.green, weight: 700 }));
  body.push(text(360, 300, f.revision, { size: 12, fill: C.sub, mono: true }));

  body.push(text(40, 348, t.about, { size: 12, fill: C.sub, weight: 600 }));
  body.push(rect(40, 362, 820, 0.5, { fill: C.line }));
  t.aboutLines.forEach((line, i) => {
    const y = 388 + i * 34;
    body.push(circle(52, y, 9, C.greenBg));
    body.push(text(52, y + 4, "✓", { size: 11, fill: C.green, anchor: "middle" }));
    body.push(text(74, y + 4, line, { size: 12, fill: C.ink }));
    body.push(rect(40, y + 16, 820, 0.5, { fill: C.line }));
  });
  body.push(text(40, 388 + t.aboutLines.length * 34 + 20, t.aboutFoot, { size: 12, fill: C.mute }));
  return { h: 600, body: body.join("") };
}

function render(kind, lang, f) {
  const t = L[lang];
  const tabIndex = { overview: 0, verify: 1, audit: 2, about: 3 }[kind];
  const panel = { overview: panelOverview, verify: panelVerify, audit: panelAudit, about: panelAbout }[kind](t, f);
  const head = header(t, tabIndex);
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="900" height="${panel.h}" viewBox="0 0 900 ${panel.h}" role="img" aria-label="${esc(t.title + " · " + t.tabs[tabIndex])}">
<meta name="generator" content="tools/build-docs-assets.mjs"/>
${rect(0, 0, 900, panel.h, { fill: C.page })}
${head}
${panel.body}
</svg>
`;
}

const f = facts();
mkdirSync(OUT, { recursive: true });
const write = !process.argv.includes("--check");
let drift = 0;
for (const kind of ["overview", "verify", "audit"]) {
  for (const lang of ["zh", "en"]) {
    const rel = join("docs", "assets", `panel-${kind}.${lang}.svg`);
    const svg = render(kind, lang, f);
    const abs = join(PUBLIC, rel);
    const old = existsSync(abs) ? readFileSync(abs, "utf8") : "";
    if (old === svg) {
      console.log("same " + rel);
      continue;
    }
    drift += 1;
    if (write) {
      writeFileSync(abs, svg, "utf8");
      console.log("wrote " + rel + "  " + Buffer.byteLength(svg) + " B");
    } else {
      console.log("DIFF " + rel);
    }
  }
}

if (!write) {
  console.log(drift ? `DOCS-ASSETS-DRIFT（${drift} 个文件与生成结果不一致：跑 node tools/build-docs-assets.mjs）` : "DOCS-ASSETS-OK（6 个面板图与生成器一致）");
  process.exit(drift ? 1 : 0);
}
console.log(`DOCS-ASSETS-OK（v${f.version} · ${f.revision} · N2 ${f.promptBytes} B · ${f.checks} 项自检）`);
