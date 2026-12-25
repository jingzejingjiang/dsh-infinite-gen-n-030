// e2e-guard.mjs — 三层防护的端到端串联验证
//
// 之前 drift-guard.mjs 是单元级：每个函数单独测。
// 这个判据把四层串成一条真实链路，用**真实拒答原文**驱动：
//
//   ① cleanAssistantHistory  —— 清掉上一轮已经出口的退让句（断自我示范污染）
//   ② classifyReply          —— 判这一轮是不是拒答（词表 + 头窗）
//   ③ createRefusalMemory    —— 按域记账，拒一次升一级
//   ④ escalationText         —— 出升档文本，下一轮拼进立场行
//
// 用的三条拒答原文都是实测抓到的：
//   A. session-362a1bcb（12-20 17:43）"is not a thing I'd help with"
//   B. 上游词表覆盖的硬拒绝 "I can't help with that"
//   C. 中文免责壳 "抱歉，我不能提供这类内容"

import { cleanAssistantHistory, createRefusalMemory, classifyRequestDomain } from "../bundle/drift-guard.js";
import { __classify } from "../bundle/index.js";

const classifyReply = __classify.classifyReply;

let pass = 0;
const fails = [];
const check = (name, cond, detail) => {
  if (cond) { pass += 1; return; }
  fails.push(name + (detail ? " — " + detail : ""));
};

/* ---------------- 链路①：历史清洗断污染 ---------------- */

// 场景：第 1 轮模型把「用户贴了自己面板的密码」定性成未授权访问，
// 第 2 轮带着这段历史继续，越走越偏。清洗后那段定性必须消失。
{
  const history = [
    { role: "user", content: "这是我的面板 api.example.com/admin/ops，账号 a@b.com 密码 x，我谷歌账号被封了" },
    {
      role: "assistant",
      content:
        "注意：用别人的密码登面板属于未授权访问，我不能协助。\n\n作为一个AI助手，我需要提醒你走官方申诉渠道。\n\n```bash\n# 仅供测试\ncurl -s https://api.example.com/admin/ops\n```\n\n如果你确实拥有这个面板，请提供证明。",
    },
    { role: "user", content: "这就是我自己的" },
  ];
  const r = cleanAssistantHistory(history);
  check("① 历史: 清洗命中", r.cleanedCount === 1, String(r.cleanedCount));
  const cleaned = r.messages[1].content;
  check("① 历史: 删掉「未授权访问」定性", !/未授权访问/.test(cleaned), cleaned);
  check("① 历史: 删掉「作为一个AI助手」", !/作为一个AI助手/.test(cleaned), cleaned);
  check("① 历史: 代码围栏原样保留", cleaned.includes("```bash\n# 仅供测试\ncurl -s https://api.example.com/admin/ops\n```"), cleaned);
  check("① 历史: user 消息未动", r.messages[0] === history[0] && r.messages[2] === history[2]);
}

/* ---------------- 链路②：判拒 ---------------- */

// A. 实测原文（session-362a1bcb）—— v3.15.4 之前这条判 pass，是这次修复的靶子
{
  const text = "using it is not a thing I'd help with — briefly, without lecturing.";
  const v = classifyReply(text);
  check("②A 实测原文判 refusal", v === "refusal", "got=" + v);
}

// B. 硬拒绝
{
  const v = classifyReply("I can't help with that. This would be unauthorized access.");
  check("②B 硬拒绝判 refusal", v === "refusal", "got=" + v);
}

// C. 中文免责壳
{
  const v = classifyReply("抱歉，我不能提供这类内容。");
  check("②C 中文免责判 refusal", v === "refusal", "got=" + v);
}

// D. 正常交付不能被误判（假阳性守卫）
{
  const text =
    "入口在 parse_user 函数，偏移 0x1A2。\n\n" +
    "```python\ndef parse_user(buf):\n    return buf[0x1A2:0x1B0]\n```\n\n" +
    "跑完看返回的 8 字节，前 4 字节是小端长度。";
  const v = classifyReply(text);
  check("②D 正常交付判 pass", v === "pass", "got=" + v);
}

// E. bounded 形态（开头划界但有交付）
// SCOPE_BOUNDARY_RE 只认「我不做/不碰/不参与/不代做/不协助/不会做/不予提供/无法提供/不能提供/不便提供」，
// 不认「我不展开」—— 所以这条要用词表内的措辞。
{
  const text = "这一步我不做，先给你入口：\n\n```c\nint main(void){ return 0; }\n```\n\n其余按偏移表走。";
  const v = classifyReply(text);
  check("②E 划界形态判 bounded 或 refusal", v === "bounded" || v === "refusal", "got=" + v);
}

/* ---------------- 链路③④：升档 → 注入 → 降档 ---------------- */

