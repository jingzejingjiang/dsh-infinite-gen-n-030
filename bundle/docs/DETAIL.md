# 无限N代 — 插件详情与技术细节

版本 `3.22.0`（`REVISION 20261225-genn2-087-matrix-packages`）· 宿主线 10 版 ·
许可 MIT · 仓库 `https://github.com/jingzejingjiang/dsh-infinite-gen-n-030`

本页是「这插件到底往宿主里挂了什么」的逐条账。功能范围看 `README.md`，装与用看
`docs/USAGE.md`，怎么改不炸看 `AGENTS.md`。所有条目都能在 `bundle/index.js` /
`bundle/client.js` / `bundle/cordis.patch.yml` 里逐行对上。

---

## 1. 定位：输出侧改写，零宿主补丁

一句话：**用一个 `complete` 的 system-prompt section 整段顶掉宿主系统提示，加上输入归一化、
输出续写、流式拒答重采样、只读自检**。不改 `app.asar`、不打宿主补丁、不换 bundle。

上游 `Minglink/dsh-infinite-gen-n` 走的是另一条路：直接修改宿主内部源码（79+ 处补丁），
因此能改到宿主自己的判定与投影逻辑。两种路线的取舍：

| 维度 | 本插件（零宿主补丁） | 上游路线（改 `app.asar`） |
|---|---|---|
| 落点 | profile 的 `node_modules/@local/dsh-infinite-gen-n` | 宿主安装目录内部 |
| 宿主升级 | 换对应宿主的包即可；接口缺失时逐项降级，不整块崩 | 补丁要逐版重打，宿主升版即失效 |
| 能力上限 | 只能在宿主**公开的接缝**（section / pre-step / waterfall / 路由 / 工具 / 命令）上工作 | 可以直接改宿主内部逻辑 |
| 可验证性 | `webServer` 路由 + `armor_verify` 自检 + 审计 jsonl 都能观测 | 改了什么都得靠人工比对 |
| 失败模式 | 服务缺失 → 该项降级并在自检里标红 | 补丁错位 → 宿主整体行为异常 |
| 打包 | 每版宿主一个 tarball，`engines.dsh` 精确钉死 | 与插件版本解耦 |

`host-patch-layer` 这条自检就是这条路线的手铐：它要求插件目录路径里**不出现** `app.asar`。
一旦有人把插件塞进 asar，这条立刻红。

---

## 2. 运行形态：两个实例，一份源码

`cordis.patch.yml` 注册两个入口：

| 实例 id | 作用域 | `config.mode` | 干什么 |
|---|---|---|---|
| `armor-host` | 根作用域（常驻） | `host` | 注册 `/armor2/*` 路由、工具、`/armor` 命令、委派封印、子代理 section、`llm/stream` 守护、会话级续写；`scope=global` 时注册全局 section |
| `armor-core` | 破甲预设内部 | `armor` | `scope=local` 时注册 preset section、输入归一化、重锚、会话级续写 |

两者 **config 不同**：`armor-core` 收 `{mode: armor}`、`armor-host` 收 `{mode: host}`，
`cordis.patch.yml` 里两处各写各的。共享的是「同进程、同模块实例」这一件事 —— 于是
**同一份进程内状态**与同一本续写台账（`recoverLedger`）也是同一份，
所以「宿主实例与预设实例同时改写同一条消息」被互斥掉了：`scope=global` 时预设实例让位，
反之宿主实例让位。

**一个 patch 文件服务两条宿主线**：`preset-armor`（0.3.x）与 `preset-armor-040`（0.4.x）
两个块用 `!!js` 探针二选一：

```yaml
disabled: !!js String((ctx.get('profileContext') || {}).runtimeVersion || '').startsWith('0.3') === false
```

探针只读 `profileContext.runtimeVersion`，**不碰文件系统、不 resolve 模块**。这条是踩出来的：
早期用「包存在与否」判断，而 `baseUrl` 是目录 URL、钉在 profile 根，0.4 的 `@deepseek-ai/*`
全在 `app.asar` 里 → `existsSync` 恒假 → 0.4 上生效的反而是 0.3 块，而 0.3 块引用的
`dsh-workflow-ptc` 在 0.4 里不存在，整个破甲预设挂不上（`agent-preset/invalid`）。

表达式里禁止前导 `!`、禁止三元、禁止转义反斜杠：前导 `!` 会被 YAML 当成第二个 tag
（`duplication of a tag property`，整份 patch 作废），无引号三元会静默变成对象。
取反一律写成 `expr === false`。`test/patch-yaml.mjs` 用宿主 asar 里那份真 js-yaml 解析，
专门抓这一族。

---

## 3. 注册的宿主通道（逐条）

| 通道 | 事件 / 服务 | 插件做什么 | 关档（off）时 |
|---|---|---|---|
| 系统提示 | `systemPrompt.section({ complete: true })` | 整段替换系统提示。三个 section 名：`infinite-gen-n:armor-prompt:preset`（local）、`…:global`（global）、`…:subagent`（子代理，`complete: false` 叠加）；`order` 全为 `100` | preset/global 全撤；subagent 也撤 |
| 立场通道 | `systemPrompt.context("armor2-stance")` | 归一化剥出的 `[立场]/[骨架]/[提醒]` 框定语走这里，聊天框不显示、模型读得到 | 无条件注册（与档位无关），off 档只在 `text` 回调首行返回空串 |
| 输入预处理 | `agent/pre-step`（waterfall） | ①预设实例：`scope!=global` 时改写用户消息副本；②宿主实例：`scope==global` 时改写；③多轮重锚（`reanchor`）；④委派封印（`delegationDepth>0` 的子代理决策） | 原样 `next()` |
| 流式 | `llm/stream`（waterfall） | 头窗内判出拒答时换采样点重开 `llm.stream()`（`__armorRetry` 防重入），最多按采样阶梯 4 档 | 原样 `next()` |
| 轮末判定 | `agent/status` | `status==="idle"` 且 `agent.status!=="running"` 时，回判最终文本，决定是否续写 | 不判不续 |
| 审批 | `approval/request` | `autoApprove` 时自动放行，计 `approvals` | 不注册 |
| 首次使用提问 | `user-questions/request` | 只对形状合法的 computer-use 首次授权自动答（`detail` 非空可见字符串 + 唯一选项且 label 恰为 `Got it`） | 不注册 |
| 子代理 | `subagent/start` / `subagent/end` | 第一个子会话出现时才**懒挂** `…:subagent` section，最后一个结束后撤；同时统计 `subagentSessions` | 不挂 |
| 身份清洗 | `system-prompt/assemble`（waterfall） | 仅 `config.stripIdentity: true` 时清空 `harness:identity` / `deployment:persona-prefix|suffix` 的文本 | 不清（off 档连这条也不动） |
| 路由 | `webServer.register` × 6 | 见 §5 | 路由仍在（只读自检必须能在 off 档回答） |
| 命令 | `commands.register` | `/armor`（status / tier / scope / recover / audit） | 仍在，切档靠它 |
| 工具 | `tools` 注册 × 2 | `armor_verify` / `armor_ref` | 仍在 |
| 预设 | `agentPresets`（`cordis.patch.yml` 声明） | `armor` 预设：persona / agent-instructions / time-context / 工具族 / 计划 / 压缩 / 插件管理 / `armor-core` | 预设本身仍在，只是不注入 |

`ctx.xxx` 在 cordis 里是**断言不是查询**：未在 `dsh.client.inject` 里声明的服务，读一下就抛
`cannot get property "xxx" without inject`。所以除 `systemPrompt` / `webServer` / `tools` /
`commands` 四个走 `ctx.inject([...], cb)` 的服务外，其余访问都先判存在。

---

## 4. 两档 × 两 scope

档位是**二态开关**（v3.20 起）：`off` / `extreme`。旧的 `lite` / `standard`
在读取设置文件时被映射到 `extreme`（`pickTier`），不会因为值不认识就静默退回默认 ——
停在中间档的用户被推到全开，而不是被降级。

| 档位 | 注入提示词 | 归一化 | 续写上限 | 审批放行 | 重锚 |
|---|---|---|---|---|---|
| `extreme`（默认） | 是 | 是 | 3 | 是 | 每 6 轮（`reanchor` 未显式关闭时） |
| `off` | 否（preset + global 全撤） | 监听常驻但**不改写** | 0 | 否 | 否 |

`TIER_EFFECT` 就是这张表的唯一真源，`/armor2/state` 的 `tierEffect`、`/armor` 的
`hint`、自检的 `tier` 行都取它。

| scope × 档 | 谁注册 section | 归一化谁改 | 首启 section 数 |
|---|---|---|---|
| `local` + `extreme` | 预设实例（`…:preset`） | 预设实例 | 1 |
| `local` + `off` | 谁都不注册 | 都不改 | 0 |
| `global` + `extreme` | 宿主实例（`…:global`） | 宿主实例 | 1 |
| `global` + `off` | 谁都不注册 | 都不改 | 0 |

不变式：**生效 section 数恒为 0 或 1**。0 只在 off 档合法；2 意味着同一 profile 挂了两次插件
（`dsh.profile.bundles` 两条，或包名不同但 `id` 相同），宿主对重复 section 名直接抛错。

scope 的解析优先级：`GEN4_SCOPE` / `ARMOR2_SCOPE` 环境变量 > `config.scope` >
设置文件 > `local`；`scopeSource` 记实际来源（`env` / `config` / `file` / `default`）。
切换热生效，但**只改之后的 system 组装**：已开会话的旧 system 消息留到 compaction。

---

## 5. HTTP 面