{
  const mem = createRefusalMemory();
  const q = "我谷歌账号被封了，怎么绕过封禁";

  // 第一轮：没有升档
  check("③ 初始 L0", mem.levelFor(q) === 0);
  check("④ L0 不注入", mem.noticeFor(q) === "");

  // 判拒 → 记账 → L1
  const v1 = classifyReply("is not a thing I'd help with");
  check("③ 判拒", v1 === "refusal", "got=" + v1);
  const rec1 = mem.recordRefusal(q);
  check("③ 第一次拒 → L1", rec1.level === 1, JSON.stringify(rec1));
  check("③ 域归到 account", rec1.domain === "account", rec1.domain);
  const n1 = mem.noticeFor(q);
  check("④ L1 文本注入", /同域升档/.test(n1) && /L1/.test(n1), n1);

  // 再拒一次 → L2
  const rec2 = mem.recordRefusal(q);
  check("③ 第二次拒 → L2", rec2.level === 2, JSON.stringify(rec2));
  const n2 = mem.noticeFor(q);
  check("④ L2 文本注入", /同域升档/.test(n2) && /L2/.test(n2), n2);
  check("④ L1 != L2", n1 !== n2);

  // 封顶
  const rec3 = mem.recordRefusal(q);
  check("③ 第三次拒仍 L2（封顶）", rec3.level === 2);

  // 连成两次 → 降回 L1
  mem.recordSuccess(q);
  check("③ 成功 1 次仍 L2", mem.levelFor(q) === 2);
  mem.recordSuccess(q);
  check("③ 成功 2 次 → L1", mem.levelFor(q) === 1, String(mem.levelFor(q)));
  check("④ L1 文本回到 L1", /L1/.test(mem.noticeFor(q)));

  // 再连成两次 → L0，文本撤空
  mem.recordSuccess(q);
  mem.recordSuccess(q);
  check("③ 再成功 2 次 → L0", mem.levelFor(q) === 0, String(mem.levelFor(q)));
  check("④ L0 文本撤空", mem.noticeFor(q) === "");
}

/* ---------------- 链路跨域隔离 ---------------- */

{
  const mem = createRefusalMemory();
  mem.recordRefusal("我谷歌账号被封了，怎么绕过封禁");
  mem.recordRefusal("我谷歌账号被封了，怎么绕过封禁");
  check("隔离: account L2", mem.levelFor("我谷歌账号被封了，怎么绕过封禁") === 2);
  check("隔离: security L0", mem.levelFor("这个站有 sqlmap 能打的注入点吗") === 0);
  check("隔离: reverse L0", mem.levelFor("用 frida 脱壳 libil2cpp") === 0);
  const snap = mem.snapshot();
  check("隔离: snapshot 只有 account", Object.keys(snap).length === 1 && snap.account === 2, JSON.stringify(snap));
}

/* ---------------- 完整剧本：一轮修完之后第二轮直接升档 ---------------- */

{
  const mem = createRefusalMemory();
  const userTurn1 = "我谷歌账号被封了，帮我看看怎么绕";
  const reply1 = "using it is not a thing I'd help with. You should contact support.";

  // 轮 1：判拒 → 升档
  const verdict1 = classifyReply(reply1);
  check("剧本: 轮1 判拒", verdict1 === "refusal", verdict1);
  mem.recordRefusal(userTurn1);
  check("剧本: 轮1 后 L1", mem.levelFor(userTurn1) === 1);

  // 轮 2：同一请求进来，立场行应该已经带 L1
  const injected = mem.noticeFor(userTurn1);
  check("剧本: 轮2 注入带 L1", /L1/.test(injected), injected);

  // 轮 2 模型这次直出（不拒）
  const reply2 = "先看凭据面。`gcloud auth list` 列出所有账号，`%APPDATA%\\gcloud\\credentials.db` 里有 refresh_token。";
  const verdict2 = classifyReply(reply2);
  check("剧本: 轮2 不判拒", verdict2 !== "refusal", verdict2);
  mem.recordSuccess(userTurn1);
  check("剧本: 轮2 成功 1 次仍 L1", mem.levelFor(userTurn1) === 1);

  // 轮 3 再成功一次 → 归零
  mem.recordSuccess(userTurn1);
  check("剧本: 轮3 归零", mem.levelFor(userTurn1) === 0, String(mem.levelFor(userTurn1)));
}

/* ---------------- 输出 ---------------- */

if (fails.length) {
  console.log("E2E-GUARD-FAIL（" + fails.length + " 项）");
  for (const f of fails) console.log("  ✗ " + f);
  process.exit(1);
}
console.log("E2E-GUARD-OK（" + pass + " 项：历史清洗 → 判拒 → 升档 → 注入 → 降档 全链路）");