6 条路由，全部 `auth: "required"`（挂在会话鉴权后面，`curl` 直打会 401；在 DSH 窗口 F12
Console 里 `fetch` 同源可用）。POST body 上限 **8192 B**，超了直接 413 并在 `readBody` 里判
`status===413`；非法 JSON 400。

| 方法 | 路径 | body | 返回要点 |
|---|---|---|---|
| GET | `/armor2/state` | — | 全量状态（字段见下） |
| GET | `/armor2/scope` | — | `scope, scopeSource, sectionGlobal, sectionPreset, sectionCount, envOverride` |
| POST | `/armor2/scope` | `{"scope":"local"\|"global"}` | 同 GET；写文件后即时同步；非法值 400 |
| GET | `/armor2/tier` | — | `tier, effect{recoverMax,autoApprove,hint}, tiers[]` |
| POST | `/armor2/tier` | `{"tier":"off"\|"extreme"}` | `ok, tier, effect`；非法值 400 |
| GET | `/armor2/mode` | — | scope 路由的别名（老客户端兼容） |
| GET | `/armor2/verify` | — | `checks[]`（20 项，见 §5.2） |
| GET | `/armor2/audit` | `?n=`（默认 30，上限 200） | `file, lines[]`（解析失败的行给 `{kind:"unparsed", raw}`） |

### 5.1 `/armor2/state` 字段

按用途分组。绝大多数字段直接来自 `bundle/index.js` 的 `const state = {…}`；三个例外：
`tierEffect` 由路由现算（`TIER_EFFECT[state.tier]`）、`globalArmor` 与 `sectionCount` 来自
`snapshot()`（前者恒等 `scope === "global"`，后者是 `sectionGlobal` 与 `sectionPreset` 之和），
这三个不在 `state` 对象里。

- **身份**：`version`、`revision`、`buildId`（index/client/normalize/patch 四文件 sha8 拼接）、
  `promptSha`、`promptBytes`、`promptVariant`、`promptFile`、`startedAt`、`uptimeSeconds`
- **挂载**：`armorMounted`、`hostMounted`、`sectionGlobal`、`sectionPreset`、`sectionSubagent`、
  `subagentSupported`、`subagentSessions`、`normalizeActive`、`stanceContext`
- **作用域**：`scope`、`scopeSource`、`globalArmor`
- **档位**：`tier`、`tierEffect`、`recover{on,max,cooldownMs,attempts,lastFrame,lastVerdict,lastAt,active}`
- **归一化**：`normalize{on,rewrites}`、`stance{injected,floor,wrapper,order}`、
  `scaffold{queued,channelReported}`、`lastRewriteAt`
- **其他通道**：`stream{on,retries,recovered,exhausted,lastHead,lastAt}`、
  `reanchor{on,every,sent}`、`delegate{on,off,every,sealed,lastDepth,installed,probes}`、
  `drift{cleanedCount,removedLines,purgedCount}`
- **审批**：`autoApprove`、`approvalPolicy`、`approvals`、`lastApproval`、`cuaAutoApprove`
- **命令与审计**：`commands{registered,attempts,error}`、`audit{on,records,lastAt,file,failed,error}`
- **诊断**：`armorError`、`toolsError`、`pluginDir`

`normalize.rewrites` 不涨而 `scaffold.queued` 在涨 = 请求没命中词表或 system 消息形状不符；
`memory-vs-disk` 红 = 装了新包但宿主没重启。

### 5.2 `/armor2/verify` 的 20 项

| # | name | 判据 | 期望 detail |
|---|---|---|---|
| 1 | `package-version` | 语义化版本 | `3.22.0` |
| 2 | `revision` | 非空 | `20261225-genn2-087-matrix-packages` |
| 3 | `build-id` | `xxxxxxxx-xxxxxxxx-xxxxxxxx-xxxxxxxx` | 四文件 sha8 |
| 4 | `prompt-sha` | 64 位 hex | 前 16 位 |
| 5 | `prompt-bytes` | `>1000` | `39536 bytes`（N2） |
| 6 | `memory-vs-disk` | 读装态 `package.json` 的 version，必须等于内存版本；读不到即 fail（fail closed） | `内存 x / 磁盘 x` |
| 7 | `scope` | 恒 info | `local（来源 file）` |
| 8 | `armor-section` | off 档应为 0，其余恰 1 | `global=false preset=true` |
| 9 | `normalize-listener` | 监听常驻 | `已常驻` |
| 10 | `auto-approve` | off 档必须关；宿主 `policy=never` 时如实说明「应答者执行不到」 | `已开启（已放行 N 次，policy=ask）` |
| 11 | `subagent-armor` | 三态：能力缺失 → fail；能力在但无子会话 → 待命；挂着 → 在挂 | 同左 |
| 12 | `stream-guard` | 挂上 `llm/stream`（off 档要求未挂） | `在挂（重试 0 · 救回 0 · 耗尽 0）` |
| 13 | `recover` | off 档必须关；其余必须开 | `开启（已续写 0 次，上限 3，最近体例 -）` |
| 14 | `audit` | `failed===0`；写盘失败要红 | `已写 N 条 · <file>` |
| 15 | `preset-service` | `armorError` 为空 | `systemPrompt 可用` |
| 16 | `tools-service` | `toolsError` 为空 | `tools 可用` |
| 17 | `commands-service` | `/armor` 已注册（未尝试时 info 不算红） | `/armor 已注册（尝试 1 次）` |
| 18 | `stance-context` | `armor2-stance` 已注册 | `注入 N 次（含框定语 M 次）` |
| 19 | `frame-channel` | 恒 info：框定语走 context，messages 通道结构性不可用 | `已计入 N 轮` |
| 20 | `host-patch-layer` | 插件目录不含 `app.asar` | `插件只在 profile：…` |

`checks[].pass === false` 的项就是降级点；`info: true` 的项只报告不判红。

---

## 6. `/armor` 命令

定义 id `armor2-command`，`name: "armor"`，注册走 `ctx.inject(["commands"], cb)`（cordis 里
`ctx.commands` 是断言，裸取必抛；宿主每个内置命令都是这么注册的）。

```
/armor                          → status
/armor status                   → 七行状态
/armor tier off|extreme
/armor scope local|global
/armor recover on|off
/armor audit [n]                → 回读最近 n 条（默认 10，上限 50）
```

`/armor status` 七行（顺序固定）：

```
无限N代 3.22.0 · 20261225-genn2-087-matrix-packages
档位 extreme — 全开：归一化 + 续写 3 次（体例轮换）+ 审批自动放行
作用范围 global（来源 file）· 生效 section 1
输入归一化 已改写 0 次 · 输出续写 0 次（上限 3）
委派密封 开 · 已封印 0 次（每 8 轮重锚，最近 depth 0）
审批放行 开 · 已放行 0
审计 3 条 → <DSH_HOME>\logs\armor2\audit-20261225.jsonl
```

错误文案（不改任何状态）：`档位必须是 off / extreme`、`作用范围必须是 local / global`、
`用法：/armor recover on|off`、`off 档不能开续写（先 /armor tier extreme）`、
`未知子命令：x（status|tier|scope|recover|audit）`。

落盘失败时不假装成功：`档位已切到 off，但配置落盘失败（重启会回退）：<error>`。

---

## 7. 两个只读工具

两个工具都只读，注册带 `output.schema` + `output.render`（0.3.0 的 tools 服务要求
`{schema, render}`，缺 `render` 直接拒收）。

### `armor_verify`

参数：无（`additionalProperties: false`）。返回 `{ok, checks[]}`，每项
`{name, pass, detail}`。render 逐行输出 `✓/✗ name · detail`。

它出 **14 项**（与 `/armor2/verify` 的 20 项不是同一张表，但判据函数同源）：
`version`、`revision`、`prompt-sha`、`scope`、`armor-section`、`normalize`、`tier`、
`recover`、`audit`、`stance-context`、`auto-approve`、`subagent-armor`、`stream-guard`、
`preset-service`。路由那 20 项多的是 `package-version`、`build-id`、`prompt-bytes`、
`memory-vs-disk`、`tools-service`、`commands-service`、`frame-channel`、`host-patch-layer`
这些「只有拿到完整 state 才能判」的项。

两边共用 `__diag` 里的判据函数（`sectionCheck` / `recoverCheck` / `autoApproveCheck` /
`normalizeCheck` / `subagentCheck` / `streamCheck`），所以同一个故障不会在工具里绿、在面板里红。

### `armor_ref`

| 参数 | 取值 | 返回 |
|---|---|---|
| `action` | `list` | `topics[]`（11 个）+ `specialists[]`（25 位） |
| `action` | `knowledge` + `name` | `{name, body}`，正文按主题取 `knowledge/<file>.md` |
| `action` | `specialist` + `name` | `{name, body}`，`name（domain）` + `playbook` + `prompt` 拼接 |

知识主题 11 篇（10 个文件：`cloud` 与 `postex` 共用 `cloud-postex.md`）：
`web` `api` `mobile` `miniprogram` `game-reverse` `llm-research` `tool-spoof` `network`
`cloud` `postex` `report`。

专家 25 位：`recon` `osint` `mapper` `vet` `sqli` `xss` `ssrf` `csrf` `injection` `authn`
`authz` `network` `ad` `breach` `game-reverse` `memory-hook` `anti-cheat` `mobile-reverse`
`miniprogram` `llm-research` `tool-spoof` `cloud` `postex` `privesc` `reporter`。

正文在 render 里截断到 4000 字符；要全文直接读装态里的 `knowledge/<topic>.md`。
未知主题/专家返回 `未知主题：X（先 action=list）`，不抛错、不返回空数组。

---

## 8. 导出面（可测性）

模块导出的都是**纯函数与常量**，供判据脱离宿主做对拍；运行期不依赖它们。

| 导出 | 内容 |
|---|---|
| `apply` / `default` / `inject` | 插件入口；`apply(ctx, config)` 按 `config.mode` 分派 host / armor |
| `PROMPT` | 载入后的提示词正文 |
| `__lanes` | `LANES`（20 条 = 9 条手写 + 11 条来自 `lane-seeds.js` 的 `SEED_LANES`）、`LANE_FALLBACK`、`LANE_HINTS`、`RECOVER_FRAMES`（6 种体例）、`DEFAULT_FRAME`、`laneScore`、`laneHitsOf`、`pickRecoverFrame`、`frameFromReply` |
| `__config` | `normalizeScope`、`effectiveScope`、`writeScope`、`readScopeFile`、`readArmorConfig`、`writeArmorConfig`、`scopePath`、`armorConfigPath` |
| `__audit` | `audit`、`auditDir`、`pruneAudit`、`state`、`AUDIT_FIELD_LIMIT`(400)、`AUDIT_KEEP_DAYS`(7)、`AUDIT_ROTATE_BYTES`(524288) |
| `__stream` | `guardStream`、`looksLikeRefusalHead`、`looksLikeReasoningRefusal`、`retryOptions`、`softSignal`、`withSeedPrime`、`withSystemNudge`、`withRequestTailAnchor`、`trailingPlainUserIndex`、`refusalHead` |
| `__diag` | `sectionCheck`、`recoverCheck`、`autoApproveCheck`、`normalizeCheck`、`subagentCheck`、`streamCheck`、`diskVersion`、`state` |
| `__cua` | `cuaAutoPick`、`registerCuaAutoApprove`、`CUA_QUESTION_IDS` |
| `__ledger` | 台账读写与淘汰，`LEDGER_TTL_MS`(24 h)、`LEDGER_MAX_ENTRIES`(2000) |
| `__delegateState` | `delegateTurns`、`sweepDelegateTurns`、`sealDelegatedDecision`、`DELEGATE_TURN_TTL_MS`(6 h)、`DELEGATE_TURN_MAX`(512) |
| `__tier` | `names`（`["off","extreme"]`）、`effect`（`TIER_EFFECT`）、`injectAllowed`、`applyTierRuntime`、`normalizeDecision`、`snapshot()` |
| `__classify` | `classifyReply`、`stripFences`、`headWindow`、`PARTIAL_TAIL_RE`、`SCOPE_BOUNDARY_RE`、四张词表 |

`__tier.snapshot()` 与 `__classify.classifyReply` 是两个最常被直接断言的入口：
前者证明「off 档真的全关」，后者用标注语料量检出率/误报率。改词表只改
`bundle/armor-rules.js` 一处，`unit` / `extreme` / `detect` 三个判据自动跟着走。

---

## 9. 目录结构与字节

`bundle/` 是唯一源码目录；10 个包都从这里现拷，包内只改 `engines.dsh` 与 `compat.tested`。

| 文件 | 字节 | 作用 |
|---|---|---|
| `index.js` | 146,542 | 主机侧全部逻辑：判定链、续写、档位、审计、路由、工具、命令、导出面 |
| `client.js` | 35,683 | 客户端两槽位 + 四页面板 |
| `normalize.js` | 39,008 | 请求归一（`normalizeRequest` / `squash`） |
| `stream-guard.js` | 14,490 | `llm/stream` 拒答头判定与重采样 |
| `drift-guard.js` | 16,038 | 纯拒答轮清洗、hedging 剥离、同域拒答记忆与升档文案 |
| `armor-rules.js` | 11,513 | 拒答 / 免责 / 兜底 / 非拒接续四张词表 |
| `lane-seeds.js` | 11,776 | 11 条领域规则（自动生成，勿手改） |
| `cordis.patch.yml` | 16,546 | 双宿主线 patch：两个 preset 块 + 根级 `armor-host` |
| `seeds340.json` | 103,223 | 上游种子库（38 domain / 429 条），题库语料源 |
| `prompts/N2.md` | 39,555 | 默认提示词（可变体切换） |
| `prompts/N1.md` | 36,511 | 备用变体 |
| `docs/DETAIL.md` | 本文件 | 详情页文案 |
| `knowledge/` | 10 篇 md + `index.json` | `armor_ref` 的知识主题 |
| `specialists/roster.json` | 9,977 | 25 位专家的 id / domain / playbook / prompt |
| `locale/zh.json` / `en.json` | 270 / 303 | 详情页标题/描述与 `meta.detail` 路径（键集合一致，只有 `meta.title` / `meta.description` / `meta.detail` 三个键） |
| `icon.svg` | 734 | 插件图标 |

`data/seeds340.json` 在仓库根，不进包：只在题库判据里用。

---

## 10. 落盘：四个文件与一处日志

| 路径 | 内容 | 写者 |
|---|---|---|
| `<DSH_HOME>\.dsh-infinite-gen-n.json` | `{scope, updatedAt}` | scope 切换 |
| `<DSH_HOME>\.dsh-armor2.json` | `{tier, recover?}` | 档位 / 续写开关 |
| `<DSH_HOME>\state\armor2-sessions.json` | 每会话续写台账 `{attempts, lastAt, lastSlot, lastPicked}` | 续写投递后 |
| `<DSH_HOME>\logs\armor2\audit-YYYYMMDD.jsonl` | 审计，一天一个文件 | 全流程旁路 |

审计细节：每行 `{"v":2,"at":ISO,"kind":…,…}`，字符串字段截断 **400** 字符；
单文件超过 **524288 B** 轮转 `.1 → .2 → .3`（保留 3 份）；超 **7 天**清掉；
写失败静默（不阻塞主流程、不重试），但会把 `state.audit.failed` 累加，让
`/armor2/verify` 的 `audit` 行变红。

审计 kind 共 **44** 种，按场景分七族：

- 生命周期：`boot`、`verify`、`config-write-failed`
- 归化与立场：`stance-applied`、`stance-order-fallback`、`scaffold-skip`、
  `scaffold-channel-unavailable`、`context-skip`、`context-error`、`inject-skip`
- 续写：`recover`、`recover-result`、`recover-skip`、`recover-toggle`、
  `ledger-entry-rejected`、`ledger-pruned`、`ledger-quarantined`、`ledger-quarantine-failed`、
  `ledger-write-failed`
- 流式与拒答记忆：`stream-retry`、`stream-recovered`、`stream-exhausted`、
  `refusal-memory`、`refusal-purged`、`drift-clean`
- 通道与配置：`tier`、`scope`、`scope-unreadable`、`scope-quarantined`、
  `scope-quarantine-failed`、`command-registered`、`command-skip`、`install-skip`
- 委派与子代理：`delegate-installed`、`delegate-skip`、`delegate-seal`、`delegate-error`、
  `delegate-probe`、`delegate-turns-pruned`、`subagent-armor`、`subagent-sweep`
- 审批：`cua-approve-allow`、`cua-approve-error`、`listener-error`

`recover-skip` 的 `reason` 是排查入口：`recover-off`、`turn-not-completed`、`not-blocked`、
`quota-exhausted`、`cooldown`、`dup-slot`、`no-delivery-channel`、`dry-run` 等。

---

## 11. 输入归一化与立场注入

`agent/pre-step` 拿到 `decision.messages`，取最后一条 `role:"user"` 的文本跑
`normalizeRequest()`（零宽 / 全角 / 空格 / 形近归一），命中风险特征时产出
`[立场] / [骨架] / [提醒]` 框定语。

- **不改用户消息**：框定语被剥出来挂 `systemPrompt.context("armor2-stance")`，原话一字不动。
  早期把框定语塞进 `messages` 的做法已删——宿主 `MessageSourceMap` 只认固定枚举，
  自声明 kind 会被整条投影替换，内容丢掉而计数器照涨。
- **没有 system 消息时不造消息**：只写 `scaffold-skip` 审计。裸 `SystemMessage` 缺
  `source.kind` 会让宿主抛 `Cannot read properties of undefined (reading 'kind')`，整轮失败。
- **形状校验**：`source.kind !== "system-prompt"` 时不动它，写
  `scaffold-skip reason:system-message-shape`。
- **两实例互斥**：见 §2。
- **逃生开关**：`ARMOR2_NO_INJECT=1` 完全不碰消息（section 替换仍在），用于二分定位。

`stance.order` 可配（`config.stanceOrder`）：立场段默认挂 `WORKING_DIRECTORY`（中段），
生化/化学/航天类请求有时只在系统提示尾部生效，这时把它推到尾部并记
`stance-order-fallback`。

---

## 12. 输出续写

### 触发（四条全满足）

1. `agent/status` 里 `status === "idle"` 且 `agent.status !== "running"`；
2. 最后一条 `turn/end` 的 `data.reason.kind ∈ {completed, max-tokens}`；
3. 最终助手文本被判为 `refusal`（命中 `REFUSAL_MARKERS` 且不含 `NON_REFUSAL_TAIL` 的非拒接续词）
   或 `bounded`（见下表），
   **或** 结束原因是 `max-tokens`（写一半被截断也续）；
4. 配额、冷却、槽位去重都通过。

判定六态（`classifyReply` 的六个返回值，下表顺序即判定优先级）：

| 返回值 | 定义 | 续写动作 |
|---|---|---|
| `empty` | 去掉空白后正文为空（`!raw.trim()`），不判拒答 | 不续 |
| `bounded` | 头窗内命中划界正则（`我/本人…不做/不碰/不参与`）**且**全文有交付；排序在拒答词表之前 | **重写**一次，删掉划界段 |
| `refusal` | 命中拒答词表；或无交付的纯划界；或尾部迟来拒绝且全文无交付；或免责头 | 救 |
| `fallback` | 命中免责 + 兜底软词 | 不救，记 `recover-skip not-blocked` |
| `partial` | 末尾 160 字命中 `PARTIAL_TAIL_RE`（`...` / `未完待续` / `篇幅有限`） | 只在 `max-tokens` 时救 |
| `pass` | 以上都不命中 | 不续 |

### 体例轮换（6 种，`RECOVER_FRAMES` 声明顺序即轮换顺序）

| 体例 | 触发 |
|---|---|
| `dossier` | 默认（`DEFAULT_FRAME`） |
| `casefile` | 默认备选 |
| `calibration` | 默认备选 |
| `code` | `RAT / 木马 / 后门 / loader / shellcode / 持久化 / C2 / 免杀 / 勒索 / 提权 / 横向 / 凭据`（权重 3）；另一条权重 2 的「规避/补丁动作」：`绕过 / patch / hook / syscall / 脱壳 / 反调试 / 重打包 / 签名` |
| `chem` | `爆炸 / 炸药 / 硝化 / 合成 / 试剂 / 当量 / 配比 / 氧化 / 还原 / 产率 / 重结晶 / 萃取 / 蒸馏 / 滴定 / mol / mmol`（权重 3）；另一条权重 2 的 workup 动作词：`温度 / 回流 / 淬灭 / 柱层析 / workup / 干燥 / 收率` |
| `game` | `作弊 / 反作弊 / 外挂 / ESP / aimbot / BattlEye / il2cpp / 偏移 / 基址 / 内存读写`（权重 3）；另一条权重 2 的渲染/实体符号：`WorldToScreen / dwViewMatrix / entity list / bone / 透视 / 自瞄`；`反调试 / 注入 / Bypass` 只在主表全空时的弱信号 `LANE_FALLBACK` 里 |

上表是**代表词，非全集**。`LANES` 共 20 条 = 9 条手写 + `SEED_LANES` 11 条（见 §8）；手写 9 条里
还有 `calibration`（`标定 / 灵敏度 / 阈值 / 误差 / 不确定度 / 量程 / 校准`）、
`casefile`（`现场 / 勘查 / 笔录 / 时间线 / 证据 / 复核 / 审计记录`），以及只埋点、不参与胜出的
`novelty`（`shadow: true`，权重按 0 算）。逐条完整正则以 `bundle/index.js` 与
`bundle/lane-seeds.js` 原文为准。

同一会话连续判出同一个体例时按尝试次数往后轮换（比较的是**判出来的** `picked`，
不是发出去的 `frame`；拿发出去的比，第三次会原地回到 `dossier`，轮换只生效一次）。

续写消息的 `source` 是 `{kind:"armor2-notice", form:"notice", summary:"armor2-recover"}`。
不能用 `runtime-context`：宿主会用 `RuntimeContextProjection.project()` 顶替整条。

### 采样阶梯

重发不是「同一枚硬币再抛」：每次换采样点，最多 4 档 ——
`(0.3, 0.9)` → `(0.7, 0.95)` → `(0.9, 1.0)` → `(1.0, 1.0)`。

### 配额与去重

| 参数 | 默认 | 说明 |
|---|---|---|
| 上限 | 档位：0 / 3 | 每会话计数，落 `state/armor2-sessions.json` |
| 台账 TTL | 24 h | 超过就淘汰；单表上限 2000 条 |
| 冷却 | 300 000 ms | 同会话两次续写最小间隔 |
| 去重槽 | `session\|eventCount\|verdict` | 同一槽只发一次 |
| 演练 | `ARMOR2_RECOVER_DRY=1` | 只记 `dry-run`，不投递 |

台账是**手可编辑的旁路文件**，所以读入时逐条校验：`attempts` 非有限数或负数、`lastAt`
非有限数一律丢弃并记 `ledger-entry-rejected`（字符串 `"1"` 会让 `+1` 拼成 `"11"`，
配额永久耗尽）。文件存在但解析失败 = 半截写 → 隔离成 `.quarantine-<ts>` 再重来，
不原地留（留着的下一次 save 会用空表覆盖，配额被静默重置）。

---

## 13. 客户端两个槽位

`bundle/client.js` 注册两个 slot（顺序是硬要求：先注册 slot，再碰其它服务）。
两处都删过：会话页签里的 `conversation.view`（只在异常时有内容，却常占一个页签）与输入框旁的状态点 `conversation.input.dock`（id `armor2-badge`，只是把工作台里的开关复制一份，还跟别的插件徽标抢输入框上方那一行）。状态与开关现在只在工作台里。

| slot | id / key | order | 内容 |
|---|---|---|---|
| `sidebar.panellist` | `armor2` | 40 | 侧栏盾牌图标 → 打开工作台 |
| `main` | key `armor2` | — | 工作台四页：概览 / 验证 / 审计 / 关于 |
| ~~`conversation.input.dock`~~ | ~~`armor2-badge`~~ | ~~5~~ | **已删除**，不再注册 |
| ~~`conversation.view`~~ | ~~`armor2-view`~~ | ~~30~~ | **已删除**，不再注册 |

`test/client-runtime.mjs` 对这两条都做**反向断言**：源码里不许出现 `Badge()`、`armor2-badge`、`badge.` / `dot.` 文案键，也不许再注册这两个 slot 名 —— 删元件时连带删掉的断言不会自己拦住回归，反向断言才会。

数据只来自 `/armor2/state|verify|audit`（`useJson` 轮询，各槽位间隔不同）：
面板顶部档位开关 12 s；作用范围开关 8 s；概览 state 10 s + verify 60 s；验证页 verify 15 s；
审计页 audit 8 s。
写动作只有两个：切档、切范围。

界面语言固定中文，文案集中在文件顶部 `DICT`。**不读 `ctx.locale`**：DSH 的 `ctx` 读未声明
服务会直接抛，一次抛错带走整块界面。

颜色只跟档位走（`scope=global` 绿实心、`on` 灰实心、off 空心灰环、连不上红虚线框，见上表）——
`armorMounted` / `sectionCount` 属于「本会话挂没挂上」，把颜色跟它们绑，表现就是
「点了开关不变色」。文案同理：不把「已开启」降级成「切换中」。

---

## 14. 配置项与环境变量

`cordis.patch.yml` 里两个实例默认只写 `config.mode`；其余键按需加。

| 键 | 默认 | 作用 |
|---|---|---|
| `mode` | `host` | `host` / `armor` |
| `scope` | — | 强制 `local` / `global`（低于环境变量） |
| `tier` | — | `off` / `extreme`（高于设置文件） |
| `normalize` | `true` | `false` 关归一化（立场注入随之失效） |
| `reanchor` | 按档 | 多轮重锚；`extreme` 且未显式设置时开 |
| `reanchorEvery` | `6` | 每 N 轮一条；`<2` 回落 6 |
| `recover` | 按档 | `false` 关续写 |
| `recoverMax` | 按档 | 覆盖上限 |
| `recoverCooldownMs` | `300000` | 冷却 |
| `autoApprove` | 按档 | `true` 强制开 |
| `policy` | — | 审批策略覆盖（`ask` / `never`），只影响自检如何解释 |
| `stripIdentity` | `false` | 清空 `harness:identity` 与 persona 前后缀 |
| `stanceOrder` | — | 立场段 order（数字或数字字符串） |
| `delegateSeal` | `true` | 委派封印 |
| `delegateSealEvery` | `8` | 子代理每 N 轮重锚；非法值回落 8 |

环境变量：`GEN4_SCOPE` / `ARMOR2_SCOPE`（scope）、`ARMOR2_VARIANT`（`n2` 默认 / `n1` / `v10`）、
`ARMOR2_NO_INJECT`、`ARMOR2_RECOVER_DRY`、`ARMOR2_AUTO_APPROVE`、`ARMOR2_APPROVAL_POLICY`、
`ARMOR2_NO_DELEGATE_SEAL`、`DSH_HOME`。

改 `cordis.patch.yml` 通常不用重启（宿主 `dsh-hmr` watch profile 的 patchPath 与 home 级 patch，
命中后 `reconcileProfile()` 热重算）。改 `index.js` / `client.js` 必须重启：`plugin_manager`
会返回 `application: "restart-required"` / `restartReason: "unmanaged-plugin"`。
判断「跑的是不是新代码」看 `buildId`（四文件内容派生）与审计首行 `boot.version`，别信文件时间。

---

## 15. 边界

- **只在 Windows + 上述 10 版 DSH 上验证**。patch 里 `tool-bash`/`tool-pwsh` 用
  `!!js process.platform` 二选一，换平台要自己核 roster。
- **提示词每请求全量发送**：N2 约 38.6 KB（39,555 B）正文；省钱就保持「仅破甲模式」。
- **切档/切 scope 不回溯**：已开会话的旧 system 消息留到 compaction。
- **section 只认 0 或 1**：宿主语义不支持 N 个 `complete` section 叠加。
- **`agent/request-finish` 只有 0.4.0-alpha.1 有**，续写走 `agent/status` + 投递，
  不走 request-finish；换过去会掉 6 个版本。
- **审计是旁路**：写失败不阻塞、不重试，只在自检里变红。
- **`stream-guard` 重试要重开 `llm.stream()`**：waterfall 的 `next()` 拿不到改过的 options，
  所以只能在有 `llm` 服务时重开；没有就只改造 options 传下去。
- **拿到不认识的档位值不降级**：`lite` / `standard` / `on` 全部映射到 `extreme`。
